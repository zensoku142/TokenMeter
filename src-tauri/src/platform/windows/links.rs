//! 桌面外部链接仅接受现有的固定入口。
fn open_link(url: &'static str, failure: &'static str) -> Result<(), String> {
    std::process::Command::new("explorer.exe")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|_| failure.into())
}

fn holiday_url(language: &str) -> &'static str {
    match language {
        "zh-cn" => "https://www.gov.cn/yaowen/liebiao/202511/content_7047099.htm",
        "zh-tw" => "https://big5.www.gov.cn/gate/big5/www.gov.cn/yaowen/liebiao/202511/content_7047099.htm",
        _ => "https://english.www.gov.cn/policies/featured/202511/04/content_WS6909c915c6d00ca5f9a074f7.html",
    }
}

#[test]
fn holiday_notice_follows_the_document_language() {
    for lang in ["zh-cn", "zh-tw", "en", "ja", "ko", "system", ""] {
        let url = tauri::Url::parse(holiday_url(lang)).unwrap();
        let host = match lang {
            "zh-cn" => "www.gov.cn",
            "zh-tw" => "big5.www.gov.cn",
            _ => "english.www.gov.cn",
        };
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some(host));
    }
}

#[tauri::command]
pub(super) fn holiday_notice(language: String) -> Result<(), String> {
    open_link(holiday_url(&language), "无法打开通知")
}
#[tauri::command]
pub(super) fn provider_home(provider: String) -> Result<(), String> {
    let url = match provider.as_str() {
        "claude" => "https://claude.ai/settings/usage",
        "antigravity" => "https://antigravity.google/docs/cli/commands/usage/",
        "openai" => "https://platform.openai.com/home",
        "workbuddy" => "https://www.workbuddy.cn/profile/plans-usage",
        "trae" => "https://www.trae.cn/dashboard#usage",
        "qoder" => "https://qoder.cn/account/integrations",
        _ => return Err("未知平台".into()),
    };
    open_link(url, "无法打开平台页面")
}
#[tauri::command]
pub(super) fn project_home() -> Result<(), String> {
    open_link(
        "https://github.com/zensoku142/TokenMeter",
        "无法打开项目主页",
    )
}
