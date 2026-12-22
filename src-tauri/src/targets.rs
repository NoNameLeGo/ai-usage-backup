use crate::error::AppResult;
use crate::models::{
    RetentionPolicy, TargetKind, TargetOutcome, TargetStatus, WebDavSettings,
};
use crate::paths::display_path;
use crate::retention;
use crate::snapshot::BuiltSnapshot;
use crate::store::normalize_remote_dir;
use crate::webdav::{remote_retention, WebDavClient};
use std::fs;
use std::path::PathBuf;

pub trait BackupTarget: Send + Sync {
    fn id(&self) -> String;
    fn label(&self) -> String;
    fn kind(&self) -> TargetKind;
    fn has_snapshot(&self, file_name: &str, expected_size: u64) -> bool;
    fn publish(&self, built: &mut BuiltSnapshot, policy: &RetentionPolicy) -> TargetOutcome;
}

pub struct LocalTarget {
    pub dir: PathBuf,
    pub device: String,
}

impl LocalTarget {
    pub fn new(dir: PathBuf, device: String) -> Self {
        Self { dir, device }
    }
}

impl BackupTarget for LocalTarget {
    fn id(&self) -> String {
        format!("local:{}", display_path(&self.dir))
    }

    fn label(&self) -> String {
        "本地目录".to_string()
    }

    fn kind(&self) -> TargetKind {
        TargetKind::Local
    }

    fn has_snapshot(&self, file_name: &str, expected_size: u64) -> bool {
        let path = self.dir.join(file_name);
        fs::symlink_metadata(path)
            .map(|meta| meta.file_type().is_file() && !meta.file_type().is_symlink() && meta.len() == expected_size)
            .unwrap_or(false)
    }

    fn publish(&self, built: &mut BuiltSnapshot, policy: &RetentionPolicy) -> TargetOutcome {
        let final_path = self.dir.join(&built.file_name);
        let location = display_path(&final_path);
        if final_path.exists() {
            return TargetOutcome {
                id: self.id(),
                kind: TargetKind::Local,
                label: self.label(),
                status: TargetStatus::Failed,
                location: None,
                bytes: Some(built.size_bytes),
                error: Some("目标文件已存在，拒绝覆盖".to_string()),
                warnings: Vec::new(),
                deleted: Vec::new(),
            };
        }
        if let Err(error) = fs::rename(&built.part_path, &final_path) {
            return TargetOutcome {
                id: self.id(),
                kind: TargetKind::Local,
                label: self.label(),
                status: TargetStatus::Failed,
                location: None,
                bytes: Some(built.size_bytes),
                error: Some(format!("无法把临时归档改名为正式归档：{error}")),
                warnings: Vec::new(),
                deleted: Vec::new(),
            };
        }
        built.published_path = Some(final_path);
        match retention::apply_retention(&self.dir, &self.device, policy, Some(&built.file_name)) {
            Ok(outcome) => TargetOutcome {
                id: self.id(),
                kind: TargetKind::Local,
                label: self.label(),
                status: if outcome.delete_failures {
                    TargetStatus::PartialSuccess
                } else {
                    TargetStatus::Success
                },
                location: Some(location),
                bytes: Some(built.size_bytes),
                error: None,
                warnings: outcome.warnings,
                deleted: outcome.deleted,
            },
            Err(error) => TargetOutcome {
                id: self.id(),
                kind: TargetKind::Local,
                label: self.label(),
                status: TargetStatus::PartialSuccess,
                location: Some(location),
                bytes: Some(built.size_bytes),
                error: Some(format!("快照已保存并校验，但清理旧归档失败：{}", error.message)),
                warnings: Vec::new(),
                deleted: Vec::new(),
            },
        }
    }
}

pub struct WebDavTarget {
    pub settings: WebDavSettings,
    password: Option<String>,
    pub device: String,
}

impl WebDavTarget {
    pub fn new(settings: WebDavSettings, password: Option<String>, device: String) -> Self {
        Self {
            settings,
            password,
            device,
        }
    }

    fn client(&self) -> AppResult<WebDavClient> {
        let password = self.password.as_deref().ok_or_else(|| {
            crate::error::AppError::new(
                "webdav_password_missing",
                "尚未保存 WebDAV 应用专用密码",
            )
        })?;
        WebDavClient::new(&self.settings, password, false)
    }
}

impl BackupTarget for WebDavTarget {
    fn id(&self) -> String {
        let remote = normalize_remote_dir(&self.settings.remote_dir)
            .unwrap_or_else(|_| self.settings.remote_dir.clone());
        format!(
            "webdav:{}#{}",
            self.settings.url.trim().trim_end_matches('/'),
            remote
        )
    }

    fn label(&self) -> String {
        let host = url::Url::parse(self.settings.url.trim())
            .ok()
            .and_then(|url| url.host_str().map(str::to_string))
            .unwrap_or_else(|| "WebDAV".to_string());
        format!("WebDAV · {host}")
    }

    fn kind(&self) -> TargetKind {
        TargetKind::Webdav
    }

    fn has_snapshot(&self, file_name: &str, expected_size: u64) -> bool {
        self.client()
            .map(|client| client.has_snapshot(file_name, expected_size))
            .unwrap_or(false)
    }

    fn publish(&self, built: &mut BuiltSnapshot, policy: &RetentionPolicy) -> TargetOutcome {
        let base = TargetOutcome {
            id: self.id(),
            kind: TargetKind::Webdav,
            label: self.label(),
            status: TargetStatus::Failed,
            location: None,
            bytes: Some(built.size_bytes),
            error: None,
            warnings: Vec::new(),
            deleted: Vec::new(),
        };
        if built.raw_included && !self.settings.allow_raw_upload {
            return TargetOutcome {
                error: Some(
                    "快照包含原始会话记录，默认禁止上传 WebDAV。请关闭原始来源，或在设置中显式允许并二次确认。"
                        .to_string(),
                ),
                ..base
            };
        }
        let client = match self.client() {
            Ok(client) => client,
            Err(error) => {
                return TargetOutcome {
                    error: Some(error.message),
                    ..base
                };
            }
        };
        let source_path = built
            .published_path
            .clone()
            .unwrap_or_else(|| built.part_path.clone());
        if let Err(error) = client.upload_file(
            &source_path,
            &built.file_name,
            &built.sha256,
            built.size_bytes,
        ) {
            return TargetOutcome {
                error: Some(error.message),
                ..base
            };
        }
        let location = client
            .file_url(&built.file_name)
            .map(|url| url.to_string())
            .ok();
        match remote_retention(&client, &self.device, policy, Some(&built.file_name)) {
            Ok(outcome) => TargetOutcome {
                status: if outcome.delete_failures {
                    TargetStatus::PartialSuccess
                } else {
                    TargetStatus::Success
                },
                location,
                warnings: outcome.warnings,
                deleted: outcome.deleted,
                ..base
            },
            Err(error) => TargetOutcome {
                status: TargetStatus::PartialSuccess,
                location,
                error: Some(format!(
                    "上传并回读校验成功，但远程保留清理失败：{}",
                    error.message
                )),
                ..base
            },
        }
    }
}
