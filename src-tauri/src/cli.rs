use crate::backup::{dry_run, run_backup};
use crate::models::{ExtractRequest, HistoryStatus, Trigger};
use crate::paths::{AppPaths, EnvSnapshot};
use crate::store::load_settings;
use crate::verify::{extract_snapshot, verify_snapshot};
use std::env;
use std::path::PathBuf;

const USAGE: &str = "AI Usage Backup

用法：
  ai-usage-backup                         启动桌面 GUI
  ai-usage-backup --run-scheduled         定时备份（内容未变则跳过）
  ai-usage-backup --run-now               立即生成新快照
  ai-usage-backup --dry-run               只扫描并打印计划，不写归档
  ai-usage-backup --verify <zip>          校验归档
  ai-usage-backup --extract <zip> --dest <empty-dir>
  ai-usage-backup --version
";

pub fn maybe_handle() -> Option<i32> {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        return None;
    }
    let first = args[0].as_str();
    if first.starts_with("-psn_") {
        return None;
    }
    let code = match first {
        "--version" | "-V" => {
            println!("ai-usage-backup {}", env!("CARGO_PKG_VERSION"));
            0
        }
        "--help" | "-h" => {
            println!("{USAGE}");
            0
        }
        "--run-scheduled" => cli_backup(Trigger::Scheduled, false),
        "--run-now" => cli_backup(Trigger::Cli, true),
        "--dry-run" => cli_dry_run(),
        "--verify" => cli_verify(args.get(1).map(String::as_str)),
        "--extract" => cli_extract(&args[1..]),
        other => {
            eprintln!("未知参数：{other}\n\n{USAGE}");
            1
        }
    };
    Some(code)
}

fn cli_backup(trigger: Trigger, force: bool) -> i32 {
    let paths = match AppPaths::discover() {
        Ok(paths) => paths,
        Err(error) => {
            eprintln!("{}", error.message);
            return 1;
        }
    };
    let settings = match load_settings(&paths) {
        Ok(settings) => settings,
        Err(error) => {
            eprintln!("{}", error.message);
            return 1;
        }
    };
    let env = EnvSnapshot::from_process();
    let mut progress = |event: crate::models::BackupProgress| {
        eprintln!("[{}] {}", event.stage, event.message);
    };
    match run_backup(&paths, &env, &settings, trigger, force, None, &mut progress) {
        Ok(entry) => {
            println!(
                "status={} file={} warnings={} error={}",
                entry.status.as_str(),
                entry.file_name.as_deref().unwrap_or(""),
                entry.warnings.len(),
                entry.error.as_deref().unwrap_or("")
            );
            match entry.status {
                HistoryStatus::Success | HistoryStatus::Skipped => 0,
                HistoryStatus::PartialSuccess => 3,
                HistoryStatus::Failed => 1,
            }
        }
        Err(error) => {
            eprintln!("{}", error.message);
            if error.code == "already_running" {
                2
            } else {
                1
            }
        }
    }
}

fn cli_dry_run() -> i32 {
    let paths = match AppPaths::discover() {
        Ok(paths) => paths,
        Err(error) => {
            eprintln!("{}", error.message);
            return 1;
        }
    };
    let settings = match load_settings(&paths) {
        Ok(settings) => settings,
        Err(error) => {
            eprintln!("{}", error.message);
            return 1;
        }
    };
    match dry_run(&paths, &EnvSnapshot::from_process(), &settings) {
        Ok(report) => {
            println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
            0
        }
        Err(error) => {
            eprintln!("{}", error.message);
            1
        }
    }
}

fn cli_verify(path: Option<&str>) -> i32 {
    let Some(path) = path else {
        eprintln!("--verify 需要一个 ZIP 路径");
        return 1;
    };
    let report = verify_snapshot(&PathBuf::from(path));
    println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
    if report.valid {
        0
    } else {
        1
    }
}

fn cli_extract(args: &[String]) -> i32 {
    let mut zip: Option<String> = None;
    let mut destination: Option<String> = None;
    let mut index = 0;
    while index < args.len() {
        match args[index].as_str() {
            "--dest" => {
                destination = args.get(index + 1).cloned();
                index += 2;
            }
            value if zip.is_none() && !value.starts_with("--") => {
                zip = Some(value.to_string());
                index += 1;
            }
            other => {
                eprintln!("未知参数：{other}");
                return 1;
            }
        }
    }
    let (Some(zip_path), Some(destination)) = (zip, destination) else {
        eprintln!("用法：--extract <zip> --dest <empty-directory>");
        return 1;
    };
    match extract_snapshot(&ExtractRequest {
        zip_path,
        destination,
    }) {
        Ok(report) => {
            println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
            0
        }
        Err(error) => {
            eprintln!("{}", error.message);
            1
        }
    }
}
