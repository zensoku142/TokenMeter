//! 只处理 VPet 生成的精灵图。布局、角色原图和用户自己的图片都不在清理范围内。
use super::{validate_path, ROLES};
use std::{
    cmp::Reverse,
    collections::BTreeMap,
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

fn sprite(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".png") else {
        return false;
    };
    let mut parts = stem.strip_prefix("apng_").unwrap_or(stem).split('_');
    (0..3).all(|_| {
        parts
            .next()
            .is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
    }) && parts.next().is_none()
}

fn same_image(a: &Path, b: &Path, size: u64) -> io::Result<bool> {
    let (mut left, meta) = crate::log_file::open(a)?;
    let (mut right, other) = crate::log_file::open(b)?;
    if meta.len() != size || other.len() != size || size < 8 {
        return Ok(false);
    }
    let mut buffers = [[0u8; 32 * 1024]; 2];
    let mut remaining = size;
    while remaining > 0 {
        let n = remaining.min(buffers[0].len() as u64) as usize;
        left.read_exact(&mut buffers[0][..n])?;
        right.read_exact(&mut buffers[1][..n])?;
        if buffers[0][..n] != buffers[1][..n]
            || remaining == size && !buffers[0].starts_with(b"\x89PNG\r\n\x1a\n")
        {
            return Ok(false);
        }
        remaining -= n as u64;
    }
    Ok(true)
}

pub(super) fn deduplicate(dir: &Path, stopping: &AtomicBool) {
    let root = dir.join("vpet");
    let main = root.join("cache");
    let instances = root.join("instances");
    let mut folders = vec![main.clone()];
    if validate_path(&instances).is_ok() {
        for entry in fs::read_dir(instances).into_iter().flatten().flatten() {
            let name = entry.file_name();
            let Some((role, slot)) = name.to_str().and_then(|s| s.split_once('-')) else {
                continue;
            };
            if ROLES.contains(&role) && slot.parse::<usize>().is_ok_and(|n| n > 0) {
                folders.push(entry.path().join("cache"));
            }
        }
    }
    // 通常清完后每种大小只有一张，后续启动只需读目录，不必再读整套动画。
    let mut groups = BTreeMap::new();
    for folder in folders {
        if validate_path(&folder).is_err() {
            continue;
        }
        for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
            if !entry.file_name().to_str().is_some_and(sprite) {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_file() && !crate::log_file::linked(&meta) {
                groups.entry(meta.len()).or_insert_with(Vec::new).push((
                    folder != main,
                    Reverse(meta.modified().ok()),
                    entry.path(),
                ));
            }
        }
    }
    for (size, mut files) in groups {
        if files.len() < 2 {
            continue;
        }
        // 优先留主实例的最新文件。即使同名或大小相同，也只删除每个字节都一致的副本。
        files.sort_unstable();
        let mut kept: Vec<PathBuf> = Vec::new();
        for (_, _, path) in files {
            if stopping.load(Ordering::Relaxed) {
                return;
            }
            if validate_path(&path).is_err() {
                continue;
            }
            if kept
                .iter()
                .any(|p| same_image(p, &path, size).unwrap_or(false))
            {
                let _ = fs::remove_file(path);
            } else {
                kept.push(path);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleanup_keeps_each_distinct_sprite_and_never_touches_settings_or_resources() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let mut a = b"\x89PNG\r\n\x1a\n".to_vec();
        a.resize(100_000, 17);
        let mut b = a.clone();
        b[80_000] = 31;
        let put = |name: &str, bytes: &[u8]| {
            let path = dir.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, bytes).unwrap();
            path
        };
        let main = put("vpet/cache/apng_250_10_18.png", &a);
        let duplicates = [
            put("vpet/instances/whale-10/cache/apng_250_99_18.png", &a),
            put("vpet/instances/bailong-1/cache/250_10_18.png", &a),
        ];
        let different = put("vpet/instances/whale-1/cache/apng_250_10_18.png", &b);
        let untouched = [
            put("vpet/instances/whale-1/layout.json", &a),
            put("vpet/instances/whale-1/display-source.json", &a),
            put("extensions/vpet/resources/pet/whale/apng_250_10_18.png", &a),
            put("vpet/instances/custom-1/cache/250_10_18.png", &a),
            put("vpet/cache/background.png", &a),
            put("vpet/cache/250_10_18.png.tmp", &a),
            put("vpet/cache/subdir/250_10_18.png", &a),
        ];
        let not_png = [
            put("vpet/cache/250_1_2.png", b"ordinary text"),
            put("vpet/cache/250_2_2.png", b"ordinary text"),
        ];
        deduplicate(dir, &AtomicBool::new(true));
        assert!(duplicates.iter().all(|path| path.exists()));
        for _ in 0..2 {
            deduplicate(dir, &AtomicBool::new(false));
            assert_eq!(fs::read(&main).unwrap(), a);
            assert_eq!(fs::read(&different).unwrap(), b);
            assert!(duplicates.iter().all(|path| !path.exists()));
            assert!(untouched.iter().all(|path| fs::read(path).unwrap() == a));
            assert!(not_png.iter().all(|path| path.exists()));
        }
    }
}
