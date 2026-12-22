use crate::error::{AppError, AppResult};
use crate::models::{
    HistoryEntry, HistoryFile, LogsView, SaveSettingsRequest, ScheduleFrequency, ScheduleMeta,
    ScheduleSettings, Settings, StateFile, WebDavSettings, ALLOWED_THEMES,
};
use crate::paths::AppPaths;
use chrono::Utc;
use fs2::FileExt;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

pub const MAX_HISTORY_ENTRIES: usize = 500;
pub const LOG_ROTATE_BYTES: u64 = 2 * 1024 * 1024;

fn atomic_write(path: &Path, bytes: &[u8]) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| AppError::io(format!("无法创建目录 {}", parent.display()), e))?;
    }
    let tmp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4().simple()));
    let result = (|| -> AppResult<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| AppError::io("无法创建临时状态文件", e))?;
        file.write_all(bytes)
            .map_err(|e| AppError::io("无法写入临时状态文件", e))?;
        file.flush()
            .map_err(|e| AppError::io("无法刷新临时状态文件", e))?;
        file.sync_all()
            .map_err(|e| AppError::io("无法同步临时状态文件", e))?;
        drop(file);
        fs::rename(&tmp, path).map_err(|e| AppError::io(format!("无法替换 {}", path.display()), e))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

pub fn validate_schedule_settings(schedule: &ScheduleSettings) -> AppResult<()> {
    match &schedule.frequency {
        ScheduleFrequency::EveryHours { every } => {
            if !(1..=23).contains(every) {
                return Err(AppError::invalid("每 N 小时的 N 必须在 1 到 23 之间"));
            }
        }
        ScheduleFrequency::EveryDays { every, hour, minute } => {
            if !(1..=365).contains(every) {
                return Err(AppError::invalid("每 N 天的 N 必须在 1 到 365 之间"));
            }
            if *hour > 23 || *minute > 59 {
                return Err(AppError::invalid("定时时刻必须在 00:00 到 23:59 之间"));
            }
        }
    }
    Ok(())
}

pub fn normalize_remote_dir(remote_dir: &str) -> AppResult<String> {
    let trimmed = remote_dir.trim().trim_matches('/');
    if trimmed.is_empty() {
        return Err(AppError::invalid("WebDAV 远程目录不能为空"));
    }
    if trimmed.contains('\\') || trimmed.chars().any(char::is_control) {
        return Err(AppError::invalid("WebDAV 远程目录不能包含反斜杠或控制字符"));
    }
    for segment in trimmed.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(AppError::invalid(
                "WebDAV 远程目录不能包含空段、. 或 ..",
            ));
        }
    }
    Ok(trimmed.to_string())
}

pub fn validate_webdav_url(raw: &str) -> AppResult<url::Url> {
    let parsed = url::Url::parse(raw.trim())
        .map_err(|_| AppError::invalid("WebDAV 地址不是有效 URL"))?;
    if parsed.scheme() != "https" {
        return Err(AppError::invalid("WebDAV 必须使用 https:// 地址"));
    }
    if parsed.host_str().unwrap_or("").is_empty() {
        return Err(AppError::invalid("WebDAV 地址缺少主机名"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::invalid(
            "WebDAV 地址不能包含用户名或密码，请填到独立字段",
        ));
    }
    Ok(parsed)
}

fn validate_webdav(webdav: &WebDavSettings) -> AppResult<()> {
    if !webdav.enabled {
        return Ok(());
    }
    validate_webdav_url(&webdav.url)?;
    if webdav.username.trim().is_empty() {
        return Err(AppError::invalid("启用 WebDAV 时用户名不能为空"));
    }
    normalize_remote_dir(&webdav.remote_dir)?;
    Ok(())
}

pub fn validate_settings(settings: &Settings) -> AppResult<()> {
    if settings.version != 1 {
        return Err(AppError::invalid("不支持的设置版本"));
    }
    if !ALLOWED_THEMES.contains(&settings.theme.as_str()) {
        return Err(AppError::invalid("不支持的配色主题"));
    }
    if let Some(limit) = settings.retention.max_count {
        if !(1..=10_000).contains(&limit) {
            return Err(AppError::invalid("最多保留份数必须在 1 到 10000 之间"));
        }
    }
    if let Some(limit) = settings.retention.max_total_bytes {
        if limit == 0 {
            return Err(AppError::invalid("总大小上限必须大于 0"));
        }
    }
    validate_schedule_settings(&settings.schedule)?;
    validate_webdav(&settings.webdav)?;
    Ok(())
}

pub fn required_confirmation(
    old: &Settings,
    new: &Settings,
    request: &SaveSettingsRequest,
) -> Option<&'static str> {
    let old_raw = old.sources.any_raw();
    let new_raw = new.sources.any_raw();
    if new_raw && !old_raw && !request.confirm_raw_local {
        return Some("raw_local");
    }
    if new.webdav.enabled && !old.webdav.enabled && !request.confirm_webdav {
        return Some("webdav");
    }
    let old_raw_upload = old.webdav.enabled && old.webdav.allow_raw_upload && old_raw;
    let new_raw_upload = new.webdav.enabled && new.webdav.allow_raw_upload && new_raw;
    if new_raw_upload && !old_raw_upload && !request.confirm_raw_webdav {
        return Some("raw_webdav");
    }
    None
}

pub fn load_settings(paths: &AppPaths) -> AppResult<Settings> {
    match fs::read(&paths.settings_file) {
        Ok(bytes) => serde_json::from_slice::<Settings>(&bytes)
            .map_err(|e| AppError::new("settings_corrupt", format!("settings.json 无法解析：{e}"))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
        Err(error) => Err(AppError::io("无法读取设置", error)),
    }
}

pub fn save_settings(paths: &AppPaths, settings: &Settings) -> AppResult<()> {
    let bytes = serde_json::to_vec_pretty(settings)
        .map_err(|e| AppError::new("serialization_error", format!("无法序列化设置：{e}")))?;
    atomic_write(&paths.settings_file, &bytes)
}

pub fn apply_settings_request(
    paths: &AppPaths,
    request: &SaveSettingsRequest,
) -> AppResult<Settings> {
    let old = load_settings(paths).unwrap_or_default();
    validate_settings(&request.settings)?;
    if let Some(requirement) = required_confirmation(&old, &request.settings, request) {
        return Err(AppError::new(
            "confirmation_required",
            "此更改涉及原始记录或云端上传，需要明确确认后才能保存。",
        )
        .with_requires(requirement));
    }
    save_settings(paths, &request.settings)?;
    Ok(request.settings.clone())
}

/// 只更新外观主题并立即保存；不触碰计划任务、凭据或其他设置。
pub fn set_theme(paths: &AppPaths, theme: &str) -> AppResult<Settings> {
    if !ALLOWED_THEMES.contains(&theme) {
        return Err(AppError::invalid("不支持的配色主题"));
    }
    let mut settings = load_settings(paths)?;
    settings.theme = theme.to_string();
    validate_settings(&settings)?;
    save_settings(paths, &settings)?;
    Ok(settings)
}

pub fn load_history(paths: &AppPaths) -> AppResult<HistoryFile> {
    match fs::read(&paths.history_file) {
        Ok(bytes) => serde_json::from_slice::<HistoryFile>(&bytes)
            .map_err(|e| AppError::new("history_corrupt", format!("history.json 无法解析：{e}"))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(HistoryFile::default()),
        Err(error) => Err(AppError::io("无法读取历史", error)),
    }
}

pub fn append_history(paths: &AppPaths, entry: &HistoryEntry) -> AppResult<()> {
    let mut history = load_history(paths).unwrap_or_default();
    history.entries.insert(0, entry.clone());
    history.entries.truncate(MAX_HISTORY_ENTRIES);
    history.version = 1;
    let bytes = serde_json::to_vec_pretty(&history)
        .map_err(|e| AppError::new("serialization_error", format!("无法序列化历史：{e}")))?;
    atomic_write(&paths.history_file, &bytes)
}

pub fn load_state(paths: &AppPaths) -> AppResult<StateFile> {
    match fs::read(&paths.state_file) {
        Ok(bytes) => serde_json::from_slice::<StateFile>(&bytes)
            .map_err(|e| AppError::new("state_corrupt", format!("state.json 无法解析：{e}"))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(StateFile::default()),
        Err(error) => Err(AppError::io("无法读取状态", error)),
    }
}

pub fn save_state(paths: &AppPaths, state: &StateFile) -> AppResult<()> {
    let bytes = serde_json::to_vec_pretty(state)
        .map_err(|e| AppError::new("serialization_error", format!("无法序列化状态：{e}")))?;
    atomic_write(&paths.state_file, &bytes)
}

pub fn load_schedule_meta(paths: &AppPaths) -> Option<ScheduleMeta> {
    fs::read(&paths.schedule_meta_file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
}

pub fn save_schedule_meta(paths: &AppPaths, meta: &ScheduleMeta) -> AppResult<()> {
    let bytes = serde_json::to_vec_pretty(meta)
        .map_err(|e| AppError::new("serialization_error", format!("无法序列化计划元数据：{e}")))?;
    atomic_write(&paths.schedule_meta_file, &bytes)
}

pub fn remove_schedule_meta(paths: &AppPaths) -> AppResult<()> {
    match fs::remove_file(&paths.schedule_meta_file) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(AppError::io("无法移除计划元数据", error)),
    }
}

#[derive(Debug)]
pub struct RunLock {
    file: File,
}

impl RunLock {
    pub fn try_acquire(paths: &AppPaths) -> AppResult<Self> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&paths.lock_file)
            .map_err(|e| AppError::io("无法打开运行锁文件", e))?;
        match file.try_lock_exclusive() {
            Ok(()) => {}
            Err(error)
                if error.kind() == std::io::ErrorKind::WouldBlock
                    || error.raw_os_error() == Some(33) =>
            {
                return Err(AppError::new(
                    "already_running",
                    "已有备份任务正在运行，本次未启动。请等待当前任务完成。",
                ));
            }
            Err(error) => return Err(AppError::io("无法获取运行锁", error)),
        }
        let mut locked = file;
        let _ = locked.set_len(0);
        let _ = locked.write_all(
            format!("pid={}\nstartedAt={}\n", std::process::id(), Utc::now().to_rfc3339()).as_bytes(),
        );
        let _ = locked.flush();
        Ok(Self { file: locked })
    }
}

impl Drop for RunLock {
    fn drop(&mut self) {
        let _ = FileExt::unlock(&self.file);
    }
}

#[derive(Debug, Clone)]
pub struct Logger {
    pub path: PathBuf,
    pub max_bytes: u64,
}

fn sanitize_field(value: &str) -> String {
    let mut cleaned: String = value
        .chars()
        .map(|ch| if ch == '\n' || ch == '\r' { ' ' } else { ch })
        .collect();
    if cleaned.len() > 2000 {
        let mut end = 2000;
        while !cleaned.is_char_boundary(end) {
            end -= 1;
        }
        cleaned.truncate(end);
        cleaned.push('…');
    }
    cleaned
}

impl Logger {
    pub fn new(path: impl Into<PathBuf>, max_bytes: u64) -> Self {
        Self {
            path: path.into(),
            max_bytes: max_bytes.max(1024),
        }
    }

    pub fn for_paths(paths: &AppPaths) -> Self {
        Self::new(paths.log_file.clone(), LOG_ROTATE_BYTES)
    }

    fn write_line(&self, level: &str, event: &str, fields: &str) {
        let timestamp = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let mut line = format!("{timestamp} [{level}] {event}");
        if !fields.trim().is_empty() {
            line.push(' ');
            line.push_str(&sanitize_field(fields.trim()));
        }
        line.push('\n');
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let current_len = fs::metadata(&self.path).map(|meta| meta.len()).unwrap_or(0);
        if current_len > 0 && current_len.saturating_add(line.len() as u64) > self.max_bytes {
            let rotated = self.path.with_extension("log.1");
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(&self.path, &rotated);
        }
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&self.path) {
            let _ = file.write_all(line.as_bytes());
            let _ = file.flush();
        }
    }

    pub fn info(&self, event: &str, fields: &str) {
        self.write_line("INFO", event, fields);
    }

    pub fn warn(&self, event: &str, fields: &str) {
        self.write_line("WARN", event, fields);
    }

    pub fn error(&self, event: &str, fields: &str) {
        self.write_line("ERROR", event, fields);
    }
}

pub fn read_logs(paths: &AppPaths, limit: Option<usize>) -> LogsView {
    let max_lines = limit.unwrap_or(200).clamp(1, 500);
    let total_bytes = fs::metadata(&paths.log_file).map(|meta| meta.len()).unwrap_or(0);
    let read_limit: u64 = 256 * 1024;
    let mut lines = Vec::new();
    if let Ok(mut file) = File::open(&paths.log_file) {
        if total_bytes > read_limit {
            let _ = file.seek(SeekFrom::Start(total_bytes - read_limit));
        }
        let mut bytes = Vec::new();
        if file.read_to_end(&mut bytes).is_ok() {
            let text = String::from_utf8_lossy(&bytes);
            let all: Vec<&str> = text.lines().collect();
            let start = all.len().saturating_sub(max_lines);
            lines = all[start..].iter().map(|line| (*line).to_string()).collect();
        }
    }
    LogsView {
        path: paths.log_file.to_string_lossy().to_string(),
        total_bytes,
        lines,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{
        HistoryStatus, SourceSelection, TargetKind, TargetOutcome, TargetStatus, Trigger,
    };

    fn paths(temp: &tempfile::TempDir) -> AppPaths {
        AppPaths::under(temp.path().join("data")).unwrap()
    }

    fn entry(id: &str) -> HistoryEntry {
        HistoryEntry {
            id: id.to_string(),
            started_at: "2026-12-22T03:00:00Z".to_string(),
            finished_at: "2026-12-22T03:00:01Z".to_string(),
            trigger: Trigger::Manual,
            status: HistoryStatus::Success,
            snapshot_id: Some("s".to_string()),
            file_name: Some("f.zip".to_string()),
            archive_path: Some("C:\\backup\\f.zip".to_string()),
            size_bytes: Some(1),
            sha256: Some("abc".to_string()),
            verified: Some(true),
            duration_ms: 1000,
            sources: Vec::new(),
            targets: vec![TargetOutcome {
                id: "local:x".to_string(),
                kind: TargetKind::Local,
                label: "本地".to_string(),
                status: TargetStatus::Success,
                location: None,
                bytes: None,
                error: None,
                warnings: Vec::new(),
                deleted: Vec::new(),
            }],
            warnings: Vec::new(),
            error: None,
        }
    }

    #[test]
    fn settings_roundtrip_and_confirmation_gate() {
        let temp = tempfile::tempdir().unwrap();
        let p = paths(&temp);
        let old = load_settings(&p).unwrap();
        assert!(old.sources.token_monitor);
        assert!(!old.sources.pi);
        assert_eq!(old.retention.max_count, Some(5));
        assert_eq!(old.schedule.enabled, false);
        let mut new = old.clone();
        new.sources.pi = true;
        let request = SaveSettingsRequest { settings: new.clone(), ..Default::default() };
        let error = apply_settings_request(&p, &request).unwrap_err();
        assert_eq!(error.code, "confirmation_required");
        assert_eq!(error.requires.as_deref(), Some("raw_local"));
        let mut ok_request = request.clone();
        ok_request.confirm_raw_local = true;
        apply_settings_request(&p, &ok_request).unwrap();
        assert!(load_settings(&p).unwrap().sources.pi);
        // Turning raw upload on after enabling WebDAV requires both confirmations in turn.
        let mut webdav_settings = new.clone();
        webdav_settings.webdav.enabled = true;
        webdav_settings.webdav.username = "user@example.com".to_string();
        webdav_settings.webdav.allow_raw_upload = true;
        let mut request2 = SaveSettingsRequest { settings: webdav_settings, ..Default::default() };
        let error = apply_settings_request(&p, &request2).unwrap_err();
        assert_eq!(error.requires.as_deref(), Some("webdav"));
        request2.confirm_webdav = true;
        let error = apply_settings_request(&p, &request2).unwrap_err();
        assert_eq!(error.requires.as_deref(), Some("raw_webdav"));
        request2.confirm_raw_webdav = true;
        apply_settings_request(&p, &request2).unwrap();
        assert!(load_settings(&p).unwrap().webdav.allow_raw_upload);
    }

    #[test]
    fn theme_defaults_and_set_theme_persists_without_other_changes() {
        let temp = tempfile::tempdir().unwrap();
        let p = paths(&temp);
        let defaults = load_settings(&p).unwrap();
        assert_eq!(defaults.theme, "archive");
        let missing_theme: Settings = serde_json::from_str(r#"{"version":1}"#).unwrap();
        assert_eq!(missing_theme.theme, "archive");

        let before = Settings {
            backup_dir: r"D:\Backups\demo".to_string(),
            ..Settings::default()
        };
        save_settings(&p, &before).unwrap();
        let updated = set_theme(&p, "catppuccin-mocha").unwrap();
        assert_eq!(updated.theme, "catppuccin-mocha");
        let saved = load_settings(&p).unwrap();
        assert_eq!(saved.theme, "catppuccin-mocha");
        assert_eq!(saved.backup_dir, before.backup_dir);
        assert_eq!(saved.retention, before.retention);
        assert_eq!(saved.schedule, before.schedule);

        let error = set_theme(&p, "catppuccin-unknown").unwrap_err();
        assert_eq!(error.code, "invalid_settings");
        let mut bad = saved.clone();
        bad.theme = "solarized".to_string();
        assert_eq!(validate_settings(&bad).unwrap_err().code, "invalid_settings");
        // Unknown theme must not overwrite the last valid selection.
        assert_eq!(load_settings(&p).unwrap().theme, "catppuccin-mocha");
    }

    #[test]
    fn settings_validation_rejects_bad_values() {
        let mut s = Settings::default();
        s.sources = SourceSelection::default();
        s.retention.max_count = Some(0);
        assert_eq!(validate_settings(&s).unwrap_err().code, "invalid_settings");
        s.retention.max_count = Some(5);
        s.schedule.enabled = true;
        s.schedule.frequency = ScheduleFrequency::EveryHours { every: 24 };
        assert_eq!(validate_settings(&s).unwrap_err().code, "invalid_settings");
        s.schedule.frequency = ScheduleFrequency::EveryDays { every: 1, hour: 9, minute: 0 };
        s.webdav.enabled = true;
        s.webdav.url = "http://insecure.example/dav/".to_string();
        s.webdav.username = "u".to_string();
        assert_eq!(validate_settings(&s).unwrap_err().code, "invalid_settings");
        s.webdav.url = "https://dav.example/dav/".to_string();
        s.webdav.remote_dir = "../escape".to_string();
        assert_eq!(validate_settings(&s).unwrap_err().code, "invalid_settings");
        s.webdav.remote_dir = "ai-usage-backup".to_string();
        validate_settings(&s).unwrap();
    }

    #[test]
    fn history_caps_at_five_hundred_newest_first() {
        let temp = tempfile::tempdir().unwrap();
        let p = paths(&temp);
        for i in 0..505 {
            append_history(&p, &entry(&format!("id-{i}"))).unwrap();
        }
        let history = load_history(&p).unwrap();
        assert_eq!(history.entries.len(), MAX_HISTORY_ENTRIES);
        assert_eq!(history.entries[0].id, "id-504");
        assert_eq!(history.entries.last().unwrap().id, "id-5");
    }

    #[test]
    fn logger_rotates_and_never_needs_body_or_secrets() {
        let temp = tempfile::tempdir().unwrap();
        let log = temp.path().join("app.log");
        let logger = Logger::new(&log, 1024);
        logger.info("backup_start", "trigger=manual");
        for i in 0..30 {
            logger.info("event", &format!("n={i} data={}", "x".repeat(80)));
        }
        let rotated = log.with_extension("log.1");
        assert!(log.is_file());
        assert!(rotated.is_file());
        let content = fs::read_to_string(&log).unwrap();
        assert!(!content.contains("password"));
        assert!(fs::metadata(&log).unwrap().len() <= 1024);
        let paths = paths(&temp);
        fs::create_dir_all(paths.log_file.parent().unwrap()).unwrap();
        fs::write(&paths.log_file, "line1\nline2\nline3\n").unwrap();
        let view = read_logs(&paths, Some(2));
        assert_eq!(view.lines, vec!["line2", "line3"]);
    }

    #[test]
    fn run_lock_rejects_second_holder_then_allows_after_release() {
        let temp = tempfile::tempdir().unwrap();
        let p = paths(&temp);
        let first = RunLock::try_acquire(&p).unwrap();
        let second = RunLock::try_acquire(&p).unwrap_err();
        assert_eq!(second.code, "already_running");
        drop(first);
        let _third = RunLock::try_acquire(&p).unwrap();
    }
}
