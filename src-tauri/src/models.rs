use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const APP_FORMAT: &str = "ai-usage-backup";
pub const FORMAT_VERSION: u32 = 1;
pub const DEFAULT_MAX_COUNT: u32 = 5;
pub const DEFAULT_MAX_TOTAL_BYTES: u64 = 5 * 1024 * 1024 * 1024;
pub const DEFAULT_WEBDAV_URL: &str = "https://dav.jianguoyun.com/dav/";
pub const DEFAULT_REMOTE_DIR: &str = "ai-usage-backup";
pub const ALLOWED_THEMES: [&str; 5] = [
    "archive",
    "catppuccin-latte",
    "catppuccin-frappe",
    "catppuccin-macchiato",
    "catppuccin-mocha",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct SourceSelection {
    pub token_monitor: bool,
    pub pi: bool,
    pub dsh: bool,
    pub pi_default: bool,
}

impl Default for SourceSelection {
    fn default() -> Self {
        Self {
            token_monitor: true,
            pi: false,
            dsh: false,
            pi_default: false,
        }
    }
}

impl SourceSelection {
    pub fn any_raw(&self) -> bool {
        self.pi || self.dsh || self.pi_default
    }

    pub fn any(&self) -> bool {
        self.token_monitor || self.any_raw()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RetentionPolicy {
    #[serde(default = "default_max_count")]
    pub max_count: Option<u32>,
    #[serde(default = "default_max_total_bytes")]
    pub max_total_bytes: Option<u64>,
}

fn default_max_count() -> Option<u32> {
    Some(DEFAULT_MAX_COUNT)
}

fn default_max_total_bytes() -> Option<u64> {
    Some(DEFAULT_MAX_TOTAL_BYTES)
}

impl Default for RetentionPolicy {
    fn default() -> Self {
        Self {
            max_count: Some(DEFAULT_MAX_COUNT),
            max_total_bytes: Some(DEFAULT_MAX_TOTAL_BYTES),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum ScheduleFrequency {
    EveryHours { every: u32 },
    EveryDays { every: u32, hour: u8, minute: u8 },
}

impl Default for ScheduleFrequency {
    fn default() -> Self {
        Self::EveryDays {
            every: 1,
            hour: 9,
            minute: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ScheduleSettings {
    pub enabled: bool,
    pub frequency: ScheduleFrequency,
}

impl Default for ScheduleSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            frequency: ScheduleFrequency::default(),
        }
    }
}

fn default_webdav_url() -> String {
    DEFAULT_WEBDAV_URL.to_string()
}

fn default_remote_dir() -> String {
    DEFAULT_REMOTE_DIR.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct WebDavSettings {
    pub enabled: bool,
    pub url: String,
    pub username: String,
    pub remote_dir: String,
    pub allow_raw_upload: bool,
}

impl Default for WebDavSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            url: default_webdav_url(),
            username: String::new(),
            remote_dir: default_remote_dir(),
            allow_raw_upload: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub version: u32,
    #[serde(default = "default_theme")]
    pub theme: String,
    pub sources: SourceSelection,
    pub backup_dir: String,
    pub retention: RetentionPolicy,
    pub schedule: ScheduleSettings,
    pub webdav: WebDavSettings,
    pub hide_hostname: bool,
}

fn default_theme() -> String {
    "archive".to_string()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: 1,
            theme: default_theme(),
            sources: SourceSelection::default(),
            backup_dir: String::new(),
            retention: RetentionPolicy::default(),
            schedule: ScheduleSettings::default(),
            webdav: WebDavSettings::default(),
            hide_hostname: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SaveSettingsRequest {
    pub settings: Settings,
    pub confirm_raw_local: bool,
    pub confirm_webdav: bool,
    pub confirm_raw_webdav: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Trigger {
    Manual,
    Scheduled,
    Cli,
}

impl Trigger {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Scheduled => "scheduled",
            Self::Cli => "cli",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HistoryStatus {
    Success,
    Skipped,
    PartialSuccess,
    Failed,
}

impl HistoryStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Success => "success",
            Self::Skipped => "skipped",
            Self::PartialSuccess => "partial_success",
            Self::Failed => "failed",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TargetKind {
    Local,
    Webdav,
}

impl TargetKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Webdav => "webdav",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TargetStatus {
    Success,
    PartialSuccess,
    Failed,
    Skipped,
}

impl TargetStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Success => "success",
            Self::PartialSuccess => "partial_success",
            Self::Failed => "failed",
            Self::Skipped => "skipped",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SourceDescriptor {
    pub kind: String,
    pub label: String,
    pub description: String,
    pub available: bool,
    pub resolved_path: String,
    pub portable_path: String,
    pub file_count: usize,
    pub total_bytes: u64,
    pub latest_modified: Option<String>,
    pub selected: bool,
    pub raw: bool,
    pub is_extra_pi: bool,
    pub included_files: Vec<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SourceSummary {
    pub kind: String,
    pub label: String,
    pub file_count: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeletedArchive {
    pub name: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TargetOutcome {
    pub id: String,
    pub kind: TargetKind,
    pub label: String,
    pub status: TargetStatus,
    pub location: Option<String>,
    pub bytes: Option<u64>,
    pub error: Option<String>,
    pub warnings: Vec<String>,
    pub deleted: Vec<DeletedArchive>,
}

impl TargetOutcome {
    pub fn skipped(id: String, kind: TargetKind, label: String, location: Option<String>) -> Self {
        Self {
            id,
            kind,
            label,
            status: TargetStatus::Skipped,
            location,
            bytes: None,
            error: None,
            warnings: Vec::new(),
            deleted: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub started_at: String,
    pub finished_at: String,
    pub trigger: Trigger,
    pub status: HistoryStatus,
    pub snapshot_id: Option<String>,
    pub file_name: Option<String>,
    pub archive_path: Option<String>,
    pub size_bytes: Option<u64>,
    pub sha256: Option<String>,
    pub verified: Option<bool>,
    pub duration_ms: u64,
    pub sources: Vec<SourceSummary>,
    pub targets: Vec<TargetOutcome>,
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFile {
    #[serde(default = "one")]
    pub version: u32,
    #[serde(default)]
    pub entries: Vec<HistoryEntry>,
}

fn one() -> u32 {
    1
}

impl Default for HistoryFile {
    fn default() -> Self {
        Self {
            version: 1,
            entries: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TargetState {
    pub fingerprint: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub recorded_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct StateFile {
    pub version: u32,
    pub targets: BTreeMap<String, TargetState>,
}

impl Default for StateFile {
    fn default() -> Self {
        Self {
            version: 1,
            targets: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleMeta {
    pub exe_path: String,
    pub schedule_hash: String,
    pub anchor_local: String,
    pub next_run_at: String,
    pub task_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleStatus {
    pub enabled: bool,
    pub registered: bool,
    pub task_name: String,
    pub executable_path: Option<String>,
    pub next_run_at: Option<String>,
    pub detail: Option<String>,
}

impl Default for ScheduleStatus {
    fn default() -> Self {
        Self {
            enabled: false,
            registered: false,
            task_name: crate::schedule::TASK_NAME.to_string(),
            executable_path: None,
            next_run_at: None,
            detail: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct DashboardSummary {
    pub last_run: Option<HistoryEntry>,
    pub last_success_at: Option<String>,
    pub next_scheduled_at: Option<String>,
    pub archive_count: usize,
    pub archive_bytes: u64,
    pub backup_dir_configured: bool,
    pub latest_over_limit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub app_version: String,
    pub data_dir: String,
    pub log_file: String,
    pub settings: Settings,
    pub sources: Vec<SourceDescriptor>,
    pub history: Vec<HistoryEntry>,
    pub summary: DashboardSummary,
    pub schedule: ScheduleStatus,
    pub webdav_has_password: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSettingsResult {
    pub settings: Settings,
    pub schedule: ScheduleStatus,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationReport {
    pub valid: bool,
    pub snapshot_id: Option<String>,
    pub created_at: Option<String>,
    pub app_version: Option<String>,
    pub file_count: usize,
    pub total_bytes: u64,
    pub sources: Vec<SourceSummary>,
    pub issues: Vec<String>,
}

impl VerificationReport {
    pub fn invalid(issue: impl Into<String>) -> Self {
        Self {
            valid: false,
            snapshot_id: None,
            created_at: None,
            app_version: None,
            file_count: 0,
            total_bytes: 0,
            sources: Vec::new(),
            issues: vec![issue.into()],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractRequest {
    pub zip_path: String,
    pub destination: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractReport {
    pub destination: String,
    pub files_extracted: usize,
    pub bytes_extracted: u64,
    pub snapshot_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogsView {
    pub path: String,
    pub total_bytes: u64,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavTestRequest {
    pub url: String,
    pub username: String,
    #[serde(default)]
    pub password: Option<String>,
    pub remote_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavTestReport {
    pub ok: bool,
    pub message: String,
    pub remote_directory_created: bool,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupProgress {
    pub run_id: String,
    pub stage: String,
    pub message: String,
    pub current: Option<u64>,
    pub total: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileStamp {
    pub path: String,
    pub size: u64,
    pub mtime_ns: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestSource {
    pub kind: String,
    pub root: String,
    pub file_count: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestFile {
    pub path: String,
    pub size: u64,
    pub mtime: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestSkipped {
    pub source: String,
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: String,
    pub format_version: u32,
    pub app_version: String,
    pub snapshot_id: String,
    pub created_at: String,
    pub timezone_offset_minutes: i32,
    pub trigger: Trigger,
    pub device: String,
    pub hostname: Option<String>,
    pub encrypted: bool,
    pub selected_sources: Vec<String>,
    pub sources: Vec<ManifestSource>,
    pub files: Vec<ManifestFile>,
    pub skipped: Vec<ManifestSkipped>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DryRunReport {
    pub fingerprint: String,
    pub fingerprint_ok: bool,
    pub sources: Vec<SourceDescriptor>,
    pub would_skip: bool,
    pub warnings: Vec<String>,
}
