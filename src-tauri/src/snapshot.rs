use crate::error::{AppError, AppResult};
use crate::models::{
    Manifest, ManifestFile, ManifestSkipped, ManifestSource, SourceSelection, Trigger,
    APP_FORMAT, FORMAT_VERSION,
};
use crate::paths::{utc_rfc3339, EnvSnapshot};
use crate::sources::{SourceKind, SourceScan};
use crate::verify::verify_snapshot;
use chrono::{DateTime, Local, SecondsFormat, Utc};
use rusqlite::backup::Backup;
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const IO_BUFFER: usize = 256 * 1024;

#[derive(Debug, Clone)]
pub struct ArchivedFile {
    pub source_kind: SourceKind,
    pub archive_path: String,
    pub staged_path: PathBuf,
    pub size: u64,
    pub mtime: SystemTime,
    pub sha256: String,
}

#[derive(Debug)]
pub struct BuiltSnapshot {
    pub file_name: String,
    pub part_path: PathBuf,
    pub size_bytes: u64,
    pub sha256: String,
    pub snapshot_id: String,
    pub created_at: String,
    pub manifest: Manifest,
    pub raw_included: bool,
    pub quality_complete: bool,
    pub published_path: Option<PathBuf>,
}

impl Drop for BuiltSnapshot {
    fn drop(&mut self) {
        if self.part_path.exists() {
            let _ = fs::remove_file(&self.part_path);
        }
    }
}

pub fn file_name_for(device: &str, now: DateTime<Local>, suffix: Option<u32>) -> String {
    let stamp = now.format("%Y%m%d-%H%M%S");
    match suffix {
        Some(number) => format!("ai-usage-backup-{device}-{stamp}-{number:02}.zip"),
        None => format!("ai-usage-backup-{device}-{stamp}.zip"),
    }
}

pub fn generate_file_name(
    device: &str,
    now: DateTime<Local>,
    existing: &HashSet<String>,
) -> AppResult<String> {
    let first = file_name_for(device, now, None);
    if !existing.contains(&first) {
        return Ok(first);
    }
    for number in 2..=99 {
        let candidate = file_name_for(device, now, Some(number));
        if !existing.contains(&candidate) {
            return Ok(candidate);
        }
    }
    Err(AppError::new(
        "archive_name_exhausted",
        "同一秒内可用的归档文件名后缀已用尽，请稍后重试",
    ))
}

fn sha256_file(path: &Path) -> Result<String, std::io::Error> {
    let mut input = BufReader::new(File::open(path)?);
    let mut hasher = Sha256::new();
    let mut buffer = vec![0_u8; IO_BUFFER];
    loop {
        let count = input.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(hex::encode(hasher.finalize()))
}

struct CopiedFile {
    size: u64,
    mtime: SystemTime,
    sha256: String,
    changed: bool,
}

fn copy_regular_file(source: &Path, destination: &Path) -> Result<CopiedFile, String> {
    let before = fs::metadata(source).map_err(|e| format!("无法读取源文件元数据：{e}"))?;
    if !before.is_file() {
        return Err("源路径不是普通文件".to_string());
    }
    let mtime = before.modified().unwrap_or(UNIX_EPOCH);
    let mut input = BufReader::new(File::open(source).map_err(|e| format!("无法打开源文件：{e}"))?);
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|e| format!("无法创建暂存文件：{e}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0_u8; IO_BUFFER];
    let mut total = 0_u64;
    loop {
        let count = input
            .read(&mut buffer)
            .map_err(|e| format!("读取源文件失败：{e}"))?;
        if count == 0 {
            break;
        }
        output
            .write_all(&buffer[..count])
            .map_err(|e| format!("写入暂存文件失败：{e}"))?;
        hasher.update(&buffer[..count]);
        total = total.saturating_add(count as u64);
    }
    output
        .flush()
        .map_err(|e| format!("刷新暂存文件失败：{e}"))?;
    let after = fs::metadata(source).ok();
    let changed = match after {
        Some(meta) => {
            meta.len() != before.len()
                || meta.modified().ok() != before.modified().ok()
                || total != before.len()
        }
        None => true,
    };
    Ok(CopiedFile {
        size: total,
        mtime,
        sha256: hex::encode(hasher.finalize()),
        changed,
    })
}

fn copy_new_file(source: &Path, destination: &Path) -> Result<(), String> {
    let input = File::open(source).map_err(|e| format!("无法打开 {}：{e}", source.display()))?;
    let mut input = BufReader::new(input);
    let output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|e| format!("无法创建私有 SQLite 副本 {}：{e}", destination.display()))?;
    let mut output = BufWriter::new(output);
    std::io::copy(&mut input, &mut output).map_err(|e| format!("复制 SQLite 源文件失败：{e}"))?;
    output.flush().map_err(|e| format!("刷新 SQLite 私有副本失败：{e}"))?;
    Ok(())
}

fn sqlite_source_stamp(path: &Path) -> Option<(u64, Option<SystemTime>)> {
    fs::symlink_metadata(path).ok().and_then(|meta| {
        if meta.file_type().is_file() && !meta.file_type().is_symlink() {
            Some((meta.len(), meta.modified().ok()))
        } else {
            None
        }
    })
}

fn snapshot_sqlite_file(source: &Path, destination: &Path) -> Result<CopiedFile, String> {
    let source_meta = fs::metadata(source).map_err(|e| format!("无法读取 SQLite 元数据：{e}"))?;
    let mtime = source_meta.modified().unwrap_or(UNIX_EPOCH);
    let wal_source = PathBuf::from(format!("{}-wal", source.to_string_lossy()));
    let scratch_parent = destination
        .parent()
        .ok_or_else(|| "SQLite 暂存目标缺少父目录".to_string())?;
    let mut last_error = String::new();

    for _attempt in 0..3 {
        let scratch = tempfile::Builder::new()
            .prefix(".ai-usage-backup-sqlite-")
            .tempdir_in(scratch_parent)
            .map_err(|e| format!("无法创建 SQLite 私有复制目录：{e}"))?;
        let copied_main = scratch.path().join("live.sqlite");
        let copied_wal = scratch.path().join("live.sqlite-wal");
        let before = (sqlite_source_stamp(source), sqlite_source_stamp(&wal_source));
        let copy_result = (|| -> Result<(), String> {
            copy_new_file(source, &copied_main)?;
            match fs::metadata(&wal_source) {
                Ok(meta) if meta.len() > 0 => copy_new_file(&wal_source, &copied_wal)?,
                _ => {}
            }
            Ok(())
        })();
        if let Err(error) = copy_result {
            last_error = error;
            continue;
        }
        let after = (sqlite_source_stamp(source), sqlite_source_stamp(&wal_source));
        if before != after {
            last_error = "源 SQLite 在复制期间发生变化".to_string();
            continue;
        }

        // Never open the original database directly: SQLite may create or
        // rewrite -wal/-shm files even for a read-only connection. Work only
        // on the private copy so Token Monitor's data directory stays untouched.
        let work_result = (|| -> Result<(), String> {
            let _ = fs::remove_file(destination);
            let source_conn = Connection::open(&copied_main)
                .map_err(|e| format!("无法打开 SQLite 私有副本：{e}"))?;
            source_conn
                .busy_timeout(Duration::from_secs(5))
                .map_err(|e| format!("无法设置 SQLite busy timeout：{e}"))?;
            let mut destination_conn = Connection::open(destination)
                .map_err(|e| format!("无法创建 SQLite 暂存文件：{e}"))?;
            {
                let backup = Backup::new(&source_conn, &mut destination_conn)
                    .map_err(|e| format!("无法启动 SQLite online backup：{e}"))?;
                backup
                    .run_to_completion(64, Duration::from_millis(10), None)
                    .map_err(|e| format!("SQLite online backup 失败：{e}"))?;
            }
            drop(destination_conn);
            drop(source_conn);
            Ok(())
        })();
        if let Err(error) = work_result {
            let _ = fs::remove_file(destination);
            last_error = error;
            continue;
        }
        let staged_meta =
            fs::metadata(destination).map_err(|e| format!("无法读取 SQLite 快照元数据：{e}"))?;
        let sha256 =
            sha256_file(destination).map_err(|e| format!("无法计算 SQLite 快照哈希：{e}"))?;
        return Ok(CopiedFile {
            size: staged_meta.len(),
            mtime,
            sha256,
            changed: false,
        });
    }
    Err(format!(
        "SQLite 文件在复制期间持续变化或无法读取：{last_error}"
    ))
}

fn archive_path_to_fs(root: &Path, archive_path: &str) -> AppResult<PathBuf> {
    if !crate::verify::is_safe_archive_path(archive_path) {
        return Err(AppError::new(
            "unsafe_archive_path",
            format!("归档路径不安全：{archive_path}"),
        ));
    }
    let mut path = root.to_path_buf();
    for part in archive_path.split('/') {
        path.push(part);
    }
    Ok(path)
}

fn restore_markdown(manifest: &Manifest) -> String {
    let mut text = String::new();
    text.push_str("# 恢复说明\n\n");
    text.push_str(&format!(
        "快照 `{}` 创建于 {}（本地时区偏移 {} 分钟）。\n\n",
        manifest.snapshot_id, manifest.created_at, manifest.timezone_offset_minutes
    ));
    text.push_str("> 此 ZIP 未加密，可能包含对话正文、代码、路径与工具输出。请妥善保管。\n\n");
    text.push_str("## 恢复前\n\n");
    text.push_str("1. 先退出 Token Monitor、Pi、DeepSeekRuntime（dsh）以及可能占用这些文件的程序。\n");
    text.push_str("2. 本工具不会自动写回原位置。请先自行保留当前数据的副本；不要删除唯一可用的数据。\n");
    text.push_str("3. 先把本快照完整解压到一个空目录，再按下面的位置手动放回。\n\n");
    text.push_str("## 文件放回哪里\n\n");

    if manifest
        .sources
        .iter()
        .any(|source| source.kind == "token_monitor" && source.file_count > 0)
    {
        text.push_str("### Token Monitor 用量归档\n\n");
        text.push_str("- 来源：`token-monitor/`。\n");
        text.push_str("- 目标：`%APPDATA%\\Token Monitor\\`。\n");
        text.push_str("- 先退出 Token Monitor；把该目录下需要的白名单文件放回目标目录。不要恢复或复制任何凭据、设置、缓存文件。\n\n");
    }
    if manifest
        .sources
        .iter()
        .any(|source| source.kind == "pi" && source.file_count > 0)
    {
        text.push_str("### Pi 原始会话\n\n");
        text.push_str("- 来源：`sources/pi/sessions/`，保留其中的相对目录与文件名。\n");
        text.push_str("- 目标：实际 Pi sessions 根。设置了 `PI_CODING_AGENT_DIR` 时为 `<该目录>\\sessions`；否则为 `%USERPROFILE%\\.pi\\agent\\sessions`。\n");
        text.push_str("- 先退出 Pi。若原路径不同，按实际 Pi 配置放置。\n\n");
    }
    if manifest
        .sources
        .iter()
        .any(|source| source.kind == "pi_default" && source.file_count > 0)
    {
        text.push_str("### Pi 默认目录（附加）\n\n");
        text.push_str("- 来源：`sources/pi-default/sessions/`。\n");
        text.push_str("- 目标：`%USERPROFILE%\\.pi\\agent\\sessions`。\n");
        text.push_str("- 先退出 Pi，并保留相对目录与文件名。\n\n");
    }
    if manifest
        .sources
        .iter()
        .any(|source| source.kind == "dsh" && source.file_count > 0)
    {
        text.push_str("### DeepSeekRuntime（dsh）原始会话\n\n");
        text.push_str("- 来源：`sources/dsh/sessions/`，保留其中的相对目录与文件名；同一会话的多个版本/编码都应保留。\n");
        text.push_str("- 目标：`$DSH_HOME\\sessions`；若未设置 `DSH_HOME`，则为 `%USERPROFILE%\\.dsh\\sessions`。\n");
        text.push_str("- 先退出 DeepSeekRuntime。\n\n");
    }
    text.push_str("## 校验与重扫\n\n");
    text.push_str("- `manifest.json` 记录来源、文件清单与哈希；`checksums.sha256` 覆盖除自身外的全部文件。可在本工具的“恢复”页重新校验或解压。\n");
    text.push_str("- 放回文件后，可重新打开相关工具；需要时让 Token Monitor 重扫原始记录以重建统计。\n");
    text.push_str("- 如果只想查看或取回部分内容，直接从解压目录读取即可，无需覆盖任何现有文件。\n");
    if !manifest.warnings.is_empty() {
        text.push_str("\n## 本快照的警告\n\n");
        for warning in &manifest.warnings {
            text.push_str(&format!("- {}\n", warning.replace('\n', " ")));
        }
    }
    text
}

fn write_snapshot_zip(
    part_path: &Path,
    archived: &[ArchivedFile],
    manifest_bytes: &[u8],
    restore_bytes: &[u8],
    checksums_bytes: &[u8],
) -> AppResult<()> {
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(part_path)
        .map_err(|e| AppError::io("无法创建临时归档 .part", e))?;
    let mut zip = ZipWriter::new(BufWriter::new(file));
    let mut buffer = vec![0_u8; IO_BUFFER];

    for item in archived {
        let stored = item.archive_path.ends_with(".zstd") || item.archive_path.ends_with(".sqlite");
        let options = SimpleFileOptions::default()
            .compression_method(if stored {
                CompressionMethod::Stored
            } else {
                CompressionMethod::Deflated
            })
            .unix_permissions(0o644)
            .large_file(item.size >= u32::MAX as u64);
        zip.start_file(item.archive_path.as_str(), options)
            .map_err(|e| AppError::new("zip_error", format!("无法写入 ZIP 条目 {}：{e}", item.archive_path)))?;
        let mut input = BufReader::new(
            File::open(&item.staged_path)
                .map_err(|e| AppError::io(format!("无法打开暂存文件 {}", item.staged_path.display()), e))?,
        );
        loop {
            let count = input
                .read(&mut buffer)
                .map_err(|e| AppError::io("读取暂存文件失败", e))?;
            if count == 0 {
                break;
            }
            zip.write_all(&buffer[..count])
                .map_err(|e| AppError::new("zip_error", format!("写入 ZIP 失败：{e}")))?;
        }
    }

    let deflated = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o644);
    zip.start_file("manifest.json", deflated)
        .map_err(|e| AppError::new("zip_error", format!("无法写入 manifest.json：{e}")))?;
    zip.write_all(manifest_bytes)
        .map_err(|e| AppError::new("zip_error", format!("写入 manifest.json 失败：{e}")))?;
    zip.start_file("RESTORE.md", deflated)
        .map_err(|e| AppError::new("zip_error", format!("无法写入 RESTORE.md：{e}")))?;
    zip.write_all(restore_bytes)
        .map_err(|e| AppError::new("zip_error", format!("写入 RESTORE.md 失败：{e}")))?;
    zip.start_file("checksums.sha256", deflated)
        .map_err(|e| AppError::new("zip_error", format!("无法写入 checksums.sha256：{e}")))?;
    zip.write_all(checksums_bytes)
        .map_err(|e| AppError::new("zip_error", format!("写入 checksums.sha256 失败：{e}")))?;
    let mut buffered = zip
        .finish()
        .map_err(|e| AppError::new("zip_error", format!("完成 ZIP 写入失败：{e}")))?;
    buffered
        .flush()
        .map_err(|e| AppError::io("刷新 ZIP 缓冲失败", e))?;
    let file = buffered
        .into_inner()
        .map_err(|e| AppError::io("取回 ZIP 文件句柄失败", e.into_error()))?;
    file.sync_all()
        .map_err(|e| AppError::io("同步 ZIP 到磁盘失败", e))?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn build_snapshot(
    scans: &[SourceScan],
    env: &EnvSnapshot,
    settings: &crate::models::Settings,
    trigger: Trigger,
    device: &str,
    file_name: &str,
    work_root: &Path,
    now: DateTime<Local>,
    progress: &mut dyn FnMut(&str, &str, Option<u64>, Option<u64>),
) -> AppResult<BuiltSnapshot> {
    fs::create_dir_all(work_root).map_err(|e| AppError::io("无法创建工作目录", e))?;
    let staging = tempfile::Builder::new()
        .prefix(".ai-usage-backup-stage-")
        .tempdir_in(work_root)
        .map_err(|e| AppError::io("无法创建暂存目录", e))?;
    let payload_root = staging.path().join("payload");
    fs::create_dir_all(&payload_root).map_err(|e| AppError::io("无法创建暂存负载目录", e))?;

    let mut archived: Vec<ArchivedFile> = Vec::new();
    let mut skipped: Vec<ManifestSkipped> = scans
        .iter()
        .flat_map(|scan| scan.skipped.iter().cloned())
        .collect();
    let mut warnings: Vec<String> = scans
        .iter()
        .flat_map(|scan| scan.warnings.iter().cloned())
        .collect();
    let mut quality_complete = !scans.is_empty() && scans.iter().all(|scan| scan.available && scan.complete);
    let total_files: u64 = scans.iter().map(|scan| scan.files.len() as u64).sum();
    let mut processed: u64 = 0;

    for scan in scans {
        for source_file in &scan.files {
            processed += 1;
            progress(
                "staging",
                &format!("正在暂存 {}", source_file.relative_path),
                Some(processed),
                Some(total_files),
            );
            let staged_path = archive_path_to_fs(&payload_root, &source_file.archive_path)?;
            if let Some(parent) = staged_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| AppError::io(format!("无法创建暂存子目录 {}", parent.display()), e))?;
            }
            let outcome = if source_file.is_sqlite {
                snapshot_sqlite_file(&source_file.source_path, &staged_path)
            } else {
                copy_regular_file(&source_file.source_path, &staged_path)
            };
            match outcome {
                Ok(copied) => {
                    if copied.changed {
                        quality_complete = false;
                        warnings.push(format!(
                            "{} 在读取期间发生变化，已按实际读取到的 {} 字节归档。",
                            source_file.relative_path, copied.size
                        ));
                    }
                    archived.push(ArchivedFile {
                        source_kind: scan.kind,
                        archive_path: source_file.archive_path.clone(),
                        staged_path,
                        size: copied.size,
                        mtime: copied.mtime,
                        sha256: copied.sha256,
                    });
                }
                Err(reason) => {
                    let _ = fs::remove_file(&staged_path);
                    quality_complete = false;
                    let message = format!("{} 暂存失败：{reason}", source_file.relative_path);
                    warnings.push(message);
                    skipped.push(ManifestSkipped {
                        source: scan.kind.as_str().to_string(),
                        path: source_file.relative_path.clone(),
                        reason,
                    });
                }
            }
        }
    }

    if archived.is_empty() {
        return Err(AppError::new(
            "no_files",
            "没有可归档的所选来源文件，未生成快照。请检查来源路径或目录权限。",
        ));
    }
    archived.sort_by(|a, b| a.archive_path.cmp(&b.archive_path));

    let snapshot_id = uuid::Uuid::new_v4().to_string();
    let created_at = now
        .with_timezone(&Utc)
        .to_rfc3339_opts(SecondsFormat::Millis, true);
    let selected_sources: Vec<String> = scans
        .iter()
        .map(|scan| scan.kind.as_str().to_string())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let mut manifest_sources = Vec::new();
    for scan in scans {
        let files: Vec<&ArchivedFile> = archived
            .iter()
            .filter(|file| file.source_kind == scan.kind)
            .collect();
        manifest_sources.push(ManifestSource {
            kind: scan.kind.as_str().to_string(),
            root: scan.portable_root.clone(),
            file_count: files.len(),
            total_bytes: files.iter().map(|file| file.size).sum(),
        });
    }
    let manifest_files: Vec<ManifestFile> = archived
        .iter()
        .map(|file| ManifestFile {
            path: file.archive_path.clone(),
            size: file.size,
            mtime: utc_rfc3339(file.mtime),
            sha256: file.sha256.clone(),
        })
        .collect();
    let manifest = Manifest {
        format: APP_FORMAT.to_string(),
        format_version: FORMAT_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        snapshot_id: snapshot_id.clone(),
        created_at: created_at.clone(),
        timezone_offset_minutes: now.offset().local_minus_utc() / 60,
        trigger,
        device: device.to_string(),
        hostname: if settings.hide_hostname {
            None
        } else {
            Some(env.computer_name.clone())
        },
        encrypted: false,
        selected_sources,
        sources: manifest_sources,
        files: manifest_files,
        skipped,
        warnings: warnings.clone(),
    };
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|e| AppError::new("serialization_error", format!("无法序列化 manifest：{e}")))?;
    let restore_bytes = restore_markdown(&manifest).into_bytes();
    let manifest_sha = hex::encode(Sha256::digest(&manifest_bytes));
    let restore_sha = hex::encode(Sha256::digest(&restore_bytes));
    let mut checksum_entries: Vec<(String, String)> = archived
        .iter()
        .map(|file| (file.archive_path.clone(), file.sha256.clone()))
        .collect();
    checksum_entries.push(("manifest.json".to_string(), manifest_sha));
    checksum_entries.push(("RESTORE.md".to_string(), restore_sha));
    checksum_entries.sort_by(|a, b| a.0.cmp(&b.0));
    let checksums = checksum_entries
        .iter()
        .map(|(path, hash)| format!("{hash}  {path}\n"))
        .collect::<String>();

    let part_name = format!(".{file_name}.{}.part", uuid::Uuid::new_v4().simple());
    let part_path = work_root.join(part_name);
    progress("packaging", "正在写入完整 ZIP 快照", None, None);
    if let Err(error) = write_snapshot_zip(
        &part_path,
        &archived,
        &manifest_bytes,
        &restore_bytes,
        checksums.as_bytes(),
    ) {
        let _ = fs::remove_file(&part_path);
        return Err(error);
    }
    progress("verifying", "正在校验临时归档", None, None);
    let size_bytes = match fs::metadata(&part_path) {
        Ok(meta) => meta.len(),
        Err(error) => {
            let _ = fs::remove_file(&part_path);
            return Err(AppError::io("无法读取临时归档大小", error));
        }
    };
    let archive_sha = match sha256_file(&part_path) {
        Ok(hash) => hash,
        Err(error) => {
            let _ = fs::remove_file(&part_path);
            return Err(AppError::io("无法计算临时归档 SHA-256", error));
        }
    };
    let report = verify_snapshot(&part_path);
    if !report.valid {
        let _ = fs::remove_file(&part_path);
        return Err(AppError::new(
            "archive_verification_failed",
            format!(
                "临时归档未通过校验，已丢弃：{}",
                report.issues.iter().take(3).cloned().collect::<Vec<_>>().join("；")
            ),
        ));
    }
    let raw_included = archived.iter().any(|file| file.source_kind.is_raw());
    Ok(BuiltSnapshot {
        file_name: file_name.to_string(),
        part_path,
        size_bytes,
        sha256: archive_sha,
        snapshot_id,
        created_at,
        manifest,
        raw_included,
        quality_complete,
        published_path: None,
    })
}

pub fn has_raw_sources(selection: &SourceSelection) -> bool {
    selection.any_raw()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{RetentionPolicy, ScheduleSettings, WebDavSettings};
    use crate::sources::scan_selected;
    use crate::verify::{extract_snapshot, verify_snapshot};
    use crate::models::ExtractRequest;
    use chrono::TimeZone;
    use rusqlite::OpenFlags;
    use std::io::Read;
    use zip::ZipArchive;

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

    fn settings_for() -> crate::models::Settings {
        crate::models::Settings {
            version: 1,
            theme: "archive".to_string(),
            sources: SourceSelection { token_monitor: true, pi: true, dsh: true, pi_default: false },
            backup_dir: String::new(),
            retention: RetentionPolicy::default(),
            schedule: ScheduleSettings::default(),
            webdav: WebDavSettings::default(),
            hide_hostname: true,
        }
    }

    fn now_for_test() -> DateTime<Local> {
        Local.with_ymd_and_hms(2026, 12, 22, 11, 30, 0).unwrap()
    }

    fn prepare_env(root: &Path) -> EnvSnapshot {
        let env = env_for(root);
        let pi = env.user_profile.join(".pi/agent/sessions/project-a/chat.jsonl");
        write(&pi, b"{\"message\":\"dummy\"}\n");
        let dsh = env.user_profile.join(".dsh/sessions/project-b/session.v3.jsonl.zstd");
        write(&dsh, b"zstd-dummy-bytes");
        let tm = env.app_data.join("Token Monitor");
        write(&tm.join("daily-history-calendars.json"), b"{\"dummy\":[]}");
        let conn = Connection::open(tm.join("session-usage-archive.sqlite")).unwrap();
        conn.execute_batch("CREATE TABLE usage(id INTEGER PRIMARY KEY, tokens INTEGER); INSERT INTO usage(tokens) VALUES (42);").unwrap();
        drop(conn);
        write(&env.user_profile.join(".pi/agent/.credentials.yaml"), b"DO-NOT-ARCHIVE");
        write(&env.user_profile.join(".dsh/auth.json"), b"DO-NOT-ARCHIVE");
        write(&tm.join("credentials.json"), b"DO-NOT-ARCHIVE");
        env
    }

    #[test]
    fn generates_sortable_names_with_collision_suffix() {
        let now = now_for_test();
        assert_eq!(file_name_for("test-pc", now, None), "ai-usage-backup-test-pc-20261222-113000.zip");
        let mut existing = HashSet::new();
        existing.insert("ai-usage-backup-test-pc-20261222-113000.zip".to_string());
        assert_eq!(
            generate_file_name("test-pc", now, &existing).unwrap(),
            "ai-usage-backup-test-pc-20261222-113000-02.zip"
        );
    }

    #[test]
    fn builds_verified_snapshot_and_excludes_decoys() {
        let temp = tempfile::tempdir().unwrap();
        let env = prepare_env(temp.path());
        let settings = settings_for();
        let scans = scan_selected(&env, &settings.sources);
        let work = temp.path().join("work");
        let name = "ai-usage-backup-test-pc-20261222-113000.zip";
        let mut progress_calls = 0;
        let built = build_snapshot(
            &scans,
            &env,
            &settings,
            Trigger::Manual,
            "test-pc",
            name,
            &work,
            now_for_test(),
            &mut |_, _, _, _| progress_calls += 1,
        )
        .unwrap();
        assert!(progress_calls > 0);
        assert_eq!(built.file_name, name);
        assert!(built.part_path.exists());
        assert!(built.raw_included);
        assert!(built.quality_complete);
        assert_eq!(built.manifest.sources.len(), 3);
        let report = verify_snapshot(&built.part_path);
        assert!(report.valid, "{:?}", report.issues);
        assert_eq!(report.snapshot_id.as_deref(), Some(built.snapshot_id.as_str()));
        assert!(built.manifest.hostname.is_none());
        let mut archive = ZipArchive::new(File::open(&built.part_path).unwrap()).unwrap();
        let mut names = Vec::new();
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).unwrap();
            names.push(entry.name().to_string());
            if entry.name() == "token-monitor/session-usage-archive.sqlite" {
                let mut bytes = Vec::new();
                entry.read_to_end(&mut bytes).unwrap();
                let db_path = temp.path().join("inspect.sqlite");
                fs::write(&db_path, &bytes).unwrap();
                let conn = Connection::open(&db_path).unwrap();
                let tokens: i64 = conn.query_row("SELECT tokens FROM usage", [], |row| row.get(0)).unwrap();
                assert_eq!(tokens, 42);
            }
        }
        assert!(names.contains(&"manifest.json".to_string()));
        assert!(names.contains(&"checksums.sha256".to_string()));
        assert!(names.contains(&"RESTORE.md".to_string()));
        assert!(!names.iter().any(|name| name.contains("credentials") || name.ends_with("auth.json")));
        let extracted = temp.path().join("extracted");
        extract_snapshot(&ExtractRequest {
            zip_path: built.part_path.to_string_lossy().to_string(),
            destination: extracted.to_string_lossy().to_string(),
        })
        .unwrap();
        let restore = fs::read_to_string(extracted.join("RESTORE.md")).unwrap();
        assert!(restore.contains("未加密"));
        assert!(restore.contains("Token Monitor"));
        assert!(restore.contains("DeepSeekRuntime"));
    }

    #[test]
    fn sqlite_snapshot_includes_committed_wal_rows() {
        let temp = tempfile::tempdir().unwrap();
        let src = temp.path().join("live.sqlite");
        let dst = temp.path().join("snapshot.sqlite");
        let conn = Connection::open(&src).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(v TEXT); INSERT INTO t VALUES ('wal-only');").unwrap();
        // Keep the WAL connection alive while the backup reads the database.
        let copied = snapshot_sqlite_file(&src, &dst).unwrap();
        assert!(copied.size > 0);
        assert!(src.with_file_name("live.sqlite-wal").exists());
        let snap = Connection::open_with_flags(&dst, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let value: String = snap.query_row("SELECT v FROM t", [], |row| row.get(0)).unwrap();
        assert_eq!(value, "wal-only");
        drop(conn);
    }

    #[test]
    fn sqlite_snapshot_does_not_create_or_touch_source_sidecars() {
        let temp = tempfile::tempdir().unwrap();
        let src_dir = temp.path().join("source");
        fs::create_dir_all(&src_dir).unwrap();
        let src = src_dir.join("archive.sqlite");
        {
            let conn = Connection::open(&src).unwrap();
            conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(v TEXT); INSERT INTO t VALUES ('stable');")
                .unwrap();
        }
        // Remove any WAL/SHM left by the writer, then capture the exact directory state.
        let _ = fs::remove_file(src_dir.join("archive.sqlite-wal"));
        let _ = fs::remove_file(src_dir.join("archive.sqlite-shm"));
        let snapshot_dir_state = |dir: &Path| -> Vec<(String, u64)> {
            let mut items: Vec<_> = fs::read_dir(dir)
                .unwrap()
                .map(|entry| {
                    let entry = entry.unwrap();
                    let meta = entry.metadata().unwrap();
                    (entry.file_name().to_string_lossy().to_string(), meta.len())
                })
                .collect();
            items.sort();
            items
        };
        let before = snapshot_dir_state(&src_dir);
        let dst = temp.path().join("staged.sqlite");
        snapshot_sqlite_file(&src, &dst).unwrap();
        let after = snapshot_dir_state(&src_dir);
        assert_eq!(before, after, "source directory must not gain or change files");
        assert!(!src_dir.join("archive.sqlite-wal").exists());
        assert!(!src_dir.join("archive.sqlite-shm").exists());
        let check = Connection::open_with_flags(&dst, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let value: String = check.query_row("SELECT v FROM t", [], |row| row.get(0)).unwrap();
        assert_eq!(value, "stable");
    }

    #[test]
    fn partial_source_failure_still_builds_with_warning() {
        let temp = tempfile::tempdir().unwrap();
        let env = env_for(temp.path());
        let pi = env.user_profile.join(".pi/agent/sessions/project/ok.jsonl");
        write(&pi, b"{\"dummy\":true}\n");
        let tm = env.app_data.join("Token Monitor");
        write(&tm.join("daily-history-calendars.json"), b"[]");
        write(&tm.join("session-usage-archive.sqlite"), b"this is not sqlite");
        let settings = crate::models::Settings {
            sources: SourceSelection { token_monitor: true, pi: true, dsh: false, pi_default: false },
            ..settings_for()
        };
        let scans = scan_selected(&env, &settings.sources);
        let work = temp.path().join("work");
        let built = build_snapshot(
            &scans,
            &env,
            &settings,
            Trigger::Scheduled,
            "test-pc",
            "ai-usage-backup-test-pc-20261222-113000.zip",
            &work,
            now_for_test(),
            &mut |_, _, _, _| {},
        )
        .unwrap();
        assert!(!built.quality_complete);
        assert!(built.manifest.skipped.iter().any(|item| item.path.contains("session-usage-archive.sqlite")));
        assert!(verify_snapshot(&built.part_path).valid);
    }

    #[test]
    fn no_files_returns_error_and_leaves_no_zip() {
        let temp = tempfile::tempdir().unwrap();
        let env = env_for(temp.path());
        let settings = settings_for();
        let scans = scan_selected(&env, &settings.sources);
        let work = temp.path().join("work");
        let error = build_snapshot(
            &scans,
            &env,
            &settings,
            Trigger::Manual,
            "test-pc",
            "ai-usage-backup-test-pc-20261222-113000.zip",
            &work,
            now_for_test(),
            &mut |_, _, _, _| {},
        )
        .unwrap_err();
        assert_eq!(error.code, "no_files");
        let leftovers: Vec<_> = fs::read_dir(&work).unwrap().filter_map(Result::ok).collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn hides_hostname_when_requested_and_device_is_recorded() {
        let temp = tempfile::tempdir().unwrap();
        let env = prepare_env(temp.path());
        let mut settings = settings_for();
        settings.hide_hostname = false;
        let scans = scan_selected(&env, &settings.sources);
        let built = build_snapshot(
            &scans,
            &env,
            &settings,
            Trigger::Manual,
            "test-pc",
            "ai-usage-backup-test-pc-20261222-113000.zip",
            &temp.path().join("work"),
            now_for_test(),
            &mut |_, _, _, _| {},
        )
        .unwrap();
        assert_eq!(built.manifest.hostname.as_deref(), Some("TEST-PC"));
        assert_eq!(built.manifest.device, "test-pc");
    }
}
