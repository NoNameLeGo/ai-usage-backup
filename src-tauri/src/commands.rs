use crate::backup::{dry_run as dry_run_core, run_backup as run_backup_core};
use crate::credentials::{SecretStore, SystemSecretStore};
use crate::error::{AppError, AppResult};
use crate::models::{
    Bootstrap, DashboardSummary, ExtractReport, ExtractRequest, HistoryEntry, HistoryFile,
    HistoryStatus, LogsView, SaveSettingsRequest, SaveSettingsResult, Settings, SourceDescriptor,
    VerificationReport, WebDavSettings, WebDavTestReport, WebDavTestRequest,
};
use crate::paths::{sanitize_device, AppPaths, EnvSnapshot};
use crate::retention;
use crate::schedule::{apply_schedule, reconcile_schedule};
use crate::sources::{descriptor_from_scan, detect_sources as detect_sources_core};
use crate::store::{
    apply_settings_request, load_history, load_settings, read_logs as read_logs_core, set_theme as set_theme_core,
    Logger,
};
use crate::verify::{extract_snapshot as extract_core, verify_snapshot as verify_snapshot_core};
use crate::webdav;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter};

pub struct AppState {
    pub paths: AppPaths,
}

#[tauri::command]
pub fn bootstrap(state: tauri::State<'_, AppState>) -> AppResult<Bootstrap> {
    let env = EnvSnapshot::from_process();
    let mut warnings = Vec::new();
    let settings = match load_settings(&state.paths) {
        Ok(settings) => settings,
        Err(error) => {
            warnings.push(format!("无法读取设置，已使用默认值：{}", error.message));
            Settings::default()
        }
    };
    let history_file = match load_history(&state.paths) {
        Ok(history) => history,
        Err(error) => {
            warnings.push(format!("无法读取历史，已显示为空：{}", error.message));
            HistoryFile::default()
        }
    };
    let scans = crate::sources::scan_all_candidates(&env);
    let sources = scans
        .iter()
        .map(|scan| descriptor_from_scan(scan, &settings.sources))
        .collect();
    let (schedule, schedule_warning) = reconcile_schedule(&state.paths, &settings.schedule);
    if let Some(warning) = schedule_warning {
        warnings.push(format!("计划任务：{warning}"));
    }
    let device = sanitize_device(&env.computer_name);
    let backup_dir_configured = !settings.backup_dir.trim().is_empty();
    let dir = PathBuf::from(&settings.backup_dir);
    let (archive_count, archive_bytes) = if backup_dir_configured {
        retention::retention_stats(&dir, &device)
            .map(|(count, bytes, _)| (count, bytes))
            .unwrap_or((0, 0))
    } else {
        (0, 0)
    };
    let latest_over_limit = backup_dir_configured
        && retention::latest_over_limit(&dir, &device, &settings.retention);
    let last_run = history_file.entries.first().cloned();
    let last_success_at = history_file
        .entries
        .iter()
        .find(|entry| entry.status == HistoryStatus::Success)
        .map(|entry| entry.finished_at.clone());
    let webdav_has_password = if settings.webdav.username.trim().is_empty() {
        false
    } else {
        match SystemSecretStore.get_password() {
            Ok(value) => value.is_some(),
            Err(error) => {
                warnings.push(format!("无法读取 WebDAV 凭据：{}", error.message));
                false
            }
        }
    };
    Ok(Bootstrap {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        data_dir: state.paths.data_dir.to_string_lossy().to_string(),
        log_file: state.paths.log_file.to_string_lossy().to_string(),
        settings,
        sources,
        history: history_file.entries,
        summary: DashboardSummary {
            last_run,
            last_success_at,
            next_scheduled_at: schedule.next_run_at.clone(),
            archive_count,
            archive_bytes,
            backup_dir_configured,
            latest_over_limit,
        },
        schedule,
        webdav_has_password,
        warnings,
    })
}

#[tauri::command]
pub fn detect_sources(state: tauri::State<'_, AppState>) -> AppResult<Vec<SourceDescriptor>> {
    let settings = load_settings(&state.paths).unwrap_or_default();
    let env = EnvSnapshot::from_process();
    Ok(detect_sources_core(&env, &settings.sources))
}

#[tauri::command]
pub fn save_settings(
    state: tauri::State<'_, AppState>,
    request: SaveSettingsRequest,
) -> AppResult<SaveSettingsResult> {
    let settings = apply_settings_request(&state.paths, &request)?;
    let schedule = apply_schedule(&state.paths, &settings.schedule);
    let logger = Logger::for_paths(&state.paths);
    if let Some(detail) = &schedule.detail {
        logger.warn(
            "schedule_applied_with_warning",
            &format!("enabled={} registered={} detail={detail}", schedule.enabled, schedule.registered),
        );
    } else {
        logger.info(
            "schedule_applied",
            &format!("enabled={} registered={}", schedule.enabled, schedule.registered),
        );
    }
    let warnings = schedule.detail.clone().into_iter().collect();
    Ok(SaveSettingsResult {
        settings,
        schedule,
        warnings,
    })
}

#[tauri::command]
pub fn set_theme(state: tauri::State<'_, AppState>, theme: String) -> AppResult<Settings> {
    let settings = set_theme_core(&state.paths, &theme)?;
    Logger::for_paths(&state.paths).info("theme_changed", &format!("theme={}", settings.theme));
    Ok(settings)
}

#[tauri::command]
pub async fn run_backup(
    state: tauri::State<'_, AppState>,
    app: AppHandle,
) -> AppResult<HistoryEntry> {
    let paths = state.paths.clone();
    let settings = load_settings(&paths)?;
    let env = EnvSnapshot::from_process();
    let handle = app.clone();
    let joined = tauri::async_runtime::spawn_blocking(move || {
        let mut progress = |event: crate::models::BackupProgress| {
            let _ = handle.emit("backup-progress", event);
        };
        run_backup_core(&paths, &env, &settings, crate::models::Trigger::Manual, true, None, &mut progress)
    })
    .await
    .map_err(|error| AppError::new("internal_error", format!("备份任务异常终止：{error}")))?;
    joined
}

#[tauri::command]
pub async fn pick_folder(title: Option<String>) -> AppResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || -> AppResult<Option<String>> {
        let mut dialog = rfd::FileDialog::new();
        if let Some(title) = title {
            dialog = dialog.set_title(title);
        }
        Ok(dialog
            .pick_folder()
            .map(|path| path.to_string_lossy().to_string()))
    })
    .await
    .map_err(|error| AppError::new("internal_error", format!("无法打开目录选择器：{error}")))?
}

#[tauri::command]
pub async fn pick_zip_file() -> AppResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || -> AppResult<Option<String>> {
        Ok(rfd::FileDialog::new()
            .set_title("选择要校验或恢复的 ZIP 快照")
            .add_filter("ZIP 归档", &["zip"])
            .pick_file()
            .map(|path| path.to_string_lossy().to_string()))
    })
    .await
    .map_err(|error| AppError::new("internal_error", format!("无法打开文件选择器：{error}")))?
}

#[tauri::command]
pub async fn verify_snapshot(path: String) -> AppResult<VerificationReport> {
    tauri::async_runtime::spawn_blocking(move || -> AppResult<VerificationReport> {
        let path = PathBuf::from(path);
        Ok(verify_snapshot_core(&path))
    })
        .await
        .map_err(|error| AppError::new("internal_error", format!("校验任务异常终止：{error}")))?
}

#[tauri::command]
pub async fn extract_snapshot(request: ExtractRequest) -> AppResult<ExtractReport> {
    tauri::async_runtime::spawn_blocking(move || extract_core(&request))
        .await
        .map_err(|error| AppError::new("internal_error", format!("解压任务异常终止：{error}")))?
}

#[tauri::command]
pub fn read_logs(state: tauri::State<'_, AppState>, limit: Option<usize>) -> AppResult<LogsView> {
    Ok(read_logs_core(&state.paths, limit))
}

#[tauri::command]
pub fn save_webdav_password(
    state: tauri::State<'_, AppState>,
    password: String,
) -> AppResult<()> {
    SystemSecretStore.set_password(&password)?;
    Logger::for_paths(&state.paths).info("webdav_password_saved", "");
    Ok(())
}

#[tauri::command]
pub fn clear_webdav_password(state: tauri::State<'_, AppState>) -> AppResult<bool> {
    let removed = SystemSecretStore.delete_password()?;
    Logger::for_paths(&state.paths).info(
        "webdav_password_cleared",
        &format!("removed={removed}"),
    );
    Ok(removed)
}

#[tauri::command]
pub async fn test_webdav_connection(request: WebDavTestRequest) -> AppResult<WebDavTestReport> {
    let password = match request.password {
        Some(password) if !password.is_empty() => password,
        _ => SystemSecretStore
            .get_password()?
            .ok_or_else(|| AppError::new("webdav_password_missing", "尚未保存 WebDAV 应用专用密码"))?,
    };
    let settings = WebDavSettings {
        enabled: true,
        url: request.url,
        username: request.username,
        remote_dir: request.remote_dir,
        allow_raw_upload: false,
    };
    let report = tauri::async_runtime::spawn_blocking(move || {
        webdav::test_connection(&settings, &password, false)
    })
    .await
    .map_err(|error| AppError::new("internal_error", format!("连接测试异常终止：{error}")))?;
    Ok(report)
}

#[tauri::command]
pub fn dry_run(state: tauri::State<'_, AppState>) -> AppResult<crate::models::DryRunReport> {
    let settings = load_settings(&state.paths)?;
    dry_run_core(&state.paths, &EnvSnapshot::from_process(), &settings)
}
