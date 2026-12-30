#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
#[cfg(all(target_os = "macos", not(target_arch = "aarch64")))]
compile_error!("TokenMeter for Mac requires Apple Silicon (arm64)");

mod device_sync;
mod http;
mod log_file;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
#[path = "platform/macos/settings.rs"]
mod settings;
#[cfg(target_os = "macos")]
#[path = "platform/macos/vault.rs"]
mod vault;
#[cfg(target_os = "macos")]
mod tasks {
    pub(crate) mod activity;
}

#[cfg(windows)]
mod background;
#[cfg(windows)]
mod cc_switch;
#[cfg(windows)]
mod dashboard;
#[cfg(target_os = "macos")]
#[path = "dashboard/options.rs"]
mod dashboard;
#[cfg(windows)]
mod google_local;
mod history;
#[cfg(windows)]
mod login;
#[cfg(windows)]
mod monitor;
#[cfg(windows)]
mod notices;
#[cfg(windows)]
mod pet;
#[cfg(windows)]
mod providers;
#[cfg(windows)]
mod proxy;
#[cfg(windows)]
mod ring_motion;
#[cfg(windows)]
mod service_status;
#[cfg(windows)]
mod settings;
#[cfg(windows)]
mod storage;
#[cfg(windows)]
mod surface;
#[cfg(windows)]
mod tasks;
#[cfg(windows)]
mod updates;
mod usage;
#[cfg(windows)]
mod vault;

#[cfg(windows)]
#[path = "platform/windows/mod.rs"]
mod desktop;
#[cfg(windows)]
pub(crate) use desktop::{ensure_floating, show_panel};

#[cfg(windows)]
fn main() {
    desktop::run()
}

#[cfg(target_os = "macos")]
fn main() {
    macos::run()
}
