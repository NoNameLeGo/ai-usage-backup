pub mod backup;
pub mod cli;
pub mod commands;
pub mod credentials;
pub mod error;
pub mod models;
pub mod paths;
pub mod retention;
pub mod schedule;
pub mod snapshot;
pub mod sources;
pub mod store;
pub mod targets;
pub mod verify;
pub mod webdav;

use crate::commands::AppState;
use crate::paths::AppPaths;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let paths = AppPaths::discover().unwrap_or_else(|_| {
        AppPaths::under(std::env::temp_dir().join("ai-usage-backup"))
            .expect("无法初始化应用数据目录")
    });
    tauri::Builder::default()
        .manage(AppState { paths })
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap,
            commands::detect_sources,
            commands::save_settings,
            commands::set_theme,
            commands::run_backup,
            commands::pick_folder,
            commands::pick_zip_file,
            commands::verify_snapshot,
            commands::extract_snapshot,
            commands::read_logs,
            commands::save_webdav_password,
            commands::clear_webdav_password,
            commands::test_webdav_connection,
            commands::dry_run
        ])
        .run(tauri::generate_context!())
        .expect("error while running AI Usage Backup");
}
