use crate::error::{AppError, AppResult};
use crate::models::{DeletedArchive, RetentionPolicy};
use chrono::NaiveDateTime;
use std::collections::HashSet;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone)]
pub struct OwnedArchive {
    pub name: String,
    pub size: u64,
    pub timestamp: NaiveDateTime,
    pub suffix: u32,
}

#[derive(Debug, Clone, Default)]
pub struct RetentionOutcome {
    pub before_count: usize,
    pub before_bytes: u64,
    pub deleted: Vec<DeletedArchive>,
    pub remaining_count: usize,
    pub remaining_bytes: u64,
    pub warnings: Vec<String>,
    pub delete_failures: bool,
}

pub fn parse_owned_archive_name(name: &str, device: &str) -> Option<(NaiveDateTime, u32)> {
    let prefix = format!("ai-usage-backup-{device}-");
    let rest = name.strip_prefix(&prefix)?.strip_suffix(".zip")?;
    if rest.len() < 15 {
        return None;
    }
    let timestamp = NaiveDateTime::parse_from_str(&rest[..15], "%Y%m%d-%H%M%S").ok()?;
    let suffix_part = &rest[15..];
    let suffix = if suffix_part.is_empty() {
        0
    } else {
        let digits = suffix_part.strip_prefix('-')?;
        if digits.len() != 2 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        digits.parse::<u32>().ok()?
    };
    Some((timestamp, suffix))
}

pub fn list_owned_archives(dir: &Path, device: &str) -> AppResult<Vec<OwnedArchive>> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(AppError::io(format!("无法读取备份目录 {}", dir.display()), error)),
    };
    let mut archives = Vec::new();
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        let Some((timestamp, suffix)) = parse_owned_archive_name(name, device) else {
            continue;
        };
        let meta = match fs::symlink_metadata(entry.path()) {
            Ok(meta) => meta,
            Err(_) => continue,
        };
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            continue;
        }
        archives.push(OwnedArchive {
            name: name.to_string(),
            size: meta.len(),
            timestamp,
            suffix,
        });
    }
    archives.sort_by(|a, b| {
        a.timestamp
            .cmp(&b.timestamp)
            .then_with(|| a.suffix.cmp(&b.suffix))
    });
    Ok(archives)
}

pub fn retention_stats(dir: &Path, device: &str) -> AppResult<(usize, u64, Option<OwnedArchive>)> {
    let archives = list_owned_archives(dir, device)?;
    let count = archives.len();
    let bytes = archives.iter().map(|archive| archive.size).sum();
    Ok((count, bytes, archives.last().cloned()))
}

pub fn latest_over_limit(dir: &Path, device: &str, policy: &RetentionPolicy) -> bool {
    match retention_stats(dir, device) {
        Ok((_, _, Some(latest))) => policy
            .max_total_bytes
            .map(|limit| latest.size > limit)
            .unwrap_or(false),
        _ => false,
    }
}

pub fn apply_retention(
    dir: &Path,
    device: &str,
    policy: &RetentionPolicy,
    protected_name: Option<&str>,
) -> AppResult<RetentionOutcome> {
    let mut candidates = list_owned_archives(dir, device)?;
    let before_count = candidates.len();
    let before_bytes: u64 = candidates.iter().map(|archive| archive.size).sum();
    let mut outcome = RetentionOutcome {
        before_count,
        before_bytes,
        remaining_count: before_count,
        remaining_bytes: before_bytes,
        ..Default::default()
    };
    if candidates.is_empty() || (policy.max_count.is_none() && policy.max_total_bytes.is_none()) {
        return Ok(outcome);
    }

    let protected = protected_name
        .filter(|name| candidates.iter().any(|archive| archive.name == *name))
        .map(str::to_string)
        .unwrap_or_else(|| candidates.last().unwrap().name.clone());
    let protected_size = candidates
        .iter()
        .find(|archive| archive.name == protected)
        .map(|archive| archive.size)
        .unwrap_or(0);

    let mut total_count = before_count;
    let mut total_bytes = before_bytes;
    let mut failed: HashSet<String> = HashSet::new();
    let over_limit = |count: usize, bytes: u64| {
        policy.max_count.map(|limit| count > limit as usize).unwrap_or(false)
            || policy.max_total_bytes.map(|limit| bytes > limit).unwrap_or(false)
    };

    while over_limit(total_count, total_bytes) {
        let position = candidates
            .iter()
            .position(|archive| archive.name != protected && !failed.contains(&archive.name));
        let Some(position) = position else {
            break;
        };
        let archive = &candidates[position];
        match fs::remove_file(dir.join(&archive.name)) {
            Ok(()) => {
                outcome.deleted.push(DeletedArchive {
                    name: archive.name.clone(),
                    size_bytes: archive.size,
                });
                total_count = total_count.saturating_sub(1);
                total_bytes = total_bytes.saturating_sub(archive.size);
                candidates.remove(position);
            }
            Err(error) => {
                outcome.delete_failures = true;
                outcome.warnings.push(format!(
                    "无法删除旧归档 {}：{error}。已保留它并继续尝试其他旧归档。",
                    archive.name
                ));
                failed.insert(archive.name.clone());
            }
        }
    }

    if let Some(limit) = policy.max_total_bytes {
        if protected_size > limit {
            outcome.warnings.push(format!(
                "最新快照 {protected} 大小为 {protected_size} 字节，超过总大小上限 {limit} 字节；已保留最新一份并发出警告。"
            ));
        }
    }
    if let Ok(remaining) = list_owned_archives(dir, device) {
        outcome.remaining_count = remaining.len();
        outcome.remaining_bytes = remaining.iter().map(|archive| archive.size).sum();
        if over_limit(outcome.remaining_count, outcome.remaining_bytes)
            && outcome.warnings.is_empty()
        {
            outcome
                .warnings
                .push("保留策略未能完全满足，请检查旧归档权限与最新快照大小。".to_string());
        }
    }
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::DEFAULT_MAX_COUNT;
    use std::fs::File;
    use std::io::Write;

    fn make_archive(dir: &Path, device: &str, stamp: &str, suffix: Option<u32>, size: usize) -> String {
        let name = match suffix {
            Some(n) => format!("ai-usage-backup-{device}-{stamp}-{n:02}.zip"),
            None => format!("ai-usage-backup-{device}-{stamp}.zip"),
        };
        let mut file = File::create(dir.join(&name)).unwrap();
        file.write_all(&vec![b'x'; size]).unwrap();
        name
    }

    #[test]
    fn parser_matches_only_own_device_and_valid_stamp() {
        assert!(parse_owned_archive_name("ai-usage-backup-test-pc-20261222-113000.zip", "test-pc").is_some());
        assert!(parse_owned_archive_name("ai-usage-backup-test-pc-20261222-113000-02.zip", "test-pc").is_some());
        assert!(parse_owned_archive_name("ai-usage-backup-other-pc-20261222-113000.zip", "test-pc").is_none());
        assert!(parse_owned_archive_name("ai-usage-backup-test-pc-20261399-113000.zip", "test-pc").is_none());
        assert!(parse_owned_archive_name("ai-usage-backup-test-pc-20261222-113000.zip.part", "test-pc").is_none());
        assert!(parse_owned_archive_name("my-notes.zip", "test-pc").is_none());
    }

    #[test]
    fn default_keeps_latest_five_and_never_touches_other_files() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let mut names = Vec::new();
        for day in 1..=6 {
            names.push(make_archive(dir, "test-pc", &format!("202612{day:02}-090000"), None, 10));
        }
        fs::write(dir.join("notes.txt"), b"mine").unwrap();
        fs::write(dir.join("ai-usage-backup-other-pc-20261201-090000.zip"), b"other").unwrap();
        fs::create_dir(dir.join("ai-usage-backup-test-pc-20261201-090000.zip.part")).unwrap();
        let policy = RetentionPolicy::default();
        let outcome = apply_retention(dir, "test-pc", &policy, Some(&names[5])).unwrap();
        assert_eq!(outcome.deleted.len(), 1);
        assert_eq!(outcome.deleted[0].name, names[0]);
        assert_eq!(outcome.remaining_count, 5);
        assert!(dir.join(&names[0]).exists() == false);
        for name in &names[1..] {
            assert!(dir.join(name).is_file());
        }
        assert!(dir.join("notes.txt").is_file());
        assert!(dir.join("ai-usage-backup-other-pc-20261201-090000.zip").is_file());
        assert!(dir.join("ai-usage-backup-test-pc-20261201-090000.zip.part").is_dir());
    }

    #[test]
    fn size_limit_deletes_oldest_until_under_limit() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let a = make_archive(dir, "test-pc", "20261222-100000", None, 40);
        let b = make_archive(dir, "test-pc", "20261222-110000", None, 40);
        let c = make_archive(dir, "test-pc", "20261222-120000", None, 40);
        let policy = RetentionPolicy { max_count: None, max_total_bytes: Some(70) };
        let outcome = apply_retention(dir, "test-pc", &policy, Some(&c)).unwrap();
        assert_eq!(outcome.deleted.iter().map(|d| d.name.as_str()).collect::<Vec<_>>(), vec![a.as_str(), b.as_str()]);
        assert_eq!(outcome.remaining_count, 1);
        assert_eq!(outcome.remaining_bytes, 40);
        assert!(dir.join(c).is_file());
        assert!(outcome.warnings.is_empty());
    }

    #[test]
    fn both_limits_apply_together_and_unlimited_is_noop() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let mut names = Vec::new();
        for i in 0..4 {
            names.push(make_archive(dir, "test-pc", &format!("20261222-10000{i}"), None, 30));
        }
        let both = RetentionPolicy { max_count: Some(3), max_total_bytes: Some(70) };
        let outcome = apply_retention(dir, "test-pc", &both, Some(&names[3])).unwrap();
        assert_eq!(outcome.deleted.len(), 2);
        assert_eq!(outcome.remaining_count, 2);
        assert_eq!(outcome.remaining_bytes, 60);

        let unlimited = RetentionPolicy { max_count: None, max_total_bytes: None };
        let outcome = apply_retention(dir, "test-pc", &unlimited, Some(&names[3])).unwrap();
        assert!(outcome.deleted.is_empty());
        assert_eq!(outcome.remaining_count, 2);
    }

    #[test]
    fn latest_archive_larger_than_limit_is_kept_with_warning() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let old = make_archive(dir, "test-pc", "20261222-100000", None, 20);
        let latest = make_archive(dir, "test-pc", "20261222-110000", None, 100);
        let policy = RetentionPolicy { max_count: Some(DEFAULT_MAX_COUNT), max_total_bytes: Some(50) };
        let outcome = apply_retention(dir, "test-pc", &policy, Some(&latest)).unwrap();
        assert_eq!(outcome.deleted.iter().map(|d| d.name.as_str()).collect::<Vec<_>>(), vec![old.as_str()]);
        assert!(dir.join(&latest).is_file());
        assert_eq!(outcome.remaining_count, 1);
        assert_eq!(outcome.remaining_bytes, 100);
        assert!(outcome.warnings.iter().any(|w| w.contains("超过总大小上限")));
        assert!(latest_over_limit(dir, "test-pc", &policy));
    }

    #[test]
    fn protected_new_archive_is_never_deleted_even_if_not_latest_timestamp() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let future = make_archive(dir, "test-pc", "20261223-100000", None, 10);
        let older_new = make_archive(dir, "test-pc", "20261222-100000", None, 10);
        let policy = RetentionPolicy { max_count: Some(1), max_total_bytes: None };
        let outcome = apply_retention(dir, "test-pc", &policy, Some(&older_new)).unwrap();
        assert_eq!(outcome.deleted.len(), 1);
        assert_eq!(outcome.deleted[0].name, future);
        assert!(dir.join(&older_new).is_file());
        assert_eq!(outcome.remaining_count, 1);
    }
}
