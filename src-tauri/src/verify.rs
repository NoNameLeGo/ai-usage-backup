use crate::error::{AppError, AppResult};
use crate::models::{
    ExtractReport, ExtractRequest, Manifest, SourceSummary, VerificationReport, APP_FORMAT,
    FORMAT_VERSION,
};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use zip::ZipArchive;

const MAX_ARCHIVE_ENTRIES: usize = 200_000;
const MAX_TOTAL_UNCOMPRESSED: u64 = 1024 * 1024 * 1024 * 1024;
const MAX_CONTROL_BYTES: u64 = 64 * 1024 * 1024;
const MAX_ISSUES: usize = 50;
const CONTROL_FILES: [&str; 3] = ["manifest.json", "checksums.sha256", "RESTORE.md"];

fn push_issue(issues: &mut Vec<String>, message: impl Into<String>) {
    if issues.len() < MAX_ISSUES {
        issues.push(message.into());
    }
}

fn is_reserved_windows_name(component: &str) -> bool {
    let stem = component.split('.').next().unwrap_or(component).to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }
    if let Some(rest) = stem.strip_prefix("COM").or_else(|| stem.strip_prefix("LPT")) {
        return rest.len() == 1 && matches!(rest.as_bytes()[0], b'1'..=b'9');
    }
    false
}

pub fn is_safe_archive_path(path: &str) -> bool {
    if path.is_empty() || path.len() > 1024 {
        return false;
    }
    if path.starts_with('/') || path.ends_with('/') || path.contains('\\') || path.contains('\0') {
        return false;
    }
    for component in path.split('/') {
        if component.is_empty() || component == "." || component == ".." {
            return false;
        }
        if component.ends_with('.') || component.ends_with(' ') {
            return false;
        }
        if component.chars().any(|ch| {
            ch.is_control() || matches!(ch, '<' | '>' | '"' | '|' | '?' | '*' | ':')
        }) {
            return false;
        }
        if is_reserved_windows_name(component) {
            return false;
        }
    }
    true
}

#[derive(Debug, Clone)]
struct EntryDigest {
    size: u64,
    sha256: String,
}

#[derive(Debug, Clone)]
struct ExpectedDigests {
    checksums: BTreeMap<String, String>,
}

fn parse_checksums(
    bytes: &[u8],
    actual: &HashMap<String, EntryDigest>,
    issues: &mut Vec<String>,
) -> Option<BTreeMap<String, String>> {
    let text = match std::str::from_utf8(bytes) {
        Ok(text) => text,
        Err(_) => {
            push_issue(issues, "checksums.sha256 不是有效 UTF-8");
            return None;
        }
    };
    let mut map = BTreeMap::new();
    for (index, line) in text.lines().enumerate() {
        let line_number = index + 1;
        if line.len() < 67 {
            push_issue(issues, format!("checksums.sha256 第 {line_number} 行格式无效"));
            continue;
        }
        let digest = &line[..64];
        if !digest.bytes().all(|byte| byte.is_ascii_hexdigit()) || &line[64..66] != "  " {
            push_issue(issues, format!("checksums.sha256 第 {line_number} 行格式无效"));
            continue;
        }
        let path = &line[66..];
        if path == "checksums.sha256" {
            push_issue(issues, "checksums.sha256 不得包含自身");
            continue;
        }
        if !is_safe_archive_path(path) {
            push_issue(issues, format!("checksums.sha256 含不安全路径：{path}"));
            continue;
        }
        let digest = digest.to_ascii_lowercase();
        if map.insert(path.to_string(), digest).is_some() {
            push_issue(issues, format!("checksums.sha256 含重复路径：{path}"));
        }
    }

    let expected: HashSet<&String> = actual.keys().filter(|name| *name != "checksums.sha256").collect();
    let listed: HashSet<&String> = map.keys().collect();
    for missing in expected.difference(&listed) {
        push_issue(issues, format!("checksums.sha256 缺少条目：{missing}"));
    }
    for extra in listed.difference(&expected) {
        push_issue(issues, format!("checksums.sha256 含归档中不存在的条目：{extra}"));
    }
    for (name, expected_hash) in &map {
        if let Some(entry) = actual.get(name) {
            if !entry.sha256.eq_ignore_ascii_case(expected_hash) {
                push_issue(issues, format!("SHA-256 不匹配：{name}"));
            }
        }
    }
    Some(map)
}

fn source_kind_for_path(path: &str) -> Option<&'static str> {
    if path.starts_with("token-monitor/") {
        Some("token_monitor")
    } else if path.starts_with("sources/pi/sessions/") {
        Some("pi")
    } else if path.starts_with("sources/pi-default/sessions/") {
        Some("pi_default")
    } else if path.starts_with("sources/dsh/sessions/") {
        Some("dsh")
    } else {
        None
    }
}

fn label_for_kind(kind: &str) -> Option<&'static str> {
    match kind {
        "token_monitor" => Some("Token Monitor 用量归档"),
        "pi" => Some("Pi 原始会话"),
        "pi_default" => Some("Pi 默认目录（附加）"),
        "dsh" => Some("DeepSeekRuntime 原始会话"),
        _ => None,
    }
}

fn analyze_archive(path: &Path) -> (VerificationReport, Option<ExpectedDigests>) {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) => return (VerificationReport::invalid(format!("无法打开归档：{error}")), None),
    };
    let mut archive = match ZipArchive::new(file) {
        Ok(archive) => archive,
        Err(error) => return (VerificationReport::invalid(format!("不是可读的 ZIP：{error}")), None),
    };
    let mut issues = Vec::new();
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return (
            VerificationReport::invalid(format!(
                "归档条目数 {} 超过安全上限 {MAX_ARCHIVE_ENTRIES}",
                archive.len()
            )),
            None,
        );
    }

    let mut seen = HashSet::new();
    let mut actual: HashMap<String, EntryDigest> = HashMap::new();
    let mut captured: HashMap<String, Vec<u8>> = HashMap::new();
    let mut declared_total: u64 = 0;
    let mut too_large = false;
    let mut buffer = vec![0_u8; 64 * 1024];

    for index in 0..archive.len() {
        let mut entry = match archive.by_index(index) {
            Ok(entry) => entry,
            Err(error) => {
                push_issue(&mut issues, format!("无法读取第 {} 个 ZIP 条目：{error}", index + 1));
                continue;
            }
        };
        let name = entry.name().to_string();
        if name.is_empty() || name.ends_with('/') {
            push_issue(&mut issues, format!("不允许目录或空名条目：{name:?}"));
            continue;
        }
        if !is_safe_archive_path(&name) {
            push_issue(&mut issues, format!("归档含不安全路径：{name}"));
            continue;
        }
        if !seen.insert(name.clone()) {
            push_issue(&mut issues, format!("归档含重复条目：{name}"));
            continue;
        }
        if let Some(mode) = entry.unix_mode() {
            if mode & 0o170000 == 0o120000 {
                push_issue(&mut issues, format!("归档不允许符号链接条目：{name}"));
                continue;
            }
        }
        let declared_size = entry.size();
        declared_total = declared_total.saturating_add(declared_size);
        if declared_total > MAX_TOTAL_UNCOMPRESSED {
            push_issue(&mut issues, "归档声明解压大小超过安全上限 1 TiB");
            too_large = true;
            break;
        }
        let capture = CONTROL_FILES.contains(&name.as_str()) && name != "RESTORE.md";
        let mut captured_bytes = if capture && declared_size <= MAX_CONTROL_BYTES {
            Some(Vec::with_capacity(declared_size as usize))
        } else {
            None
        };
        let mut hasher = Sha256::new();
        let mut actual_size = 0_u64;
        let mut read_failed = false;
        loop {
            match entry.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    actual_size = actual_size.saturating_add(count as u64);
                    hasher.update(&buffer[..count]);
                    if let Some(bytes) = captured_bytes.as_mut() {
                        if bytes.len().saturating_add(count) <= MAX_CONTROL_BYTES as usize {
                            bytes.extend_from_slice(&buffer[..count]);
                        } else {
                            captured_bytes = None;
                        }
                    }
                }
                Err(error) => {
                    push_issue(&mut issues, format!("读取 {name} 失败（可能损坏或 CRC 不符）：{error}"));
                    read_failed = true;
                    break;
                }
            }
        }
        if read_failed {
            continue;
        }
        if actual_size != declared_size {
            push_issue(
                &mut issues,
                format!("{name} 实际解压大小 {actual_size} 与声明 {declared_size} 不一致"),
            );
        }
        if capture && captured_bytes.is_none() {
            push_issue(&mut issues, format!("控制文件 {name} 过大，拒绝解析"));
        }
        let digest = hex::encode(hasher.finalize());
        if let Some(bytes) = captured_bytes {
            captured.insert(name.clone(), bytes);
        }
        actual.insert(
            name,
            EntryDigest {
                size: actual_size,
                sha256: digest,
            },
        );
    }

    if too_large {
        return (
            VerificationReport {
                valid: false,
                snapshot_id: None,
                created_at: None,
                app_version: None,
                file_count: 0,
                total_bytes: 0,
                sources: Vec::new(),
                issues,
            },
            None,
        );
    }

    for required in CONTROL_FILES {
        if !actual.contains_key(required) {
            push_issue(&mut issues, format!("缺少必要控制文件：{required}"));
        }
    }

    let checksums = match captured.get("checksums.sha256") {
        Some(bytes) => parse_checksums(bytes, &actual, &mut issues),
        None => None,
    };

    let mut report = VerificationReport {
        valid: false,
        snapshot_id: None,
        created_at: None,
        app_version: None,
        file_count: 0,
        total_bytes: 0,
        sources: Vec::new(),
        issues: Vec::new(),
    };

    if let Some(manifest_bytes) = captured.get("manifest.json") {
        match serde_json::from_slice::<Manifest>(manifest_bytes) {
            Ok(manifest) => {
                if manifest.format != APP_FORMAT {
                    push_issue(&mut issues, format!("未知归档格式：{}", manifest.format));
                }
                if manifest.format_version != FORMAT_VERSION {
                    push_issue(
                        &mut issues,
                        format!("不支持的归档格式版本：{}", manifest.format_version),
                    );
                }
                if manifest.snapshot_id.trim().is_empty() {
                    push_issue(&mut issues, "manifest.snapshotId 为空");
                }
                if manifest.encrypted {
                    push_issue(&mut issues, "首版不支持加密归档");
                }
                if chrono::DateTime::parse_from_rfc3339(&manifest.created_at).is_err() {
                    push_issue(&mut issues, "manifest.createdAt 不是有效 RFC3339 时间");
                }
                report.snapshot_id = Some(manifest.snapshot_id.clone());
                report.created_at = Some(manifest.created_at.clone());
                report.app_version = Some(manifest.app_version.clone());

                let payload: BTreeMap<String, &EntryDigest> = actual
                    .iter()
                    .filter(|(name, _)| !CONTROL_FILES.contains(&name.as_str()))
                    .map(|(name, digest)| (name.clone(), digest))
                    .collect();
                report.file_count = payload.len();
                report.total_bytes = payload.values().map(|entry| entry.size).sum();

                let mut manifest_paths = HashSet::new();
                for item in &manifest.files {
                    if !is_safe_archive_path(&item.path) || CONTROL_FILES.contains(&item.path.as_str()) {
                        push_issue(&mut issues, format!("manifest 含非法负载路径：{}", item.path));
                        continue;
                    }
                    if !manifest_paths.insert(item.path.clone()) {
                        push_issue(&mut issues, format!("manifest.files 含重复路径：{}", item.path));
                        continue;
                    }
                    match payload.get(&item.path) {
                        Some(actual_entry) => {
                            if item.size != actual_entry.size {
                                push_issue(&mut issues, format!("manifest 大小不符：{}", item.path));
                            }
                            if !item.sha256.eq_ignore_ascii_case(&actual_entry.sha256) {
                                push_issue(&mut issues, format!("manifest SHA-256 不符：{}", item.path));
                            }
                        }
                        None => push_issue(
                            &mut issues,
                            format!("manifest 列出但归档中不存在：{}", item.path),
                        ),
                    }
                    if chrono::DateTime::parse_from_rfc3339(&item.mtime).is_err() {
                        push_issue(&mut issues, format!("manifest mtime 无效：{}", item.path));
                    }
                }
                for path in payload.keys() {
                    if !manifest_paths.contains(path) {
                        push_issue(&mut issues, format!("归档负载未在 manifest 中列出：{path}"));
                    }
                }

                let mut groups: BTreeMap<&'static str, (usize, u64)> = BTreeMap::new();
                for (path, entry) in &payload {
                    match source_kind_for_path(path) {
                        Some(kind) => {
                            let group = groups.entry(kind).or_insert((0, 0));
                            group.0 += 1;
                            group.1 = group.1.saturating_add(entry.size);
                        }
                        None => push_issue(&mut issues, format!("未知来源前缀的负载路径：{path}")),
                    }
                }

                let mut listed_sources: HashMap<String, (usize, u64)> = HashMap::new();
                for source in &manifest.sources {
                    if listed_sources
                        .insert(
                            source.kind.clone(),
                            (source.file_count, source.total_bytes),
                        )
                        .is_some()
                    {
                        push_issue(&mut issues, format!("manifest.sources 重复来源：{}", source.kind));
                        continue;
                    }
                    let Some(label) = label_for_kind(&source.kind) else {
                        push_issue(&mut issues, format!("manifest.sources 未知来源：{}", source.kind));
                        continue;
                    };
                    match groups.get(source.kind.as_str()) {
                        Some((count, bytes)) => {
                            if *count != source.file_count || *bytes != source.total_bytes {
                                push_issue(
                                    &mut issues,
                                    format!("manifest.sources 统计不符：{}", source.kind),
                                );
                            }
                        }
                        None if source.file_count == 0 && source.total_bytes == 0 => {}
                        None => push_issue(
                            &mut issues,
                            format!("manifest.sources 列出的来源没有对应负载：{}", source.kind),
                        ),
                    }
                    report.sources.push(SourceSummary {
                        kind: source.kind.clone(),
                        label: label.to_string(),
                        file_count: source.file_count,
                        total_bytes: source.total_bytes,
                    });
                }
                for (kind, (count, bytes)) in groups {
                    match listed_sources.get(kind) {
                        Some((listed_count, listed_bytes))
                            if *listed_count == count && *listed_bytes == bytes => {}
                        Some(_) => {}
                        None => push_issue(
                            &mut issues,
                            format!("manifest.sources 缺少实际存在的来源：{kind}"),
                        ),
                    }
                }
            }
            Err(error) => push_issue(&mut issues, format!("manifest.json 无法解析：{error}")),
        }
    }

    report.issues = issues;
    report.valid = report.issues.is_empty();
    let expected = if report.valid {
        checksums.map(|checksums| ExpectedDigests { checksums })
    } else {
        None
    };
    (report, expected)
}

pub fn verify_snapshot(path: &Path) -> VerificationReport {
    analyze_archive(path).0
}

fn safe_join(root: &Path, archive_path: &str) -> AppResult<PathBuf> {
    if !is_safe_archive_path(archive_path) {
        return Err(AppError::new(
            "unsafe_archive_path",
            format!("拒绝不安全的归档路径：{archive_path}"),
        ));
    }
    let mut target = root.to_path_buf();
    for component in archive_path.split('/') {
        target.push(component);
    }
    Ok(target)
}

fn ensure_parent_dirs(
    destination: &Path,
    parent: &Path,
    created_dirs: &mut Vec<PathBuf>,
) -> AppResult<()> {
    let relative = parent.strip_prefix(destination).map_err(|_| {
        AppError::new("unsafe_archive_path", "归档条目父目录位于目标目录之外")
    })?;
    let mut current = destination.to_path_buf();
    for component in relative.components() {
        let Component::Normal(part) = component else {
            return Err(AppError::new(
                "unsafe_archive_path",
                "归档条目父目录包含非法路径组件",
            ));
        };
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_dir() && !meta.file_type().is_symlink() => {}
            Ok(_) => {
                return Err(AppError::new(
                    "destination_not_directory",
                    format!("目标路径中存在非目录或符号链接：{}", current.display()),
                ));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir(&current).map_err(|e| {
                    AppError::io(format!("无法创建目录 {}", current.display()), e)
                })?;
                created_dirs.push(current.clone());
            }
            Err(error) => {
                return Err(AppError::io(
                    format!("无法访问目标目录 {}", current.display()),
                    error,
                ));
            }
        }
    }
    Ok(())
}

pub fn extract_snapshot(request: &ExtractRequest) -> AppResult<ExtractReport> {
    if request.destination.trim().is_empty() {
        return Err(AppError::new("invalid_destination", "请选择解压目标目录"));
    }
    let destination = PathBuf::from(&request.destination);
    let mut created_dirs: Vec<PathBuf> = Vec::new();
    let existed = destination.exists();
    if existed {
        let meta = fs::symlink_metadata(&destination)
            .map_err(|e| AppError::io("无法访问解压目标目录", e))?;
        if !meta.file_type().is_dir() || meta.file_type().is_symlink() {
            return Err(AppError::new(
                "destination_not_directory",
                "解压目标不是普通目录，请重新选择",
            ));
        }
        let mut entries = fs::read_dir(&destination)
            .map_err(|e| AppError::io("无法读取解压目标目录", e))?;
        if entries.next().is_some() {
            return Err(AppError::new(
                "destination_not_empty",
                "目标目录非空。为不覆盖已有文件，请选择一个空目录或新建目录。",
            ));
        }
    } else {
        fs::create_dir_all(&destination)
            .map_err(|e| AppError::io("无法创建解压目标目录", e))?;
        created_dirs.push(destination.clone());
    }

    let archive_path = Path::new(&request.zip_path);
    let (report, expected) = analyze_archive(archive_path);
    if !report.valid {
        cleanup_created(&[], &created_dirs);
        let detail = report.issues.iter().take(3).cloned().collect::<Vec<_>>().join("；");
        return Err(AppError::new(
            "verification_failed",
            format!("归档校验未通过，未解压：{detail}"),
        ));
    }
    let Some(expected) = expected else {
        cleanup_created(&[], &created_dirs);
        return Err(AppError::new("verification_failed", "无法取得校验和清单，未解压"));
    };

    let file = File::open(archive_path).map_err(|e| AppError::io("无法打开归档", e))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| AppError::new("zip_error", format!("无法读取 ZIP：{e}")))?;
    let destination_canonical = fs::canonicalize(&destination)
        .map_err(|e| AppError::io("无法规范化目标目录", e))?;
    let mut created_files: Vec<PathBuf> = Vec::new();
    let mut files_extracted = 0_usize;
    let mut bytes_extracted = 0_u64;
    let mut buffer = vec![0_u8; 64 * 1024];

    let result: AppResult<()> = (|| {
        for index in 0..archive.len() {
            let mut entry = archive
                .by_index(index)
                .map_err(|e| AppError::new("zip_error", format!("无法读取 ZIP 条目：{e}")))?;
            let name = entry.name().to_string();
            if !is_safe_archive_path(&name) {
                return Err(AppError::new(
                    "unsafe_archive_path",
                    format!("拒绝不安全的归档路径：{name}"),
                ));
            }
            let target = safe_join(&destination, &name)?;
            let parent = target
                .parent()
                .ok_or_else(|| AppError::new("unsafe_archive_path", "归档条目缺少父目录"))?;
            ensure_parent_dirs(&destination, parent, &mut created_dirs)?;
            let parent_canonical = fs::canonicalize(parent)
                .map_err(|e| AppError::io("无法规范化解压父目录", e))?;
            if !parent_canonical.starts_with(&destination_canonical) {
                return Err(AppError::new(
                    "unsafe_archive_path",
                    "拒绝写到目标目录之外",
                ));
            }
            let mut output = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
                .map_err(|error| {
                    if error.kind() == std::io::ErrorKind::AlreadyExists {
                        AppError::new(
                            "destination_not_empty",
                            format!("目标中已存在同名文件，绝不覆盖：{name}"),
                        )
                    } else {
                        AppError::io(format!("无法创建解压文件 {name}"), error)
                    }
                })?;
            created_files.push(target);
            let mut hasher = Sha256::new();
            let mut written = 0_u64;
            loop {
                let count = entry
                    .read(&mut buffer)
                    .map_err(|e| AppError::new("zip_error", format!("读取 {name} 失败：{e}")))?;
                if count == 0 {
                    break;
                }
                output
                    .write_all(&buffer[..count])
                    .map_err(|e| AppError::io(format!("写入 {name} 失败"), e))?;
                hasher.update(&buffer[..count]);
                written = written.saturating_add(count as u64);
            }
            output
                .flush()
                .map_err(|e| AppError::io(format!("刷新 {name} 失败"), e))?;
            let digest = hex::encode(hasher.finalize());
            if name != "checksums.sha256" {
                match expected.checksums.get(&name) {
                    Some(want) if want.eq_ignore_ascii_case(&digest) => {}
                    Some(_) => {
                        return Err(AppError::new(
                            "verification_failed",
                            format!("解压时复验 SHA-256 失败：{name}"),
                        ));
                    }
                    None => {
                        return Err(AppError::new(
                            "verification_failed",
                            format!("校验和清单缺少：{name}"),
                        ));
                    }
                }
            }
            files_extracted += 1;
            bytes_extracted = bytes_extracted.saturating_add(written);
        }
        Ok(())
    })();

    if let Err(error) = result {
        cleanup_created(&created_files, &created_dirs);
        return Err(error);
    }

    Ok(ExtractReport {
        destination: destination.to_string_lossy().to_string(),
        files_extracted,
        bytes_extracted,
        snapshot_id: report.snapshot_id.unwrap_or_default(),
    })
}

fn cleanup_created(files: &[PathBuf], dirs: &[PathBuf]) {
    for file in files.iter().rev() {
        let _ = fs::remove_file(file);
    }
    for dir in dirs.iter().rev() {
        let _ = fs::remove_dir(dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ManifestFile, ManifestSource, ManifestSkipped, Trigger};
    use chrono::{TimeZone, Utc};
    use std::io::Cursor;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    fn valid_payload() -> Vec<(&'static str, &'static [u8])> {
        vec![
            ("token-monitor/daily-history-calendars.json", b"[]".as_slice()),
            ("sources/pi/sessions/project-a/chat.jsonl", b"{\"dummy\":true}\n".as_slice()),
        ]
    }

    fn build_archive(path: &Path) {
        let files = valid_payload();
        let mut manifest_files = Vec::new();
        let mut checksum_lines: Vec<(String, String)> = Vec::new();
        for (name, bytes) in &files {
            manifest_files.push(ManifestFile {
                path: name.to_string(),
                size: bytes.len() as u64,
                mtime: "2026-12-22T00:00:00Z".to_string(),
                sha256: hex::encode(Sha256::digest(bytes)),
            });
        }
        manifest_files.sort_by(|a, b| a.path.cmp(&b.path));
        let manifest = Manifest {
            format: APP_FORMAT.to_string(),
            format_version: FORMAT_VERSION,
            app_version: "0.1.0".to_string(),
            snapshot_id: "test-snapshot".to_string(),
            created_at: "2026-12-22T00:00:00.000Z".to_string(),
            timezone_offset_minutes: 480,
            trigger: Trigger::Manual,
            device: "test-pc".to_string(),
            hostname: Some("TEST-PC".to_string()),
            encrypted: false,
            selected_sources: vec!["token_monitor".to_string(), "pi".to_string()],
            sources: vec![
                ManifestSource { kind: "token_monitor".to_string(), root: "%APPDATA%\\Token Monitor".to_string(), file_count: 1, total_bytes: 2 },
                ManifestSource { kind: "pi".to_string(), root: "%USERPROFILE%\\.pi\\agent\\sessions".to_string(), file_count: 1, total_bytes: 15 },
            ],
            files: manifest_files,
            skipped: Vec::<ManifestSkipped>::new(),
            warnings: Vec::new(),
        };
        let manifest_bytes = serde_json::to_vec_pretty(&manifest).unwrap();
        let restore = "# 恢复说明\n\n测试。\n".as_bytes().to_vec();
        checksum_lines.push(("manifest.json".to_string(), hex::encode(Sha256::digest(&manifest_bytes))));
        checksum_lines.push(("RESTORE.md".to_string(), hex::encode(Sha256::digest(&restore))));
        for (name, bytes) in &files {
            checksum_lines.push((name.to_string(), hex::encode(Sha256::digest(bytes))));
        }
        checksum_lines.sort_by(|a, b| a.0.cmp(&b.0));
        let checksums = checksum_lines
            .iter()
            .map(|(name, hash)| format!("{hash}  {name}\n"))
            .collect::<String>();
        let out = File::create(path).unwrap();
        let mut zip = ZipWriter::new(out);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, bytes) in &files {
            zip.start_file(*name, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.start_file("manifest.json", options).unwrap();
        zip.write_all(&manifest_bytes).unwrap();
        zip.start_file("RESTORE.md", options).unwrap();
        zip.write_all(&restore).unwrap();
        zip.start_file("checksums.sha256", options).unwrap();
        zip.write_all(checksums.as_bytes()).unwrap();
        zip.finish().unwrap();
    }

    fn raw_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let out = File::create(path).unwrap();
        let mut zip = ZipWriter::new(out);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, bytes) in entries {
            zip.start_file(*name, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn safe_path_rejects_traversal_ads_and_windows_reserved_names() {
        for valid in ["manifest.json", "sources/pi/sessions/a/chat.jsonl", "a b/c.jsonl"] {
            assert!(is_safe_archive_path(valid), "{valid}");
        }
        for invalid in [
            "", "/abs", "../evil", "a/../b", "a/./b", "a\\b", "C:/x", "a/b:c", "a/CON", "a/NUL.txt",
            "a/COM1.log", "a/LPT9", "a/trailing.", "a/trailing ", "a//b", "a/b/", "a/<x>",
        ] {
            assert!(!is_safe_archive_path(invalid), "{invalid}");
        }
    }

    #[test]
    fn verify_accepts_valid_archive_and_rejects_tamper() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("valid.zip");
        build_archive(&path);
        let report = verify_snapshot(&path);
        assert!(report.valid, "{:?}", report.issues);
        assert_eq!(report.file_count, 2);
        assert_eq!(report.snapshot_id.as_deref(), Some("test-snapshot"));

        let tampered = temp.path().join("tampered.zip");
        let mut bytes = fs::read(&path).unwrap();
        // Flip a byte in the compressed payload region; any mismatch/corruption must fail.
        let pos = bytes.len() / 3;
        bytes[pos] ^= 0x55;
        fs::write(&tampered, bytes).unwrap();
        let report = verify_snapshot(&tampered);
        assert!(!report.valid);
    }

    #[test]
    fn verify_rejects_missing_extra_duplicate_and_traversal_entries() {
        let temp = tempfile::tempdir().unwrap();
        let valid = temp.path().join("valid.zip");
        build_archive(&valid);
        let bytes = fs::read(&valid).unwrap();
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).unwrap();
            let mut data = Vec::new();
            entry.read_to_end(&mut data).unwrap();
            entries.push((entry.name().to_string(), data));
        }
        // Missing RESTORE.md.
        let missing = temp.path().join("missing.zip");
        let filtered: Vec<(&str, &[u8])> = entries.iter().filter(|(n, _)| n != "RESTORE.md").map(|(n, d)| (n.as_str(), d.as_slice())).collect();
        raw_zip(&missing, &filtered);
        assert!(!verify_snapshot(&missing).valid);
        // Extra unlisted entry.
        let extra = temp.path().join("extra.zip");
        let mut with_extra: Vec<(&str, &[u8])> = entries.iter().map(|(n, d)| (n.as_str(), d.as_slice())).collect();
        with_extra.push(("evil.txt", b"extra"));
        raw_zip(&extra, &with_extra);
        assert!(!verify_snapshot(&extra).valid);
        // Traversal entry.
        let traversal = temp.path().join("traversal.zip");
        let mut with_traversal: Vec<(&str, &[u8])> = entries.iter().map(|(n, d)| (n.as_str(), d.as_slice())).collect();
        with_traversal.push(("../outside.txt", b"evil"));
        raw_zip(&traversal, &with_traversal);
        assert!(!verify_snapshot(&traversal).valid);
    }

    #[test]
    fn extract_requires_empty_destination_and_roundtrips() {
        let temp = tempfile::tempdir().unwrap();
        let archive = temp.path().join("valid.zip");
        build_archive(&archive);
        let dest = temp.path().join("restore");
        let report = extract_snapshot(&ExtractRequest {
            zip_path: archive.to_string_lossy().to_string(),
            destination: dest.to_string_lossy().to_string(),
        })
        .unwrap();
        assert_eq!(report.files_extracted, 5);
        assert!(dest.join("manifest.json").is_file());
        assert!(dest.join("sources/pi/sessions/project-a/chat.jsonl").is_file());
        assert_eq!(fs::read(dest.join("token-monitor/daily-history-calendars.json")).unwrap(), b"[]");
        // Non-empty destination is refused and existing file is untouched.
        fs::write(dest.join("keep.txt"), b"mine").unwrap();
        let error = extract_snapshot(&ExtractRequest {
            zip_path: archive.to_string_lossy().to_string(),
            destination: dest.to_string_lossy().to_string(),
        })
        .unwrap_err();
        assert_eq!(error.code, "destination_not_empty");
        assert_eq!(fs::read(dest.join("keep.txt")).unwrap(), b"mine");
    }

    #[test]
    fn extract_rejects_tampered_archive_without_writing() {
        let temp = tempfile::tempdir().unwrap();
        let archive = temp.path().join("bad.zip");
        let manifest = br#"{"format":"ai-usage-backup"}"#;
        raw_zip(&archive, &[("manifest.json", manifest), ("../evil.txt", b"evil")]);
        let dest = temp.path().join("restore");
        let error = extract_snapshot(&ExtractRequest {
            zip_path: archive.to_string_lossy().to_string(),
            destination: dest.to_string_lossy().to_string(),
        })
        .unwrap_err();
        assert_eq!(error.code, "verification_failed");
        assert!(!dest.exists() || fs::read_dir(&dest).unwrap().next().is_none());
        assert!(!temp.path().join("evil.txt").exists());
    }
}
