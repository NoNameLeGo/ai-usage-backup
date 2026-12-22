#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = ai_usage_backup_lib::cli::maybe_handle() {
        std::process::exit(code);
    }
    ai_usage_backup_lib::run();
}
