use crate::error::{AppError, AppResult};
use crate::models::{ScheduleFrequency, ScheduleMeta, ScheduleSettings, ScheduleStatus};
use crate::paths::AppPaths;
use crate::store::{
    load_schedule_meta, remove_schedule_meta, save_schedule_meta, validate_schedule_settings,
};
use chrono::{Duration, Local, NaiveDateTime, Timelike};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Command;

pub const TASK_NAME: &str = "AI Usage Backup";

pub fn compute_initial_start(frequency: &ScheduleFrequency, now: NaiveDateTime) -> NaiveDateTime {
    match frequency {
        ScheduleFrequency::EveryDays { every, hour, minute } => {
            let today = now.date().and_hms_opt(*hour as u32, *minute as u32, 0).unwrap();
            if today > now {
                today
            } else {
                today + Duration::days(*every as i64)
            }
        }
        ScheduleFrequency::EveryHours { every } => (now + Duration::hours(*every as i64))
            .with_second(0)
            .unwrap()
            .with_nanosecond(0)
            .unwrap(),
    }
}

pub fn compute_next_run(
    frequency: &ScheduleFrequency,
    anchor: NaiveDateTime,
    now: NaiveDateTime,
) -> NaiveDateTime {
    let mut next = anchor;
    for _ in 0..200_000 {
        if next > now {
            return next;
        }
        next = match frequency {
            ScheduleFrequency::EveryDays { every, .. } => next + Duration::days(*every as i64),
            ScheduleFrequency::EveryHours { every } => next + Duration::hours(*every as i64),
        };
    }
    next
}

pub fn schedule_hash(frequency: &ScheduleFrequency, exe_path: &Path) -> String {
    let freq = serde_json::to_vec(frequency).unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(freq);
    hasher.update(b"\n");
    hasher.update(exe_path.to_string_lossy().as_bytes());
    hex::encode(hasher.finalize())
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub fn build_task_xml(
    schedule: &ScheduleSettings,
    exe_path: &Path,
    working_dir: &Path,
    user_id: &str,
    anchor: NaiveDateTime,
) -> AppResult<String> {
    validate_schedule_settings(schedule)?;
    let start = anchor.format("%Y-%m-%dT%H:%M:%S").to_string();
    let trigger = match &schedule.frequency {
        ScheduleFrequency::EveryDays { every, .. } => format!(
            "<CalendarTrigger>\n      <StartBoundary>{start}</StartBoundary>\n      <Enabled>true</Enabled>\n      <ScheduleByDay>\n        <DaysInterval>{every}</DaysInterval>\n      </ScheduleByDay>\n    </CalendarTrigger>"
        ),
        ScheduleFrequency::EveryHours { every } => format!(
            "<TimeTrigger>\n      <StartBoundary>{start}</StartBoundary>\n      <Enabled>true</Enabled>\n      <Repetition>\n        <Interval>PT{every}H</Interval>\n        <StopAtDurationEnd>false</StopAtDurationEnd>\n      </Repetition>\n    </TimeTrigger>"
        ),
    };
    let exe = xml_escape(&exe_path.to_string_lossy());
    let workdir = xml_escape(&working_dir.to_string_lossy());
    let user = xml_escape(user_id);
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>AI Usage Backup 定时快照（无窗口单次执行）</Description>
  </RegistrationInfo>
  <Triggers>
    {trigger}
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>{user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT6H</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>{exe}</Command>
      <Arguments>--run-scheduled</Arguments>
      <WorkingDirectory>{workdir}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"#
    ))
}

fn hidden_command(program: &str) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn short_output(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes).replace(['\r', '\n'], " ");
    let trimmed = text.trim();
    if trimmed.chars().count() > 400 {
        format!("{}…", trimmed.chars().take(400).collect::<String>())
    } else {
        trimmed.to_string()
    }
}

pub trait SchedulerOps {
    fn register_task(&self, xml: &str) -> AppResult<()>;
    fn delete_task(&self) -> AppResult<()>;
    fn task_exists(&self) -> bool;
    fn current_exe(&self) -> PathBuf;
    fn user_id(&self) -> String;
    fn now_local(&self) -> NaiveDateTime;
}

pub struct SystemScheduler;

impl SchedulerOps for SystemScheduler {
    fn register_task(&self, xml: &str) -> AppResult<()> {
        #[cfg(not(windows))]
        {
            let _ = xml;
            return Err(AppError::new(
                "unsupported_platform",
                "首版仅支持在 Windows 注册任务计划程序。",
            ));
        }
        #[cfg(windows)]
        {
            let path = std::env::temp_dir().join(format!(
                "ai-usage-backup-task-{}.xml",
                uuid::Uuid::new_v4().simple()
            ));
            let mut bytes = Vec::with_capacity(2 + xml.len() * 2);
            bytes.extend_from_slice(&[0xFF, 0xFE]);
            for unit in xml.encode_utf16() {
                bytes.extend_from_slice(&unit.to_le_bytes());
            }
            std::fs::write(&path, &bytes)
                .map_err(|e| AppError::io("无法写入计划任务 XML 临时文件", e))?;
            let output = hidden_command("schtasks.exe")
                .args(["/Create", "/TN", TASK_NAME, "/XML"])
                .arg(&path)
                .arg("/F")
                .output();
            let _ = std::fs::remove_file(&path);
            match output {
                Ok(output) if output.status.success() => Ok(()),
                Ok(output) => Err(AppError::new(
                    "schedule_failed",
                    format!(
                        "注册计划任务失败（退出码 {:?}）：{} {}",
                        output.status.code(),
                        short_output(&output.stdout),
                        short_output(&output.stderr)
                    ),
                )),
                Err(error) => Err(AppError::new(
                    "schedule_failed",
                    format!("无法启动 schtasks.exe：{error}"),
                )),
            }
        }
    }

    fn delete_task(&self) -> AppResult<()> {
        #[cfg(not(windows))]
        {
            return Err(AppError::new(
                "unsupported_platform",
                "首版仅支持在 Windows 管理任务计划程序。",
            ));
        }
        #[cfg(windows)]
        {
            if !self.task_exists() {
                return Ok(());
            }
            match hidden_command("schtasks.exe")
                .args(["/Delete", "/TN", TASK_NAME, "/F"])
                .output()
            {
                Ok(output) if output.status.success() => Ok(()),
                Ok(output) => Err(AppError::new(
                    "schedule_failed",
                    format!(
                        "删除计划任务失败（退出码 {:?}）：{} {}",
                        output.status.code(),
                        short_output(&output.stdout),
                        short_output(&output.stderr)
                    ),
                )),
                Err(error) => Err(AppError::new(
                    "schedule_failed",
                    format!("无法启动 schtasks.exe：{error}"),
                )),
            }
        }
    }

    fn task_exists(&self) -> bool {
        #[cfg(not(windows))]
        {
            false
        }
        #[cfg(windows)]
        {
            hidden_command("schtasks.exe")
                .args(["/Query", "/TN", TASK_NAME])
                .output()
                .map(|output| output.status.success())
                .unwrap_or(false)
        }
    }

    fn current_exe(&self) -> PathBuf {
        std::env::current_exe().unwrap_or_else(|_| PathBuf::from("ai-usage-backup.exe"))
    }

    fn user_id(&self) -> String {
        let domain = std::env::var("USERDOMAIN").unwrap_or_default();
        let user = std::env::var("USERNAME")
            .or_else(|_| std::env::var("USER"))
            .unwrap_or_else(|_| "user".to_string());
        if domain.trim().is_empty() {
            user
        } else {
            format!("{domain}\\{user}")
        }
    }

    fn now_local(&self) -> NaiveDateTime {
        Local::now().naive_local()
    }
}

fn apply_schedule_inner(
    paths: &AppPaths,
    schedule: &ScheduleSettings,
    ops: &dyn SchedulerOps,
) -> ScheduleStatus {
    let exe = ops.current_exe();
    if !schedule.enabled {
        let existed = ops.task_exists();
        if existed {
            if let Err(error) = ops.delete_task() {
                return ScheduleStatus {
                    enabled: false,
                    registered: true,
                    task_name: TASK_NAME.to_string(),
                    executable_path: Some(exe.to_string_lossy().to_string()),
                    next_run_at: None,
                    detail: Some(format!("无法注销旧任务：{}", error.message)),
                };
            }
        }
        let _ = remove_schedule_meta(paths);
        return ScheduleStatus {
            enabled: false,
            registered: false,
            task_name: TASK_NAME.to_string(),
            executable_path: None,
            next_run_at: None,
            detail: None,
        };
    }
    if let Err(error) = validate_schedule_settings(schedule) {
        return ScheduleStatus {
            enabled: true,
            registered: false,
            task_name: TASK_NAME.to_string(),
            executable_path: Some(exe.to_string_lossy().to_string()),
            next_run_at: None,
            detail: Some(error.message),
        };
    }
    let now = ops.now_local();
    let anchor = compute_initial_start(&schedule.frequency, now);
    let next = compute_next_run(&schedule.frequency, anchor, now);
    let working_dir = exe.parent().unwrap_or_else(|| Path::new(".")).to_path_buf();
    let xml = match build_task_xml(schedule, &exe, &working_dir, &ops.user_id(), anchor) {
        Ok(xml) => xml,
        Err(error) => {
            return ScheduleStatus {
                enabled: true,
                registered: false,
                task_name: TASK_NAME.to_string(),
                executable_path: Some(exe.to_string_lossy().to_string()),
                next_run_at: None,
                detail: Some(error.message),
            };
        }
    };
    if let Err(error) = ops.register_task(&xml) {
        return ScheduleStatus {
            enabled: true,
            registered: ops.task_exists(),
            task_name: TASK_NAME.to_string(),
            executable_path: Some(exe.to_string_lossy().to_string()),
            next_run_at: None,
            detail: Some(error.message),
        };
    }
    let meta = ScheduleMeta {
        exe_path: exe.to_string_lossy().to_string(),
        schedule_hash: schedule_hash(&schedule.frequency, &exe),
        anchor_local: anchor.format("%Y-%m-%dT%H:%M:%S").to_string(),
        next_run_at: next.format("%Y-%m-%dT%H:%M:%S").to_string(),
        task_name: TASK_NAME.to_string(),
    };
    let detail = save_schedule_meta(paths, &meta)
        .err()
        .map(|error| format!("任务已注册，但无法保存计划元数据：{}", error.message));
    ScheduleStatus {
        enabled: true,
        registered: true,
        task_name: TASK_NAME.to_string(),
        executable_path: Some(meta.exe_path),
        next_run_at: Some(meta.next_run_at),
        detail,
    }
}

pub fn apply_schedule(paths: &AppPaths, schedule: &ScheduleSettings) -> ScheduleStatus {
    apply_schedule_inner(paths, schedule, &SystemScheduler)
}

pub fn schedule_status(paths: &AppPaths, schedule: &ScheduleSettings) -> ScheduleStatus {
    schedule_status_inner(paths, schedule, &SystemScheduler)
}

fn schedule_status_inner(
    paths: &AppPaths,
    schedule: &ScheduleSettings,
    ops: &dyn SchedulerOps,
) -> ScheduleStatus {
    let registered = ops.task_exists();
    let meta = load_schedule_meta(paths);
    let exe = ops.current_exe();
    if !schedule.enabled {
        return ScheduleStatus {
            enabled: false,
            registered,
            task_name: TASK_NAME.to_string(),
            executable_path: if registered {
                meta.as_ref().map(|m| m.exe_path.clone())
            } else {
                None
            },
            next_run_at: None,
            detail: if registered {
                Some("设置中已关闭定时，但系统里仍有旧任务；保存设置可注销。".to_string())
            } else {
                None
            },
        };
    }
    let mut detail = None;
    let next_run_at = if registered {
        meta.as_ref().and_then(|m| {
            if m.exe_path == exe.to_string_lossy() {
                Some(m.next_run_at.clone())
            } else {
                detail = Some("计划任务仍指向旧的可执行文件路径；保存设置或重启应用可更新。".to_string());
                Some(m.next_run_at.clone())
            }
        })
    } else {
        detail = Some("定时已启用，但系统计划任务尚未注册；保存设置可重试。".to_string());
        None
    };
    ScheduleStatus {
        enabled: true,
        registered,
        task_name: TASK_NAME.to_string(),
        executable_path: meta.as_ref().map(|m| m.exe_path.clone()),
        next_run_at,
        detail,
    }
}

pub fn reconcile_schedule(paths: &AppPaths, schedule: &ScheduleSettings) -> (ScheduleStatus, Option<String>) {
    reconcile_schedule_inner(paths, schedule, &SystemScheduler)
}

fn reconcile_schedule_inner(
    paths: &AppPaths,
    schedule: &ScheduleSettings,
    ops: &dyn SchedulerOps,
) -> (ScheduleStatus, Option<String>) {
    let meta = load_schedule_meta(paths);
    let exe = ops.current_exe();
    let needs_update = if schedule.enabled {
        let exists = ops.task_exists();
        let expected_hash = schedule_hash(&schedule.frequency, &exe);
        !exists
            || meta.as_ref().map(|m| {
                m.exe_path != exe.to_string_lossy() || m.schedule_hash != expected_hash
            }).unwrap_or(true)
    } else {
        ops.task_exists() || meta.is_some()
    };
    if needs_update {
        let status = apply_schedule_inner(paths, schedule, ops);
        let warning = status.detail.clone();
        (status, warning)
    } else {
        (schedule_status_inner(paths, schedule, ops), None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;
    use std::sync::Mutex;

    fn dt(day: u32, hour: u32, minute: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 12, day)
            .unwrap()
            .and_hms_opt(hour, minute, 0)
            .unwrap()
    }

    #[test]
    fn start_and_next_run_for_daily_and_hourly() {
        let daily = ScheduleFrequency::EveryDays { every: 1, hour: 9, minute: 0 };
        assert_eq!(compute_initial_start(&daily, dt(22, 8, 0)), dt(22, 9, 0));
        assert_eq!(compute_initial_start(&daily, dt(22, 10, 0)), dt(23, 9, 0));
        let anchor = dt(22, 9, 0);
        assert_eq!(compute_next_run(&daily, anchor, dt(22, 8, 30)), dt(22, 9, 0));
        assert_eq!(compute_next_run(&daily, anchor, dt(22, 9, 0)), dt(23, 9, 0));
        let every_three = ScheduleFrequency::EveryDays { every: 3, hour: 9, minute: 30 };
        assert_eq!(compute_initial_start(&every_three, dt(22, 10, 0)), dt(25, 9, 30));

        let hourly = ScheduleFrequency::EveryHours { every: 4 };
        assert_eq!(compute_initial_start(&hourly, dt(22, 10, 20)), dt(22, 14, 20));
        assert_eq!(compute_next_run(&hourly, dt(22, 14, 0), dt(22, 14, 0)), dt(22, 18, 0));
    }

    #[test]
    fn xml_has_safety_settings_and_escaped_exec_path() {
        let schedule = ScheduleSettings { enabled: true, frequency: ScheduleFrequency::EveryDays { every: 2, hour: 9, minute: 5 } };
        let xml = build_task_xml(
            &schedule,
            Path::new(r"C:\Tools\A&B\ai-usage-backup.exe"),
            Path::new(r"C:\Tools\A&B"),
            r"PC\user",
            dt(23, 9, 5),
        )
        .unwrap();
        assert!(xml.contains("<StartWhenAvailable>true</StartWhenAvailable>"));
        assert!(xml.contains("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>"));
        assert!(xml.contains("<Arguments>--run-scheduled</Arguments>"));
        assert!(xml.contains("<DaysInterval>2</DaysInterval>"));
        assert!(xml.contains("A&amp;B"));
        assert!(xml.contains("<StartBoundary>2026-12-23T09:05:00</StartBoundary>"));
        let hourly = ScheduleSettings { enabled: true, frequency: ScheduleFrequency::EveryHours { every: 3 } };
        let xml2 = build_task_xml(&hourly, Path::new("C:\\x.exe"), Path::new("C:\\"), "PC\\u", dt(22, 10, 0)).unwrap();
        assert!(xml2.contains("<Interval>PT3H</Interval>"));
    }

    struct FakeScheduler {
        state: Mutex<FakeState>,
    }
    struct FakeState {
        exists: bool,
        registered_xml: Option<String>,
        deleted: bool,
        fail_register: bool,
    }
    impl FakeScheduler {
        fn new() -> Self {
            Self { state: Mutex::new(FakeState { exists: false, registered_xml: None, deleted: false, fail_register: false }) }
        }
    }
    impl SchedulerOps for FakeScheduler {
        fn register_task(&self, xml: &str) -> AppResult<()> {
            let mut state = self.state.lock().unwrap();
            if state.fail_register {
                return Err(AppError::new("schedule_failed", "mock failure"));
            }
            state.exists = true;
            state.registered_xml = Some(xml.to_string());
            state.deleted = false;
            Ok(())
        }
        fn delete_task(&self) -> AppResult<()> {
            let mut state = self.state.lock().unwrap();
            state.exists = false;
            state.deleted = true;
            Ok(())
        }
        fn task_exists(&self) -> bool {
            self.state.lock().unwrap().exists
        }
        fn current_exe(&self) -> PathBuf {
            PathBuf::from(r"C:\Apps\ai-usage-backup.exe")
        }
        fn user_id(&self) -> String {
            r"PC\tester".to_string()
        }
        fn now_local(&self) -> NaiveDateTime {
            dt(22, 8, 0)
        }
    }

    #[test]
    fn apply_enabled_then_disabled_manages_meta_and_task() {
        let temp = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(temp.path().join("data")).unwrap();
        let ops = FakeScheduler::new();
        let schedule = ScheduleSettings { enabled: true, frequency: ScheduleFrequency::EveryDays { every: 1, hour: 9, minute: 0 } };
        let status = apply_schedule_inner(&paths, &schedule, &ops);
        assert!(status.registered);
        assert!(status.next_run_at.is_some());
        assert!(load_schedule_meta(&paths).is_some());
        assert!(ops.state.lock().unwrap().registered_xml.as_ref().unwrap().contains("--run-scheduled"));
        let disabled = ScheduleSettings { enabled: false, ..schedule.clone() };
        let status = apply_schedule_inner(&paths, &disabled, &ops);
        assert!(!status.registered);
        assert!(load_schedule_meta(&paths).is_none());
        assert!(ops.state.lock().unwrap().deleted);
    }

    #[test]
    fn reconcile_re_registers_when_exe_or_schedule_changed() {
        let temp = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(temp.path().join("data")).unwrap();
        let ops = FakeScheduler::new();
        let schedule = ScheduleSettings { enabled: true, frequency: ScheduleFrequency::EveryHours { every: 4 } };
        let (status, warning) = reconcile_schedule_inner(&paths, &schedule, &ops);
        assert!(warning.is_none());
        assert!(status.registered);
        // Mutate metadata to simulate an old executable path.
        let mut meta = load_schedule_meta(&paths).unwrap();
        meta.exe_path = r"D:\Old\ai-usage-backup.exe".to_string();
        save_schedule_meta(&paths, &meta).unwrap();
        let (status2, _) = reconcile_schedule_inner(&paths, &schedule, &ops);
        assert!(status2.registered);
        assert_eq!(load_schedule_meta(&paths).unwrap().exe_path, r"C:\Apps\ai-usage-backup.exe");
    }

    #[test]
    fn register_failure_is_reported_not_hidden() {
        let temp = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(temp.path().join("data")).unwrap();
        let ops = FakeScheduler::new();
        ops.state.lock().unwrap().fail_register = true;
        let schedule = ScheduleSettings { enabled: true, ..Default::default() };
        let status = apply_schedule_inner(&paths, &schedule, &ops);
        assert!(!status.registered);
        assert!(status.detail.as_deref().unwrap_or("").contains("mock failure"));
    }
}
