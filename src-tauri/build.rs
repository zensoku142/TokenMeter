fn main() {
    // 图标在 crate 目录外，单独替换时也要重新编译 Windows 资源。
    println!("cargo:rerun-if-changed=../assets/TokenMeter.ico");
    tauri_build::build()
}
