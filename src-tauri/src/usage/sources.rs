//! 两端用同一组工具目录和开关规则。应用只扫描本机选中的来源。
use crate::settings::Prefs;
use std::{collections::BTreeMap, path::PathBuf};

pub(crate) fn default_roots() -> BTreeMap<String, PathBuf> {
    #[cfg(windows)]
    let dsh = crate::tasks::sources::dsh_home();
    #[cfg(target_os = "macos")]
    let dsh = std::env::var_os("DSH_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute());
    let home = dirs::home_dir().unwrap_or_default();
    let root = |var: &str, default: &str| {
        std::env::var_os(var)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(default))
    };
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".local/share"));
    BTreeMap::from([
        ("codex".into(), root("CODEX_HOME", ".codex")),
        ("claude".into(), root("CLAUDE_CONFIG_DIR", ".claude")),
        ("zcode".into(), home.join(".zcode")),
        ("antigravity".into(), home.join(".gemini")),
        ("opencode".into(), data.join("opencode")),
        ("workbuddy".into(), workbuddy_root(&home)),
        ("dsh".into(), dsh.unwrap_or_else(|| home.join(".dsh"))),
    ])
}

fn workbuddy_root(home: &std::path::Path) -> PathBuf {
    let ai = home.join(".workbuddy-ai");
    if ai.join("projects").is_dir() {
        ai
    } else {
        home.join(".workbuddy")
    }
}

impl Prefs {
    pub(crate) fn collects(&self, client: &str) -> bool {
        !self.disabled_clients.iter().any(|name| name == client)
    }

    pub(crate) fn usage_roots(&self) -> BTreeMap<String, PathBuf> {
        self.usage_subset(self.roots.clone())
    }

    pub(crate) fn usage_subset(
        &self,
        mut roots: BTreeMap<String, PathBuf>,
    ) -> BTreeMap<String, PathBuf> {
        // 共用目录要先展开再过滤。显式选择的子集和单独配置的 Gemini 目录不能串用。
        if !self.roots.contains_key("gemini") {
            if let Some(root) = roots.get("antigravity").cloned() {
                roots.insert("gemini".into(), root);
            }
        }
        roots.retain(|name, path| path.is_absolute() && self.collects(name));
        roots
    }
}
