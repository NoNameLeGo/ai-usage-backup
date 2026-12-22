use crate::error::AppResult;
use crate::models::{FileStamp, ManifestSkipped, SourceDescriptor, SourceSelection};
use crate::paths::{normalize_for_compare, utc_rfc3339, EnvSnapshot};
use crate::verify::is_safe_archive_path;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const TOKEN_MONITOR_WHITELIST: [&str; 5] = [
    "session-usage-archive.sqlite",
    "daily-history-calendars.json",
    "daily-history-archive.json",
    "collector-anchor.json",
    "limits-history.sqlite",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum SourceKind {
    TokenMonitor,
    Pi,
    PiDefault,
    Dsh,
}

impl SourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TokenMonitor => "token_monitor",
            Self::Pi => "pi",
            Self::PiDefault => "pi_default",
            Self::Dsh => "dsh",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::TokenMonitor => "Token Monitor 用量归档",
            Self::Pi => "Pi 原始会话",
            Self::PiDefault => "Pi 默认目录（附加）",
            Self::Dsh => "DeepSeekRuntime 原始会话",
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Self::TokenMonitor => "只读备份 Token Monitor 已统计的用量归档；不要求它正在运行。",
            Self::Pi => "备份实际 Pi sessions 下的原始会话，包含对话正文与代码。",
            Self::PiDefault => "PI_CODING_AGENT_DIR 已覆盖 Pi 路径；默认目录仍存在，可按需额外备份。",
            Self::Dsh => "备份 DSH_HOME（或 ~/.dsh）下 sessions 的原始会话，包含对话正文与代码。",
        }
    }

    pub fn is_raw(self) -> bool {
        !matches!(self, Self::TokenMonitor)
    }

    pub fn archive_prefix(self) -> &'static str {
        match self {
            Self::TokenMonitor => "token-monitor/",
            Self::Pi => "sources/pi/sessions/",
            Self::PiDefault => "sources/pi-default/sessions/",
            Self::Dsh => "sources/dsh/sessions/",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Candidate {
    pub kind: SourceKind,
    pub root: PathBuf,
    pub portable_root: String,
    pub note: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ScannedFile {
    pub source_kind: SourceKind,
    pub source_path: PathBuf,
    pub archive_path: String,
    pub relative_path: String,
    pub size: u64,
    pub mtime: SystemTime,
    pub is_sqlite: bool,
}

#[derive(Debug, Clone)]
pub struct SourceScan {
    pub kind: SourceKind,
    pub label: String,
    pub root: PathBuf,
    pub portable_root: String,
    pub available: bool,
    pub raw: bool,
    pub files: Vec<ScannedFile>,
    pub ignored_count: usize,
    pub skipped: Vec<ManifestSkipped>,
    pub warnings: Vec<String>,
    pub complete: bool,
    pub stamps: Vec<FileStamp>,
    pub sidecars: Vec<FileStamp>,
    pub latest_modified: Option<SystemTime>,
    pub included_files: Vec<String>,
    pub note: Option<String>,
}

impl SourceScan {
    pub fn total_bytes(&self) -> u64 {
        self.files.iter().map(|file| file.size).sum()
    }

    pub fn file_count(&self) -> usize {
        self.files.len()
    }
}

fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_dir() && !meta.file_type().is_symlink())
        .unwrap_or(false)
}

pub fn resolve_candidates(env: &EnvSnapshot) -> Vec<Candidate> {
    let mut candidates = Vec::new();
    candidates.push(Candidate {
        kind: SourceKind::TokenMonitor,
        root: env.app_data.join("Token Monitor"),
        portable_root: "%APPDATA%\\Token Monitor".to_string(),
        note: None,
    });

    let default_pi_root = env
        .user_profile
        .join(".pi")
        .join("agent")
        .join("sessions");
    let (pi_root, pi_portable, pi_note) = match &env.pi_coding_agent_dir {
        Some(dir) => (
            dir.join("sessions"),
            "$PI_CODING_AGENT_DIR\\sessions".to_string(),
            Some("已按 PI_CODING_AGENT_DIR 解析实际 Pi 目录。".to_string()),
        ),
        None => (
            default_pi_root.clone(),
            "%USERPROFILE%\\.pi\\agent\\sessions".to_string(),
            None,
        ),
    };
    candidates.push(Candidate {
        kind: SourceKind::Pi,
        root: pi_root.clone(),
        portable_root: pi_portable,
        note: pi_note,
    });

    if env.pi_coding_agent_dir.is_some()
        && normalize_for_compare(&pi_root) != normalize_for_compare(&default_pi_root)
        && is_real_dir(&default_pi_root)
    {
        candidates.push(Candidate {
            kind: SourceKind::PiDefault,
            root: default_pi_root,
            portable_root: "%USERPROFILE%\\.pi\\agent\\sessions".to_string(),
            note: Some("环境变量已覆盖 Pi 路径；另检测到默认目录，可按需额外勾选。".to_string()),
        });
    }

    let (dsh_root, dsh_portable, dsh_note) = match &env.dsh_home {
        Some(home) => (
            home.join("sessions"),
            "$DSH_HOME\\sessions".to_string(),
            Some("已按 DSH_HOME 解析实际 dsh 目录。".to_string()),
        ),
        None => (
            env.user_profile.join(".dsh").join("sessions"),
            "%USERPROFILE%\\.dsh\\sessions".to_string(),
            None,
        ),
    };
    candidates.push(Candidate {
        kind: SourceKind::Dsh,
        root: dsh_root,
        portable_root: dsh_portable,
        note: dsh_note,
    });
    candidates
}

pub fn selected_for(kind: SourceKind, selection: &SourceSelection) -> bool {
    match kind {
        SourceKind::TokenMonitor => selection.token_monitor,
        SourceKind::Pi => selection.pi,
        SourceKind::PiDefault => selection.pi_default,
        SourceKind::Dsh => selection.dsh,
    }
}

pub fn is_dsh_session_file(name: &str) -> bool {
    let without_zstd = name.strip_suffix(".zstd").unwrap_or(name);
    let Some(stem) = without_zstd.strip_suffix(".jsonl") else {
        return false;
    };
    if stem == "session" {
        return true;
    }
    let Some(version) = stem.strip_prefix("session.v") else {
        return false;
    };
    !version.is_empty() && version.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_eligible(kind: SourceKind, name: &str) -> bool {
    match kind {
        SourceKind::TokenMonitor => TOKEN_MONITOR_WHITELIST.contains(&name),
        SourceKind::Pi | SourceKind::PiDefault => name.to_ascii_lowercase().ends_with(".jsonl"),
        SourceKind::Dsh => is_dsh_session_file(name),
    }
}

fn unavailable_scan(candidate: &Candidate, reason: String) -> SourceScan {
    SourceScan {
        kind: candidate.kind,
        label: candidate.kind.label().to_string(),
        root: candidate.root.clone(),
        portable_root: candidate.portable_root.clone(),
        available: false,
        raw: candidate.kind.is_raw(),
        files: Vec::new(),
        ignored_count: 0,
        skipped: vec![ManifestSkipped {
            source: candidate.kind.as_str().to_string(),
            path: candidate.portable_root.clone(),
            reason: reason.clone(),
        }],
        warnings: vec![reason],
        complete: false,
        stamps: Vec::new(),
        sidecars: Vec::new(),
        latest_modified: None,
        included_files: Vec::new(),
        note: candidate.note.clone(),
    }
}

pub fn scan_candidate(candidate: &Candidate) -> SourceScan {
    let metadata = match fs::symlink_metadata(&candidate.root) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return unavailable_scan(
                candidate,
                format!("未找到来源目录：{}", candidate.root.display()),
            );
        }
        Err(error) => {
            return unavailable_scan(
                candidate,
                format!("无法访问来源目录 {}：{}", candidate.root.display(), error),
            );
        }
    };
    if metadata.file_type().is_symlink() || !metadata.file_type().is_dir() {
        return unavailable_scan(
            candidate,
            format!("来源路径不是普通目录：{}", candidate.root.display()),
        );
    }

    let mut scan = SourceScan {
        kind: candidate.kind,
        label: candidate.kind.label().to_string(),
        root: candidate.root.clone(),
        portable_root: candidate.portable_root.clone(),
        available: true,
        raw: candidate.kind.is_raw(),
        files: Vec::new(),
        ignored_count: 0,
        skipped: Vec::new(),
        warnings: Vec::new(),
        complete: true,
        stamps: Vec::new(),
        sidecars: Vec::new(),
        latest_modified: None,
        included_files: Vec::new(),
        note: candidate.note.clone(),
    };
    if candidate.kind == SourceKind::TokenMonitor {
        scan_token_monitor(candidate, &mut scan);
    } else {
        let mut rel_parts = Vec::new();
        walk_dir(candidate, &candidate.root, &mut rel_parts, &mut scan);
    }
    scan.files.sort_by(|a, b| a.archive_path.cmp(&b.archive_path));
    scan.stamps.sort_by(|a, b| a.path.cmp(&b.path));
    scan.sidecars.sort_by(|a, b| a.path.cmp(&b.path));
    scan
}

fn scan_token_monitor(candidate: &Candidate, scan: &mut SourceScan) {
    let mut sqlite_names = Vec::new();
    for name in TOKEN_MONITOR_WHITELIST {
        let path = candidate.root.join(name);
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                scan.complete = false;
                scan.skipped.push(ManifestSkipped {
                    source: scan.kind.as_str().to_string(),
                    path: name.to_string(),
                    reason: format!("无法读取文件元数据：{error}"),
                });
                scan.warnings
                    .push(format!("Token Monitor 白名单文件 {name} 无法访问：{error}"));
                continue;
            }
        };
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            scan.complete = false;
            scan.skipped.push(ManifestSkipped {
                source: scan.kind.as_str().to_string(),
                path: name.to_string(),
                reason: "不是普通文件，已跳过".to_string(),
            });
            continue;
        }
        let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
        let archive_path = format!("token-monitor/{name}");
        scan.included_files.push(name.to_string());
        scan.stamps.push(FileStamp {
            path: archive_path.clone(),
            size: meta.len(),
            mtime_ns: crate::paths::system_time_nanos(mtime),
        });
        scan.latest_modified = Some(match scan.latest_modified {
            Some(previous) if previous >= mtime => previous,
            _ => mtime,
        });
        if name.ends_with(".sqlite") {
            sqlite_names.push(name);
        }
        scan.files.push(ScannedFile {
            source_kind: SourceKind::TokenMonitor,
            source_path: path,
            archive_path,
            relative_path: name.to_string(),
            size: meta.len(),
            mtime,
            is_sqlite: name.ends_with(".sqlite"),
        });
    }
    for name in sqlite_names {
        // Only the WAL can carry committed changes. The -shm index is an
        // ephemeral shared-memory file that SQLite rewrites even for reads;
        // including it would make unchanged snapshots look different forever.
        let sidecar_name = format!("{name}-wal");
        let sidecar_path = candidate.root.join(&sidecar_name);
        if let Ok(meta) = fs::symlink_metadata(&sidecar_path) {
            if meta.file_type().is_file() && !meta.file_type().is_symlink() {
                scan.sidecars.push(FileStamp {
                    path: sidecar_name,
                    size: meta.len(),
                    mtime_ns: crate::paths::system_time_nanos(
                        meta.modified().unwrap_or(UNIX_EPOCH),
                    ),
                });
            }
        }
    }
}

fn walk_dir(
    candidate: &Candidate,
    current: &Path,
    rel_parts: &mut Vec<String>,
    scan: &mut SourceScan,
) {
    let read_dir = match fs::read_dir(current) {
        Ok(iter) => iter,
        Err(error) => {
            scan.complete = false;
            scan.warnings.push(format!(
                "无法读取来源子目录 {}：{}",
                current.display(),
                error
            ));
            return;
        }
    };
    let mut entries: Vec<_> = Vec::new();
    for entry in read_dir {
        match entry {
            Ok(entry) => entries.push(entry),
            Err(error) => {
                scan.complete = false;
                scan.warnings
                    .push(format!("遍历目录时出现读取错误：{error}"));
            }
        }
    }
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        let name_os = entry.file_name();
        let Some(name) = name_os.to_str() else {
            scan.ignored_count += 1;
            scan.complete = false;
            scan.warnings
                .push("跳过一个文件名不是有效 Unicode 的条目".to_string());
            continue;
        };
        let file_type = match entry.file_type() {
            Ok(file_type) => file_type,
            Err(error) => {
                scan.ignored_count += 1;
                scan.complete = false;
                scan.warnings
                    .push(format!("无法判断条目类型 {}：{error}", path.display()));
                continue;
            }
        };
        if file_type.is_symlink() {
            scan.ignored_count += 1;
            continue;
        }
        if file_type.is_dir() {
            rel_parts.push(name.to_string());
            walk_dir(candidate, &path, rel_parts, scan);
            rel_parts.pop();
            continue;
        }
        if !file_type.is_file() || !is_eligible(candidate.kind, name) {
            scan.ignored_count += 1;
            continue;
        }

        let relative_path = if rel_parts.is_empty() {
            name.to_string()
        } else {
            format!("{}/{}", rel_parts.join("/"), name)
        };
        let archive_path = format!("{}{}", candidate.kind.archive_prefix(), relative_path);
        if !is_safe_archive_path(&archive_path) {
            scan.complete = false;
            scan.skipped.push(ManifestSkipped {
                source: candidate.kind.as_str().to_string(),
                path: relative_path,
                reason: "路径不符合归档安全规则，已跳过".to_string(),
            });
            continue;
        }
        let meta = match entry.metadata() {
            Ok(meta) if meta.is_file() => meta,
            Ok(_) => {
                scan.ignored_count += 1;
                continue;
            }
            Err(error) => {
                scan.complete = false;
                scan.skipped.push(ManifestSkipped {
                    source: candidate.kind.as_str().to_string(),
                    path: relative_path.clone(),
                    reason: format!("无法读取文件元数据：{error}"),
                });
                scan.warnings
                    .push(format!("无法读取 {relative_path} 的元数据：{error}"));
                continue;
            }
        };
        let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
        scan.latest_modified = Some(match scan.latest_modified {
            Some(previous) if previous >= mtime => previous,
            _ => mtime,
        });
        scan.stamps.push(FileStamp {
            path: archive_path.clone(),
            size: meta.len(),
            mtime_ns: crate::paths::system_time_nanos(mtime),
        });
        scan.files.push(ScannedFile {
            source_kind: candidate.kind,
            source_path: path,
            archive_path,
            relative_path,
            size: meta.len(),
            mtime,
            is_sqlite: false,
        });
    }
}

pub fn scan_all_candidates(env: &EnvSnapshot) -> Vec<SourceScan> {
    resolve_candidates(env)
        .iter()
        .map(scan_candidate)
        .collect()
}

pub fn scan_selected(env: &EnvSnapshot, selection: &SourceSelection) -> Vec<SourceScan> {
    scan_all_candidates(env)
        .into_iter()
        .filter(|scan| selected_for(scan.kind, selection))
        .collect()
}

pub fn descriptor_from_scan(scan: &SourceScan, selection: &SourceSelection) -> SourceDescriptor {
    SourceDescriptor {
        kind: scan.kind.as_str().to_string(),
        label: scan.label.clone(),
        description: scan.kind.description().to_string(),
        available: scan.available,
        resolved_path: scan.root.to_string_lossy().to_string(),
        portable_path: scan.portable_root.clone(),
        file_count: scan.file_count(),
        total_bytes: scan.total_bytes(),
        latest_modified: scan.latest_modified.map(utc_rfc3339),
        selected: selected_for(scan.kind, selection),
        raw: scan.raw,
        is_extra_pi: scan.kind == SourceKind::PiDefault,
        included_files: scan.included_files.clone(),
        note: scan.note.clone().or_else(|| scan.warnings.first().cloned()),
    }
}

pub fn detect_sources(env: &EnvSnapshot, selection: &SourceSelection) -> Vec<SourceDescriptor> {
    scan_all_candidates(env)
        .iter()
        .map(|scan| descriptor_from_scan(scan, selection))
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FingerprintSource {
    kind: String,
    root: String,
    available: bool,
    files: Vec<FileStamp>,
    sidecars: Vec<FileStamp>,
}

#[derive(Serialize)]
struct FingerprintDoc {
    version: u32,
    sources: Vec<FingerprintSource>,
}

pub fn compute_fingerprint(scans: &[SourceScan]) -> (String, bool) {
    let sources = scans
        .iter()
        .map(|scan| FingerprintSource {
            kind: scan.kind.as_str().to_string(),
            root: scan.root.to_string_lossy().to_string(),
            available: scan.available,
            files: scan.stamps.clone(),
            sidecars: scan.sidecars.clone(),
        })
        .collect();
    let doc = FingerprintDoc {
        version: 1,
        sources,
    };
    let bytes = serde_json::to_vec(&doc).unwrap_or_default();
    let hash = hex::encode(Sha256::digest(&bytes));
    let ok = !scans.is_empty() && scans.iter().all(|scan| scan.available && scan.complete);
    (hash, ok)
}

pub fn source_summaries(scans: &[SourceScan]) -> Vec<crate::models::SourceSummary> {
    scans
        .iter()
        .map(|scan| crate::models::SourceSummary {
            kind: scan.kind.as_str().to_string(),
            label: scan.label.clone(),
            file_count: scan.file_count(),
            total_bytes: scan.total_bytes(),
        })
        .collect()
}

pub fn selected_scans_with_any_files(scans: &[SourceScan]) -> bool {
    scans.iter().any(|scan| !scan.files.is_empty())
}

pub fn inspect_selected(env: &EnvSnapshot, selection: &SourceSelection) -> (Vec<SourceScan>, String, bool) {
    let scans = scan_selected(env, selection);
    let (fingerprint, ok) = compute_fingerprint(&scans);
    (scans, fingerprint, ok)
}

pub fn dry_run(env: &EnvSnapshot, selection: &SourceSelection) -> AppResult<crate::models::DryRunReport> {
    let all = scan_all_candidates(env);
    let selected: Vec<SourceScan> = all
        .iter()
        .filter(|scan| selected_for(scan.kind, selection))
        .cloned()
        .collect();
    let (fingerprint, fingerprint_ok) = compute_fingerprint(&selected);
    let warnings = selected
        .iter()
        .flat_map(|scan| scan.warnings.iter().cloned())
        .collect();
    let descriptors = all
        .iter()
        .map(|scan| descriptor_from_scan(scan, selection))
        .collect();
    Ok(crate::models::DryRunReport {
        fingerprint,
        fingerprint_ok,
        sources: descriptors,
        would_skip: false,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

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

    fn write(path: &Path, content: &[u8]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    #[test]
    fn dsh_filename_rule_is_exact() {
        for valid in [
            "session.jsonl",
            "session.v1.jsonl",
            "session.v12.jsonl.zstd",
            "session.jsonl.zstd",
        ] {
            assert!(is_dsh_session_file(valid), "{valid} should be valid");
        }
        for invalid in [
            "session.v.jsonl",
            "session.v3x.jsonl",
            "session.v3.jsonl.tmp",
            "other.jsonl",
            "session.v3.jsonl.zstd.part",
        ] {
            assert!(!is_dsh_session_file(invalid), "{invalid} should be invalid");
        }
    }

    #[test]
    fn default_paths_and_whitelist_exclude_decoys() {
        let temp = tempfile::tempdir().unwrap();
        let env = env_for(temp.path());
        let pi_root = env.user_profile.join(".pi/agent/sessions");
        let dsh_root = env.user_profile.join(".dsh/sessions");
        write(&pi_root.join("project-a/chat.jsonl"), b"{\"dummy\":1}\n");
        write(&pi_root.join("project-a/.last-cleanup"), b"marker");
        write(&pi_root.join("project-a/notes.txt"), b"not a session");
        write(&env.user_profile.join(".pi/agent/.credentials.yaml"), b"SECRET");
        write(&dsh_root.join("project-b/session.v3.jsonl.zstd"), b"zstd-dummy");
        write(&dsh_root.join("project-b/session.jsonl"), b"{\"dummy\":2}\n");
        write(&dsh_root.join("project-b/session.v3.jsonl.zstd.tmp"), b"partial");
        write(&env.user_profile.join(".dsh/.credentials.yaml"), b"SECRET");
        write(&env.user_profile.join(".dsh/auth.json"), b"SECRET");
        let tm_root = env.app_data.join("Token Monitor");
        write(&tm_root.join("daily-history-calendars.json"), b"[]");
        write(&tm_root.join("session-usage-archive.sqlite"), b"not-a-real-db");
        write(&tm_root.join("session-usage-archive.sqlite-wal"), b"wal");
        write(&tm_root.join("credentials.json"), b"SECRET");
        write(&tm_root.join("settings.json"), b"SECRET");

        let all = scan_all_candidates(&env);
        let pi = all.iter().find(|s| s.kind == SourceKind::Pi).unwrap();
        assert_eq!(pi.files.len(), 1);
        assert_eq!(pi.files[0].archive_path, "sources/pi/sessions/project-a/chat.jsonl");
        assert_eq!(pi.ignored_count, 2);
        let dsh = all.iter().find(|s| s.kind == SourceKind::Dsh).unwrap();
        assert_eq!(dsh.files.len(), 2);
        assert!(dsh
            .files
            .iter()
            .all(|f| f.archive_path.starts_with("sources/dsh/sessions/project-b/")));
        let tm = all.iter().find(|s| s.kind == SourceKind::TokenMonitor).unwrap();
        assert_eq!(tm.files.len(), 2);
        assert_eq!(tm.sidecars.len(), 1);
        assert_eq!(tm.sidecars[0].path, "session-usage-archive.sqlite-wal");
        assert!(tm.included_files.contains(&"daily-history-calendars.json".to_string()));
        assert!(!tm.included_files.iter().any(|n| n.contains("credentials") || n == "settings.json"));
        let descriptors = detect_sources(&env, &SourceSelection { token_monitor: true, ..Default::default() });
        assert!(!descriptors.iter().any(|d| d.portable_path.contains("credentials")));
    }

    #[test]
    fn env_overrides_take_priority_and_extra_default_pi_is_listed() {
        let temp = tempfile::tempdir().unwrap();
        let mut env = env_for(temp.path());
        let default_pi = env.user_profile.join(".pi/agent/sessions");
        let custom_pi = temp.path().join("custom-pi");
        let custom_dsh = temp.path().join("custom-dsh");
        write(&default_pi.join("old.jsonl"), b"old");
        write(&custom_pi.join("sessions/new.jsonl"), b"new");
        write(&custom_dsh.join("sessions/c/session.v2.jsonl.zstd"), b"dsh");
        env.pi_coding_agent_dir = Some(custom_pi.clone());
        env.dsh_home = Some(custom_dsh.clone());
        let candidates = resolve_candidates(&env);
        let pi = candidates.iter().find(|c| c.kind == SourceKind::Pi).unwrap();
        assert_eq!(pi.root, custom_pi.join("sessions"));
        assert_eq!(pi.portable_root, "$PI_CODING_AGENT_DIR\\sessions");
        let extra = candidates.iter().find(|c| c.kind == SourceKind::PiDefault).unwrap();
        assert_eq!(extra.root, default_pi);
        let dsh = candidates.iter().find(|c| c.kind == SourceKind::Dsh).unwrap();
        assert_eq!(dsh.root, custom_dsh.join("sessions"));
        assert_eq!(dsh.portable_root, "$DSH_HOME\\sessions");
        let all = scan_all_candidates(&env);
        assert_eq!(all.iter().find(|s| s.kind == SourceKind::Pi).unwrap().files.len(), 1);
        assert_eq!(all.iter().find(|s| s.kind == SourceKind::PiDefault).unwrap().files.len(), 1);
        assert_eq!(all.iter().find(|s| s.kind == SourceKind::Dsh).unwrap().files.len(), 1);
        let selection = SourceSelection { token_monitor: false, pi: true, dsh: true, pi_default: true };
        let selected = scan_selected(&env, &selection);
        assert_eq!(selected.len(), 3);
        let (fingerprint_a, ok) = compute_fingerprint(&selected);
        assert!(ok);
        assert_eq!(fingerprint_a.len(), 64);
        write(&custom_pi.join("sessions/new.jsonl"), b"newer-content");
        let (fingerprint_b, _) = compute_fingerprint(&scan_selected(&env, &selection));
        assert_ne!(fingerprint_a, fingerprint_b);
    }

    #[test]
    fn sqlite_wal_changes_fingerprint() {
        let temp = tempfile::tempdir().unwrap();
        let env = env_for(temp.path());
        let tm_root = env.app_data.join("Token Monitor");
        write(&tm_root.join("session-usage-archive.sqlite"), b"db");
        let selection = SourceSelection { token_monitor: true, ..Default::default() };
        let first = scan_selected(&env, &selection);
        let (fp_a, ok) = compute_fingerprint(&first);
        assert!(ok);
        let mut wal = fs::File::create(tm_root.join("session-usage-archive.sqlite-wal")).unwrap();
        wal.write_all(b"wal bytes").unwrap();
        wal.sync_all().unwrap();
        let (fp_b, _) = compute_fingerprint(&scan_selected(&env, &selection));
        assert_ne!(fp_a, fp_b);
        // The shared-memory index changes on ordinary reads and must not affect the fingerprint.
        write(&tm_root.join("session-usage-archive.sqlite-shm"), b"ephemeral-index");
        let (fp_c, _) = compute_fingerprint(&scan_selected(&env, &selection));
        assert_eq!(fp_b, fp_c);
    }

    #[test]
    fn unavailable_selected_source_marks_fingerprint_not_ok() {
        let temp = tempfile::tempdir().unwrap();
        let env = env_for(temp.path());
        let selection = SourceSelection { token_monitor: true, pi: true, ..Default::default() };
        let scans = scan_selected(&env, &selection);
        let (_, ok) = compute_fingerprint(&scans);
        assert!(!ok);
        assert!(scans.iter().all(|scan| !scan.available));
    }
}
