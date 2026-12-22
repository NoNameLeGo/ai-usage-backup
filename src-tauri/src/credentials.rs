use crate::error::{AppError, AppResult};
use std::sync::Mutex;

pub const KEYRING_SERVICE: &str = "ai-usage-backup";
pub const KEYRING_ACCOUNT: &str = "webdav-password";

pub trait SecretStore: Send + Sync {
    fn set_password(&self, password: &str) -> AppResult<()>;
    fn get_password(&self) -> AppResult<Option<String>>;
    fn delete_password(&self) -> AppResult<bool>;
}

pub struct SystemSecretStore;

impl SecretStore for SystemSecretStore {
    fn set_password(&self, password: &str) -> AppResult<()> {
        if password.is_empty() {
            return Err(AppError::new("invalid_password", "WebDAV 应用专用密码不能为空"));
        }
        #[cfg(windows)]
        {
            let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
                .map_err(|e| AppError::new("credential_error", format!("无法打开 Windows 凭据管理器：{e}")))?;
            entry
                .set_password(password)
                .map_err(|e| AppError::new("credential_error", format!("无法保存凭据：{e}")))
        }
        #[cfg(not(windows))]
        {
            let _ = password;
            Err(AppError::new(
                "unsupported_platform",
                "当前平台尚未接入系统凭据存储；首版仅在 Windows 上验证。",
            ))
        }
    }

    fn get_password(&self) -> AppResult<Option<String>> {
        #[cfg(windows)]
        {
            let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
                .map_err(|e| AppError::new("credential_error", format!("无法打开 Windows 凭据管理器：{e}")))?;
            match entry.get_password() {
                Ok(password) => Ok(Some(password)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(error) => Err(AppError::new(
                    "credential_error",
                    format!("无法读取凭据：{error}"),
                )),
            }
        }
        #[cfg(not(windows))]
        {
            Ok(None)
        }
    }

    fn delete_password(&self) -> AppResult<bool> {
        #[cfg(windows)]
        {
            let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
                .map_err(|e| AppError::new("credential_error", format!("无法打开 Windows 凭据管理器：{e}")))?;
            match entry.delete_credential() {
                Ok(()) => Ok(true),
                Err(keyring::Error::NoEntry) => Ok(false),
                Err(error) => Err(AppError::new(
                    "credential_error",
                    format!("无法删除凭据：{error}"),
                )),
            }
        }
        #[cfg(not(windows))]
        {
            Ok(false)
        }
    }
}

#[derive(Default)]
pub struct MemorySecretStore {
    value: Mutex<Option<String>>,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }
}

impl SecretStore for MemorySecretStore {
    fn set_password(&self, password: &str) -> AppResult<()> {
        if password.is_empty() {
            return Err(AppError::new("invalid_password", "WebDAV 应用专用密码不能为空"));
        }
        *self.value.lock().unwrap() = Some(password.to_string());
        Ok(())
    }

    fn get_password(&self) -> AppResult<Option<String>> {
        Ok(self.value.lock().unwrap().clone())
    }

    fn delete_password(&self) -> AppResult<bool> {
        Ok(self.value.lock().unwrap().take().is_some())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_store_roundtrip_and_empty_rejected() {
        let store = MemorySecretStore::new();
        assert_eq!(store.get_password().unwrap(), None);
        assert!(store.set_password("").is_err());
        store.set_password("dummy-app-password").unwrap();
        assert_eq!(store.get_password().unwrap().as_deref(), Some("dummy-app-password"));
        assert!(store.delete_password().unwrap());
        assert!(!store.delete_password().unwrap());
        assert_eq!(store.get_password().unwrap(), None);
    }
}
