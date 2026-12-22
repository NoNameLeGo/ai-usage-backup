use crate::credentials::{SecretStore, SystemSecretStore};
use crate::error::{AppError, AppResult};
use crate::models::{
    BackupProgress, DryRunReport, HistoryEntry, HistoryStatus, Settings, SourceSummary,
    StateFile, TargetKind, TargetOutcome, TargetState, TargetStatus, Trigger,
};
use crate::paths::{display_path, sanitize_device, utc_now_rfc3339, AppPaths, EnvSnapshot};
use crate::retention;
use crate::snapshot::{build_snapshot, generate_file_name};
use crate::sources::{
    compute_fingerprint, descriptor_from_scan, scan_all_candidates, scan_selected,
};
use crate::store::{
    append_history, load_state, save_state, validate_settings, Logger, RunLock,
};
use crate::targets::{BackupTarget, LocalTarget, WebDavTarget};
use chrono::{DateTime, Local, SecondsFormat, Utc};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

fn emit(
    progress: &mut dyn FnMut(BackupProgress),
    run_id: &str,
    stage: &str,
    message: &str,
    current: Option<u64>,
    total: Option<u64>,
) {
    progress(BackupProgress {
        run_id: run_id.to_string(),
        stage: stage.to_string(),
        message: message.to_string(),
        current,
        total,
    });
}

fn build_targets(
    settings: &Settings,
    local_dir: Option<&Path>,
    device: &str,
    logger: &Logger,
) -> Vec<Box<dyn BackupTarget>> {
    let mut targets: Vec<Box<dyn BackupTarget>> = Vec::new();
    if let Some(dir) = local_dir {
        targets.push(Box::new(LocalTarget::new(dir.to_path_buf(), device.to_string())));
    }
    if settings.webdav.enabled {
        let password = match SystemSecretStore.get_password() {
            Ok(value) => value,
            Err(error) => {
                logger.warn("credential_read_failed", &format!("error={}", error.message));
                None
            }
        };
        targets.push(Box::new(WebDavTarget::new(
            settings.webdav.clone(),
            password,
            device.to_string(),
        )));
    }
    targets
}

fn target_outcome_failed(target: &dyn BackupTarget, error: String) -> TargetOutcome {
    TargetOutcome {
        id: target.id(),
        kind: target.kind(),
        label: target.label(),
        status: TargetStatus::Failed,
        location: None,
        bytes: None,
        error: Some(error),
        warnings: Vec::new(),
        deleted: Vec::new(),
    }
}

fn skip_check(
    state: &StateFile,
    targets: &[Box<dyn BackupTarget>],
    fingerprint: &str,
    fingerprint_ok: bool,
) -> Option<(String, u64)> {
    if !fingerprint_ok || targets.is_empty() {
        return None;
    }
    let mut common: Option<(String, u64)> = None;
    for target in targets {
        let stored = state.targets.get(&target.id())?;
        if stored.fingerprint != fingerprint {
            return None;
        }
        if !target.has_snapshot(&stored.file_name, stored.size_bytes) {
            return None;
        }
        if let Some((name, size)) = &common {
            if name != &stored.file_name || *size != stored.size_bytes {
                return None;
            }
        } else {
            common = Some((stored.file_name.clone(), stored.size_bytes));
        }
    }
    common
}

fn base_history(
    id: &str,
    started_at: &str,
    finished_at: &str,
    trigger: Trigger,
    status: HistoryStatus,
    duration_ms: u64,
    sources: Vec<SourceSummary>,
) -> HistoryEntry {
    HistoryEntry {
        id: id.to_string(),
        started_at: started_at.to_string(),
        finished_at: finished_at.to_string(),
        trigger,
        status,
        snapshot_id: None,
        file_name: None,
        archive_path: None,
        size_bytes: None,
        sha256: None,
        verified: None,
        duration_ms,
        sources,
        targets: Vec::new(),
        warnings: Vec::new(),
        error: None,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn run_backup(
    paths: &AppPaths,
    env: &EnvSnapshot,
    settings: &Settings,
    trigger: Trigger,
    force: bool,
    now_override: Option<DateTime<Local>>,
    progress: &mut dyn FnMut(BackupProgress),
) -> AppResult<HistoryEntry> {
    validate_settings(settings)?;
    let has_local = !settings.backup_dir.trim().is_empty();
    let has_webdav = settings.webdav.enabled;
    if !has_local && !has_webdav {
        return Err(AppError::invalid(
            "请先选择本地备份目录，或在设置中启用 WebDAV 目标。",
        ));
    }
    let logger = Logger::for_paths(paths);
    let run_id = uuid::Uuid::new_v4().to_string();
    let started_local = now_override.unwrap_or_else(Local::now);
    let started_utc = started_local
        .with_timezone(&Utc)
        .to_rfc3339_opts(SecondsFormat::Millis, true);
    let started_at = Instant::now();
    let lock = match RunLock::try_acquire(paths) {
        Ok(lock) => lock,
        Err(error) => {
            logger.error("already_running", &format!("run_id={run_id} trigger={}", trigger.as_str()));
            return Err(error);
        }
    };
    logger.info(
        "backup_start",
        &format!(
            "run_id={run_id} trigger={} force={force}",
            trigger.as_str()
        ),
    );

    emit(progress, &run_id, "scanning", "正在扫描所选来源并生成内容指纹", None, None);
    let scans = scan_selected(env, &settings.sources);
    let (fingerprint, fingerprint_ok) = compute_fingerprint(&scans);
    let source_summaries: Vec<SourceSummary> = scans
        .iter()
        .map(|scan| SourceSummary {
            kind: scan.kind.as_str().to_string(),
            label: scan.label.clone(),
            file_count: scan.file_count(),
            total_bytes: scan.total_bytes(),
        })
        .collect();
    logger.info(
        "scan_done",
        &format!(
            "run_id={run_id} sources={} files={} bytes={} fingerprint_ok={fingerprint_ok}",
            scans.len(),
            scans.iter().map(|scan| scan.file_count()).sum::<usize>(),
            scans.iter().map(|scan| scan.total_bytes()).sum::<u64>(),
        ),
    );

    let local_dir: Option<PathBuf> = if has_local {
        let dir = PathBuf::from(&settings.backup_dir);
        if let Err(error) = fs::create_dir_all(&dir) {
            let _ = lock;
            return Err(AppError::io("无法创建本地备份目录", error));
        }
        let canonical = fs::canonicalize(&dir).map_err(|e| AppError::io("无法规范化本地备份目录", e))?;
        for scan in &scans {
            if !scan.available {
                continue;
            }
            if let Ok(root) = fs::canonicalize(&scan.root) {
                if canonical.starts_with(&root) {
                    let error = AppError::new(
                        "backup_dir_inside_source",
                        format!(
                            "本地备份目录不能位于所选来源目录内部（{}）。请选择来源之外的目录，避免把旧备份再次纳入来源。",
                            scan.root.display()
                        ),
                    );
                    logger.error("backup_dir_inside_source", &format!("run_id={run_id} error={}", error.message));
                    return Err(error);
                }
            }
        }
        Some(canonical)
    } else {
        None
    };

    let device = sanitize_device(&env.computer_name);
    let targets = build_targets(settings, local_dir.as_deref(), &device, &logger);
    let state = load_state(paths).unwrap_or_default();
    if trigger == Trigger::Scheduled && !force {
        if let Some((file_name, size_bytes)) = skip_check(&state, &targets, &fingerprint, fingerprint_ok) {
            let finished = Utc::now();
            let finished_at = finished.to_rfc3339_opts(SecondsFormat::Millis, true);
            let duration_ms = started_at.elapsed().as_millis() as u64;
            let mut entry = base_history(
                &run_id,
                &started_utc,
                &finished_at,
                trigger,
                HistoryStatus::Skipped,
                duration_ms,
                source_summaries,
            );
            entry.file_name = Some(file_name.clone());
            entry.size_bytes = Some(size_bytes);
            entry.verified = Some(true);
            entry.archive_path = local_dir
                .as_ref()
                .map(|dir| display_path(&dir.join(&file_name)));
            entry.warnings = vec!["内容未变化，已跳过生成新快照。".to_string()];
            entry.targets = targets
                .iter()
                .map(|target| TargetOutcome::skipped(target.id(), target.kind(), target.label(), None))
                .collect();
            if let Err(error) = append_history(paths, &entry) {
                logger.error("history_write_failed", &format!("run_id={run_id} error={}", error.message));
            }
            logger.info(
                "skip",
                &format!("run_id={run_id} file={file_name} reason=unchanged"),
            );
            emit(progress, &run_id, "skipped", "内容未变化，本次定时备份已跳过", None, None);
            emit(progress, &run_id, "done", "已跳过：没有新增快照", None, None);
            return Ok(entry);
        }
    }

    let work_root = if let Some(dir) = &local_dir {
        dir.clone()
    } else {
        paths.work_dir.clone()
    };
    if let Err(error) = fs::create_dir_all(&work_root) {
        let _ = lock;
        return Err(AppError::io("无法创建工作目录", error));
    }
    let mut existing_names = HashSet::new();
    if let Ok(entries) = fs::read_dir(&work_root) {
        for entry in entries.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                existing_names.insert(name.to_string());
            }
        }
    }
    let file_name = generate_file_name(&device, started_local, &existing_names)?;
    let mut build_progress = |stage: &str, message: &str, current: Option<u64>, total: Option<u64>| {
        emit(progress, &run_id, stage, message, current, total);
    };
    let build_result = build_snapshot(
        &scans,
        env,
        settings,
        trigger,
        &device,
        &file_name,
        &work_root,
        started_local,
        &mut build_progress,
    );
    let mut built = match build_result {
        Ok(built) => built,
        Err(error) => {
            let mut failed_state = state.clone();
            let mut state_changed = false;
            for target in &targets {
                state_changed |= failed_state.targets.remove(&target.id()).is_some();
            }
            if state_changed {
                if let Err(state_error) = save_state(paths, &failed_state) {
                    logger.error(
                        "state_invalidation_failed",
                        &format!("run_id={run_id} error={}", state_error.message),
                    );
                }
            }
            let finished_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
            let duration_ms = started_at.elapsed().as_millis() as u64;
            let mut entry = base_history(
                &run_id,
                &started_utc,
                &finished_at,
                trigger,
                HistoryStatus::Failed,
                duration_ms,
                source_summaries,
            );
            entry.error = Some(error.message.clone());
            entry.targets = targets
                .iter()
                .map(|target| target_outcome_failed(target.as_ref(), error.message.clone()))
                .collect();
            if let Err(history_error) = append_history(paths, &entry) {
                logger.error(
                    "history_write_failed",
                    &format!("run_id={run_id} error={}", history_error.message),
                );
            }
            logger.error(
                "backup_finished",
                &format!("run_id={run_id} status=failed error={}", error.message),
            );
            emit(progress, &run_id, "done", &format!("备份失败：{}", error.message), None, None);
            return Ok(entry);
        }
    };
    logger.info(
        "archive_built",
        &format!(
            "run_id={run_id} file={file_name} size={} sha256={} quality_complete={}",
            built.size_bytes, built.sha256, built.quality_complete
        ),
    );

    let mut outcomes: Vec<TargetOutcome> = Vec::new();
    let mut local_failed = false;
    for target in &targets {
        if target.kind() == TargetKind::Webdav && local_failed {
            outcomes.push(target_outcome_failed(
                target.as_ref(),
                "本地目标写入失败，未继续上传 WebDAV。".to_string(),
            ));
            continue;
        }
        let (stage, message) = if target.kind() == TargetKind::Webdav {
            ("uploading", "正在上传 WebDAV、回读校验并清理远程旧归档")
        } else {
            ("cleaning", "正在写入本地归档并应用保留策略")
        };
        emit(progress, &run_id, stage, message, None, None);
        let outcome = target.publish(&mut built, &settings.retention);
        if outcome.status == TargetStatus::Failed {
            logger.error(
                "target_failed",
                &format!(
                    "run_id={run_id} target={} error={}",
                    outcome.id,
                    outcome.error.as_deref().unwrap_or("unknown")
                ),
            );
            if target.kind() == TargetKind::Local {
                local_failed = true;
            }
        } else {
            logger.info(
                "target_success",
                &format!(
                    "run_id={run_id} target={} status={} bytes={} location={}",
                    outcome.id,
                    outcome.status.as_str(),
                    outcome.bytes.unwrap_or(0),
                    outcome.location.as_deref().unwrap_or("")
                ),
            );
            for deleted in &outcome.deleted {
                logger.info(
                    "retention_deleted",
                    &format!(
                        "run_id={run_id} target={} name={} bytes={}",
                        outcome.id, deleted.name, deleted.size_bytes
                    ),
                );
            }
            for warning in &outcome.warnings {
                logger.warn(
                    "retention_warning",
                    &format!("run_id={run_id} target={} warning={warning}", outcome.id),
                );
            }
        }
        outcomes.push(outcome);
    }

    let any_published = outcomes.iter().any(|outcome| {
        matches!(outcome.status, TargetStatus::Success | TargetStatus::PartialSuccess)
    });
    let any_not_success = outcomes
        .iter()
        .any(|outcome| outcome.status != TargetStatus::Success);
    let mut status = if !any_published {
        HistoryStatus::Failed
    } else if !built.quality_complete || any_not_success {
        HistoryStatus::PartialSuccess
    } else {
        HistoryStatus::Success
    };
    let mut warnings: Vec<String> = built.manifest.warnings.clone();
    for outcome in &outcomes {
        warnings.extend(outcome.warnings.iter().cloned());
    }
    warnings.sort();
    warnings.dedup();
    let mut error_message: Option<String> = None;
    if status == HistoryStatus::Failed {
        let errors: Vec<String> = outcomes
            .iter()
            .filter_map(|outcome| outcome.error.clone())
            .collect();
        error_message = Some(if errors.is_empty() {
            "没有目标成功写入快照".to_string()
        } else {
            errors.join("；")
        });
    } else {
        let errors: Vec<String> = outcomes
            .iter()
            .filter_map(|outcome| outcome.error.clone())
            .collect();
        if !errors.is_empty() {
            error_message = Some(errors.join("；"));
        }
    }

    let mut new_state = state.clone();
    if built.quality_complete {
        for outcome in &outcomes {
            if outcome.status == TargetStatus::Success {
                new_state.targets.insert(
                    outcome.id.clone(),
                    TargetState {
                        fingerprint: fingerprint.clone(),
                        file_name: built.file_name.clone(),
                        size_bytes: built.size_bytes,
                        recorded_at: utc_now_rfc3339(),
                    },
                );
            }
        }
    }
    // A failed or partial run must invalidate the previous "can skip" state for
    // every enabled target: only a fully successful last run may authorize a skip.
    if status != HistoryStatus::Success {
        for target in &targets {
            new_state.targets.remove(&target.id());
        }
    }
    if new_state != state {
        if let Err(error) = save_state(paths, &new_state) {
            warnings.push(format!(
                "无法保存下次跳过的状态：{}",
                error.message
            ));
            if status == HistoryStatus::Success {
                status = HistoryStatus::PartialSuccess;
            }
        }
    }

    let finished_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let duration_ms = started_at.elapsed().as_millis() as u64;
    let local_outcome = outcomes
        .iter()
        .find(|outcome| outcome.kind == TargetKind::Local);
    let archive_path = local_outcome.and_then(|outcome| {
        if outcome.status == TargetStatus::Failed {
            None
        } else {
            outcome.location.clone()
        }
    });
    let mut entry = base_history(
        &run_id,
        &started_utc,
        &finished_at,
        trigger,
        status,
        duration_ms,
        source_summaries,
    );
    entry.snapshot_id = Some(built.snapshot_id.clone());
    entry.file_name = Some(built.file_name.clone());
    entry.archive_path = archive_path;
    entry.size_bytes = Some(built.size_bytes);
    entry.sha256 = Some(built.sha256.clone());
    entry.verified = Some(true);
    entry.targets = outcomes;
    entry.warnings = warnings;
    entry.error = error_message;
    if let Err(error) = append_history(paths, &entry) {
        logger.error(
            "history_write_failed",
            &format!("run_id={run_id} error={}", error.message),
        );
    }
    logger.info(
        "backup_finished",
        &format!(
            "run_id={run_id} status={} file={} size={} duration_ms={}",
            entry.status.as_str(),
            built.file_name,
            built.size_bytes,
            duration_ms
        ),
    );
    emit(
        progress,
        &run_id,
        "done",
        &format!("备份完成：{}", status_text(status)),
        None,
        None,
    );
    drop(lock);
    Ok(entry)
}

fn status_text(status: HistoryStatus) -> &'static str {
    match status {
        HistoryStatus::Success => "成功",
        HistoryStatus::Skipped => "无变化，已跳过",
        HistoryStatus::PartialSuccess => "部分成功",
        HistoryStatus::Failed => "失败",
    }
}

pub fn dry_run(
    paths: &AppPaths,
    env: &EnvSnapshot,
    settings: &Settings,
) -> AppResult<DryRunReport> {
    validate_settings(settings)?;
    let all = scan_all_candidates(env);
    let selected: Vec<_> = all
        .iter()
        .filter(|scan| crate::sources::selected_for(scan.kind, &settings.sources))
        .cloned()
        .collect();
    let (fingerprint, fingerprint_ok) = compute_fingerprint(&selected);
    let sources = all
        .iter()
        .map(|scan| descriptor_from_scan(scan, &settings.sources))
        .collect();
    let warnings: Vec<String> = selected
        .iter()
        .flat_map(|scan| scan.warnings.iter().cloned())
        .collect();
    let device = sanitize_device(&env.computer_name);
    let local_dir = if !settings.backup_dir.trim().is_empty() {
        fs::canonicalize(&settings.backup_dir).ok()
    } else {
        None
    };
    let logger = Logger::for_paths(paths);
    let targets = build_targets(settings, local_dir.as_deref(), &device, &logger);
    let state = load_state(paths).unwrap_or_default();
    let would_skip = skip_check(&state, &targets, &fingerprint, fingerprint_ok).is_some();
    Ok(DryRunReport {
        fingerprint,
        fingerprint_ok,
        sources,
        would_skip,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{
        RetentionPolicy, ScheduleSettings, SourceSelection, WebDavSettings,
    };
    use crate::store::{load_history, load_state};
    use chrono::{Local, TimeZone};
    use rusqlite::Connection;

    fn write(path: &Path, content: &[u8]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    fn env_for(root: &Path) -> EnvSnapshot {
        EnvSnapshot {
            user_profile: root.join("home"),
            app_data: root.join("appdata"),
            pi_coding_agent_dir: None,
            dsh_home: None,
            computer_name: "TEST-PC".to_string(),
            user_name: "tester".to_string(),
            user_domain: "TEST".to_string(),
        }
    }

    fn prepare(root: &Path) -> (EnvSnapshot, Settings, AppPaths) {
        let env = env_for(root);
        let pi = env.user_profile.join(".pi/agent/sessions/project/chat.jsonl");
        write(&pi, b"{\"dummy\":1}\n");
        let tm = env.app_data.join("Token Monitor");
        write(&tm.join("daily-history-calendars.json"), b"[]");
        let conn = Connection::open(tm.join("session-usage-archive.sqlite")).unwrap();
        conn.execute_batch("CREATE TABLE t(v INTEGER); INSERT INTO t VALUES (1);").unwrap();
        drop(conn);
        let settings = Settings {
            version: 1,
            theme: "archive".to_string(),
            sources: SourceSelection { token_monitor: true, pi: true, dsh: false, pi_default: false },
            backup_dir: root.join("backups").to_string_lossy().to_string(),
            retention: RetentionPolicy::default(),
            schedule: ScheduleSettings::default(),
            webdav: WebDavSettings::default(),
            hide_hostname: true,
        };
        let paths = AppPaths::under(root.join("data")).unwrap();
        (env, settings, paths)
    }

    fn now() -> DateTime<Local> {
        Local.with_ymd_and_hms(2026, 12, 22, 12, 0, 0).unwrap()
    }

    fn run(
        paths: &AppPaths,
        env: &EnvSnapshot,
        settings: &Settings,
        trigger: Trigger,
        force: bool,
    ) -> AppResult<HistoryEntry> {
        run_backup(paths, env, settings, trigger, force, Some(now()), &mut |_| {})
    }

    #[test]
    fn manual_always_creates_new_snapshot_and_retains_five() {
        let temp = tempfile::tempdir().unwrap();
        let (env, settings, paths) = prepare(temp.path());
        let mut names = Vec::new();
        for _ in 0..6 {
            let entry = run(&paths, &env, &settings, Trigger::Manual, true).unwrap();
            assert_eq!(entry.status, HistoryStatus::Success, "{:?}", entry.error);
            names.push(entry.file_name.unwrap());
        }
        assert_ne!(names[0], names[1]);
        let dir = PathBuf::from(&settings.backup_dir);
        let archives = retention::list_owned_archives(&dir, "test-pc").unwrap();
        assert_eq!(archives.len(), 5);
        assert!(archives.iter().any(|a| a.name == names[5]));
        assert!(archives.iter().all(|a| a.name != names[0]));
        assert_eq!(load_history(&paths).unwrap().entries.len(), 6);
        assert_eq!(load_state(&paths).unwrap().targets.len(), 1);
    }

    #[test]
    fn scheduled_skips_only_when_unchanged_and_manual_never_skips() {
        let temp = tempfile::tempdir().unwrap();
        let (env, settings, paths) = prepare(temp.path());
        let first = run(&paths, &env, &settings, Trigger::Scheduled, false).unwrap();
        assert_eq!(first.status, HistoryStatus::Success);
        let second = run(&paths, &env, &settings, Trigger::Scheduled, false).unwrap();
        assert_eq!(second.status, HistoryStatus::Skipped);
        assert_eq!(second.file_name, first.file_name);
        assert!(second.targets.iter().all(|t| t.status == TargetStatus::Skipped));
        let dir = PathBuf::from(&settings.backup_dir);
        assert_eq!(retention::list_owned_archives(&dir, "test-pc").unwrap().len(), 1);
        let third = run(&paths, &env, &settings, Trigger::Manual, true).unwrap();
        assert_eq!(third.status, HistoryStatus::Success);
        assert_eq!(retention::list_owned_archives(&dir, "test-pc").unwrap().len(), 2);
        // Changing source content changes the fingerprint and must produce another snapshot.
        write(&env.user_profile.join(".pi/agent/sessions/project/chat.jsonl"), b"{\"dummy\":2}\n");
        let fourth = run(&paths, &env, &settings, Trigger::Scheduled, false).unwrap();
        assert_eq!(fourth.status, HistoryStatus::Success);
        assert_eq!(retention::list_owned_archives(&dir, "test-pc").unwrap().len(), 3);
    }

    #[test]
    fn partial_success_does_not_update_state_and_is_retried() {
        let temp = tempfile::tempdir().unwrap();
        let (env, settings, paths) = prepare(temp.path());
        let first = run(&paths, &env, &settings, Trigger::Scheduled, false).unwrap();
        assert_eq!(first.status, HistoryStatus::Success);
        let state_after_success = load_state(&paths).unwrap();
        // Corrupt the SQLite file while keeping other selected sources readable.
        write(&env.app_data.join("Token Monitor/session-usage-archive.sqlite"), b"not a database");
        let second = run(&paths, &env, &settings, Trigger::Scheduled, false).unwrap();
        assert_eq!(second.status, HistoryStatus::PartialSuccess, "{:?}", second.error);
        assert!(!second.warnings.is_empty());
        let dir = PathBuf::from(&settings.backup_dir);
        let count_after_partial = retention::list_owned_archives(&dir, "test-pc").unwrap().len();
        let state_after_partial = load_state(&paths).unwrap();
        assert_ne!(state_after_partial.targets, state_after_success.targets);
        assert!(state_after_partial.targets.is_empty());
        let third = run(&paths, &env, &settings, Trigger::Scheduled, false).unwrap();
        assert_eq!(third.status, HistoryStatus::PartialSuccess);
        assert_eq!(third.file_name != second.file_name, true);
        assert_eq!(retention::list_owned_archives(&dir, "test-pc").unwrap().len(), count_after_partial + 1);
    }

    #[test]
    fn run_is_rejected_when_another_instance_holds_lock() {
        let temp = tempfile::tempdir().unwrap();
        let (env, settings, paths) = prepare(temp.path());
        let _held = RunLock::try_acquire(&paths).unwrap();
        let error = run(&paths, &env, &settings, Trigger::Manual, true).unwrap_err();
        assert_eq!(error.code, "already_running");
        assert!(load_history(&paths).unwrap().entries.is_empty());
    }

    #[test]
    fn failed_run_invalidates_previous_success_state() {
        let temp = tempfile::tempdir().unwrap();
        let (env, settings, paths) = prepare(temp.path());
        let first = run(&paths, &env, &settings, Trigger::Scheduled, false).unwrap();
        assert_eq!(first.status, HistoryStatus::Success);
        assert!(!load_state(&paths).unwrap().targets.is_empty());
        // Remove all eligible files so the forced manual build fails with no_files.
        let pi = env.user_profile.join(".pi/agent/sessions/project/chat.jsonl");
        let tm_dir = env.app_data.join("Token Monitor");
        fs::remove_file(&pi).unwrap();
        fs::remove_file(tm_dir.join("daily-history-calendars.json")).unwrap();
        fs::remove_file(tm_dir.join("session-usage-archive.sqlite")).unwrap();
        let failed = run(&paths, &env, &settings, Trigger::Manual, true).unwrap();
        assert_eq!(failed.status, HistoryStatus::Failed);
        assert!(load_state(&paths).unwrap().targets.is_empty());
    }

    #[test]
    fn backup_dir_inside_selected_source_is_rejected() {
        let temp = tempfile::tempdir().unwrap();
        let (env, mut settings, paths) = prepare(temp.path());
        let inside = env.user_profile.join(".pi/agent/sessions/backups");
        settings.backup_dir = inside.to_string_lossy().to_string();
        let error = run(&paths, &env, &settings, Trigger::Manual, true).unwrap_err();
        assert_eq!(error.code, "backup_dir_inside_source");
        assert!(load_history(&paths).unwrap().entries.is_empty());
    }

    #[test]
    fn raw_records_are_blocked_from_webdav_by_default_but_local_survives() {
        let temp = tempfile::tempdir().unwrap();
        let (env, mut settings, paths) = prepare(temp.path());
        settings.webdav.enabled = true;
        settings.webdav.url = "https://dav.example.invalid/dav/".to_string();
        settings.webdav.username = "u".to_string();
        settings.webdav.allow_raw_upload = false;
        let entry = run(&paths, &env, &settings, Trigger::Manual, true).unwrap();
        assert_eq!(entry.status, HistoryStatus::PartialSuccess);
        let local = entry.targets.iter().find(|t| t.kind == TargetKind::Local).unwrap();
        assert_eq!(local.status, TargetStatus::Success);
        let remote = entry.targets.iter().find(|t| t.kind == TargetKind::Webdav).unwrap();
        assert_eq!(remote.status, TargetStatus::Failed);
        assert!(remote.error.as_deref().unwrap_or("").contains("默认禁止上传 WebDAV"));
        let dir = PathBuf::from(&settings.backup_dir);
        assert_eq!(retention::list_owned_archives(&dir, "test-pc").unwrap().len(), 1);
    }
}
