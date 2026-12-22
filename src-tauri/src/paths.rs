use crate::error::{AppError, AppResult};
use chrono::{DateTime, Local, SecondsFormat, Utc};
use directories::BaseDirs;
use std::env;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub work_dir: PathBuf,
    pub settings_file: PathBuf,
    pub history_file: PathBuf,
    pub state_file: PathBuf,
    pub schedule_meta_file: PathBuf,
    pub lock_file: PathBuf,
    pub log_file: PathBuf,
}

impl AppPaths {
    pub fn discover() -> AppResult<Self> {
        let root = match env::var("AI_USAGE_BACKUP_DATA_DIR") {
            Ok(value) if !value.trim().is_empty() => PathBuf::from(value),
            _ => {
                let base = BaseDirs::new()
                    .ok_or_else(|| AppError::new("internal_error", "无法确定本机应用数据目录"))?;
                base.data_local_dir().join("ai-usage-backup")
            }
        };
        Self::under(root)
    }

    pub fn under(root: impl AsRef<Path>) -> AppResult<Self> {
        let data_dir = root.as_ref().to_path_buf();
        let logs_dir = data_dir.join("logs");
        let work_dir = data_dir.join("work");
        std::fs::create_dir_all(&logs_dir)
            .map_err(|e| AppError::io("无法创建日志目录", e))?;
        std::fs::create_dir_all(&work_dir)
            .map_err(|e| AppError::io("无法创建临时工作目录", e))?;
        Ok(Self {
            settings_file: data_dir.join("settings.json"),
            history_file: data_dir.join("history.json"),
            state_file: data_dir.join("state.json"),
            schedule_meta_file: data_dir.join("schedule-meta.json"),
            lock_file: data_dir.join("run.lock"),
            log_file: logs_dir.join("app.log"),
            data_dir,
            logs_dir,
            work_dir,
        })
    }
}

#[derive(Debug, Clone)]
pub struct EnvSnapshot {
    pub user_profile: PathBuf,
    pub app_data: PathBuf,
    pub pi_coding_agent_dir: Option<PathBuf>,
    pub dsh_home: Option<PathBuf>,
    pub computer_name: String,
    pub user_name: String,
    pub user_domain: String,
}

fn env_nonempty(key: &str) -> Option<String> {
    env::var(key).ok().filter(|value| !value.trim().is_empty())
}

fn env_path(key: &str) -> Option<PathBuf> {
    env_nonempty(key).map(PathBuf::from)
}

impl EnvSnapshot {
    pub fn from_process() -> Self {
        let base = BaseDirs::new();
        let user_profile = env_path("USERPROFILE")
            .or_else(|| env_path("HOME"))
            .or_else(|| base.as_ref().map(|b| b.home_dir().to_path_buf()))
            .unwrap_or_else(|| PathBuf::from("."));
        let app_data = env_path("APPDATA")
            .or_else(|| base.as_ref().map(|b| b.data_dir().to_path_buf()))
            .unwrap_or_else(|| user_profile.join("AppData").join("Roaming"));
        let computer_name = hostname::get()
            .ok()
            .map(|name| name.to_string_lossy().to_string())
            .filter(|name| !name.trim().is_empty())
            .or_else(|| env_nonempty("COMPUTERNAME"))
            .unwrap_or_else(|| "device".to_string());
        Self {
            user_profile,
            app_data,
            pi_coding_agent_dir: env_path("PI_CODING_AGENT_DIR"),
            dsh_home: env_path("DSH_HOME"),
            computer_name,
            user_name: env_nonempty("USERNAME")
                .or_else(|| env_nonempty("USER"))
                .unwrap_or_else(|| "user".to_string()),
            user_domain: env_nonempty("USERDOMAIN").unwrap_or_default(),
        }
    }
}

pub fn sanitize_device(raw: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in raw.chars().flat_map(char::to_lowercase) {
        if ch.is_ascii_alphanumeric() {
            if out.len() < 24 {
                out.push(ch);
                last_dash = false;
            }
        } else if !last_dash && !out.is_empty() && out.len() < 24 {
            out.push('-');
            last_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "device".to_string()
    } else {
        trimmed
    }
}

pub fn utc_rfc3339(time: SystemTime) -> String {
    DateTime::<Utc>::from(time).to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn utc_now_rfc3339() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn local_now_rfc3339() -> String {
    Local::now().to_rfc3339_opts(SecondsFormat::Millis, false)
}

pub fn system_time_nanos(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

pub fn normalize_for_compare(path: &Path) -> String {
    let text = path.to_string_lossy().replace('/', "\\");
    if cfg!(windows) {
        text.trim_end_matches('\\').to_lowercase()
    } else {
        text.trim_end_matches('/').to_string()
    }
}

/// Render canonical Windows verbatim paths (\\?\C:\...) without the internal prefix.
pub fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{rest}")
    } else if let Some(rest) = text.strip_prefix("\\\\?\\") {
        rest.to_string()
    } else {
        text.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_device_keeps_a_safe_stable_slug() {
        assert_eq!(sanitize_device("DESKTOP-ABC_123"), "desktop-abc-123");
        assert_eq!(sanitize_device("  ---  "), "device");
        assert_eq!(sanitize_device("A_REALLY_LONG_HOST_NAME_0123456789"), "a-really-long-host-name");
    }

    #[test]
    fn app_paths_create_expected_directories() {
        let temp = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(temp.path().join("data")).unwrap();
        assert!(paths.logs_dir.is_dir());
        assert!(paths.work_dir.is_dir());
        assert!(paths.log_file.ends_with("app.log"));
    }
}
