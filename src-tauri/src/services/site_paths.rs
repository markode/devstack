//! Dedicated DevStack sites root + disk-deletion guardrails.
//!
//! DevStack owns only `~/devstack_sites` (macOS/Linux) /
//! `%USERPROFILE%\devstack_sites` (Windows). Legacy `~/Sites` (MAMP PRO),
//! MAMP htdocs, and WAMP `www` are never defaulted, auto-parked, or deleted.

use std::path::{Path, PathBuf};

use crate::config::default_sites_root;
use crate::error::{DevStackError, Result};
use crate::paths_util::{expand_home, normalize_existing, simplify};

/// Directory name under the user home for managed site folders.
pub const MANAGED_SITES_DIR_NAME: &str = "devstack_sites";

/// Legacy default from DevStack ≤0.3.8 — also MAMP PRO's sites folder on macOS.
pub const LEGACY_SITES_DIR_NAME: &str = "Sites";

/// Absolute path to the dedicated managed sites root (`…/devstack_sites`).
pub fn managed_sites_root() -> PathBuf {
    default_sites_root()
}

/// Absolute path to the legacy `~/Sites` / `%USERPROFILE%\Sites` folder.
pub fn legacy_sites_root() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(LEGACY_SITES_DIR_NAME)
}

/// True when `path` is the managed root or a file/folder strictly inside it.
/// Symlink targets that escape the root return false.
pub fn is_under_managed_sites_root(path: &Path) -> bool {
    let root = managed_sites_root();
    path_is_within(path, &root)
}

/// Known foreign stacks that must never be wiped by DevStack.
pub fn is_forbidden_external_path(path: &Path) -> bool {
    let expanded = expand_home(path);
    let candidates = forbidden_roots();
    for root in candidates {
        if path_is_within(&expanded, &root) {
            return true;
        }
    }
    // Component-name heuristics for WAMP/MAMP installs outside home.
    let lower = path_key(&expanded);
    if lower.contains("/applications/mamp")
        || lower.contains("/applications/mamp pro.app")
        || lower.contains("/mamp/htdocs")
        || lower.contains("/wamp64/www")
        || lower.contains("/wamp/www")
        || lower.contains("\\wamp64\\www")
        || lower.contains("\\wamp\\www")
    {
        return true;
    }
    false
}

/// Refuse disk deletion unless the folder lives inside the managed root and is
/// not a forbidden external/system path. Never allows deleting the managed root
/// itself — only site subfolders.
pub fn assert_site_folder_deletable(path: &Path) -> Result<()> {
    let expanded = expand_home(path);
    let root = managed_sites_root();

    if is_forbidden_external_path(&expanded) {
        return Err(DevStackError::Message(format!(
            "refusing to delete folder outside DevStack sites root (external/MAMP/WAMP/Sites path): {}",
            expanded.display()
        )));
    }

    if !path_is_within(&expanded, &root) {
        return Err(DevStackError::Message(format!(
            "refusing to delete folder outside DevStack sites root ({}): {}",
            root.display(),
            expanded.display()
        )));
    }

    // Never wipe the whole managed root.
    if paths_equal(&expanded, &root) {
        return Err(DevStackError::Message(format!(
            "refusing to delete the DevStack sites root itself: {}",
            root.display()
        )));
    }

    // Symlink escape: if a link exists, its resolved target must stay inside.
    if let Ok(meta) = std::fs::symlink_metadata(&expanded) {
        if meta.file_type().is_symlink() {
            match std::fs::canonicalize(&expanded) {
                Ok(target) => {
                    let target = simplify(&target);
                    if !path_is_within(&target, &root) || is_forbidden_external_path(&target) {
                        return Err(DevStackError::Message(format!(
                            "refusing to delete symlink whose target escapes DevStack sites root: {} → {}",
                            expanded.display(),
                            target.display()
                        )));
                    }
                }
                Err(_) => {
                    return Err(DevStackError::Message(format!(
                        "refusing to delete broken/unresolvable symlink: {}",
                        expanded.display()
                    )));
                }
            }
        }
    }

    Ok(())
}

/// Whether the UI may offer "delete folder from disk" for this site path.
pub fn can_delete_site_folder(path: &Path) -> bool {
    assert_site_folder_deletable(path).is_ok()
}

/// Drop legacy `~/Sites` (and other forbidden roots) from parked dirs without
/// touching anything on disk. Returns `true` when the settings list changed.
pub fn migrate_parked_dirs(parked_dirs: &mut Vec<PathBuf>) -> bool {
    let before: Vec<String> = parked_dirs.iter().map(|d| path_key(&expand_home(d))).collect();
    parked_dirs.retain(|dir| {
        let expanded = expand_home(dir);
        // Strip exact legacy Sites root and anything under forbidden trees.
        if paths_equal(&expanded, &legacy_sites_root()) {
            return false;
        }
        if is_forbidden_external_path(&expanded) {
            return false;
        }
        // Also strip if the parked entry *is* literally named "Sites" under home
        // even when expand failed oddly.
        let key = path_key(&expanded);
        let legacy_key = path_key(&legacy_sites_root());
        if key == legacy_key {
            return false;
        }
        true
    });
    // Deduplicate while preserving order.
    let mut seen = std::collections::HashSet::new();
    parked_dirs.retain(|d| seen.insert(path_key(&expand_home(d))));
    let after: Vec<String> = parked_dirs.iter().map(|d| path_key(&expand_home(d))).collect();
    before != after
}

fn forbidden_roots() -> Vec<PathBuf> {
    let mut out = vec![legacy_sites_root()];
    // MAMP / MAMP PRO document roots.
    out.push(PathBuf::from("/Applications/MAMP/htdocs"));
    out.push(PathBuf::from("/Library/Application Support/appsolute/MAMP PRO/htdocs"));
    if let Some(home) = dirs::home_dir() {
        out.push(home.join("MAMP/htdocs"));
    }
    // Classic WAMP www trees.
    for drive in ["C:", "D:"] {
        out.push(PathBuf::from(format!(r"{drive}\wamp64\www")));
        out.push(PathBuf::from(format!(r"{drive}\wamp\www")));
    }
    if let Some(home) = dirs::home_dir() {
        out.push(home.join("wamp64").join("www"));
        out.push(home.join("wamp").join("www"));
    }
    out
}

/// `child` is `root` or a descendant (after home expand + best-effort canonicalize).
fn path_is_within(child: &Path, root: &Path) -> bool {
    let child_n = normalize_for_compare(child);
    let root_n = normalize_for_compare(root);
    if child_n.is_empty() || root_n.is_empty() {
        return false;
    }
    if child_n == root_n {
        return true;
    }
    // `path_key` always uses `/`, including on Windows — never mix in `\`.
    child_n.starts_with(&format!("{root_n}/"))
}

fn normalize_for_compare(path: &Path) -> String {
    let expanded = expand_home(path);
    // Prefer canonicalize when the path (or parents) exist so symlink escapes
    // are visible; fall back to logical normalize.
    let abs = if expanded.exists() {
        if let Ok(c) = std::fs::canonicalize(&expanded) {
            simplify(&c)
        } else {
            resolve_existing_prefix(&expanded)
        }
    } else {
        resolve_existing_prefix(&expanded)
    };
    path_key(&abs)
}

/// Walk parents via `parent()`/`file_name()` — never rebuild from
/// `Component` lists (Windows `Prefix` + `RootDir` reconstruction is fragile).
fn resolve_existing_prefix(path: &Path) -> PathBuf {
    let mut suffix: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = path.to_path_buf();
    loop {
        if let Ok(c) = std::fs::canonicalize(&cur) {
            let mut out = simplify(&c);
            for part in suffix.iter().rev() {
                out.push(part);
            }
            return out;
        }
        let Some(name) = cur.file_name().map(|n| n.to_os_string()) else {
            break;
        };
        let Some(parent) = cur.parent() else {
            break;
        };
        if parent == cur.as_path() {
            break;
        }
        suffix.push(name);
        cur = parent.to_path_buf();
    }
    normalize_existing(path)
}

fn path_key(path: &Path) -> String {
    let s = simplify(path).to_string_lossy().replace('\\', "/");
    let mut out = s.trim_end_matches('/').to_string();
    if cfg!(windows) {
        out = out.to_ascii_lowercase();
    }
    out
}

fn paths_equal(a: &Path, b: &Path) -> bool {
    path_key(&expand_home(a)) == path_key(&expand_home(b))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_managed_root() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "devstack-site-paths-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ))
        .join(MANAGED_SITES_DIR_NAME);
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn default_sites_root_is_devstack_sites_not_sites() {
        let root = default_sites_root();
        assert_eq!(
            root.file_name().and_then(|n| n.to_str()),
            Some(MANAGED_SITES_DIR_NAME)
        );
        assert_ne!(
            root.file_name().and_then(|n| n.to_str()),
            Some(LEGACY_SITES_DIR_NAME)
        );
        let key = path_key(&root);
        assert!(
            key.ends_with(&format!("/{MANAGED_SITES_DIR_NAME}"))
                || key.ends_with(MANAGED_SITES_DIR_NAME),
            "unexpected root {key}"
        );
        assert!(
            !key.ends_with(&format!("/{LEGACY_SITES_DIR_NAME}")),
            "must not default to legacy Sites: {key}"
        );
    }

    #[test]
    fn managed_child_is_deletable_external_is_not() {
        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        let managed = home.join(MANAGED_SITES_DIR_NAME).join("blog");
        let legacy = home.join(LEGACY_SITES_DIR_NAME).join("mamp-site");
        assert!(
            path_is_within(&managed, &managed_sites_root()),
            "managed={} root={} keys=({}, {})",
            managed.display(),
            managed_sites_root().display(),
            normalize_for_compare(&managed),
            normalize_for_compare(&managed_sites_root()),
        );
        assert!(
            can_delete_site_folder(&managed),
            "expected deletable: {}",
            assert_site_folder_deletable(&managed)
                .err()
                .map(|e| e.to_string())
                .unwrap_or_default()
        );
        assert!(!can_delete_site_folder(&legacy));
        assert!(assert_site_folder_deletable(&legacy).is_err());
        assert!(assert_site_folder_deletable(&home.join(LEGACY_SITES_DIR_NAME)).is_err());
        assert!(assert_site_folder_deletable(&managed_sites_root()).is_err());
    }

    #[test]
    fn refuses_mamp_and_wamp_paths() {
        assert!(is_forbidden_external_path(Path::new(
            "/Applications/MAMP/htdocs/site"
        )));
        assert!(is_forbidden_external_path(Path::new(
            r"C:\wamp64\www\mysite"
        )));
        assert!(is_forbidden_external_path(Path::new(r"C:\wamp\www\x")));
        assert!(assert_site_folder_deletable(Path::new(
            "/Applications/MAMP/htdocs/site"
        ))
        .is_err());
        assert!(assert_site_folder_deletable(Path::new(r"C:\wamp64\www\mysite")).is_err());
    }

    #[test]
    fn refuses_symlink_escape_from_managed_root() {
        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        let managed = home.join(MANAGED_SITES_DIR_NAME);
        let _ = fs::create_dir_all(&managed);
        let outside = home.join("devstack-symlink-escape-target");
        let _ = fs::remove_dir_all(&outside);
        fs::create_dir_all(&outside).unwrap();
        let link = managed.join("escaped-link");
        let _ = fs::remove_file(&link);
        let _ = fs::remove_dir_all(&link);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            assert!(
                assert_site_folder_deletable(&link).is_err(),
                "symlink escape must be refused"
            );
            let _ = fs::remove_file(&link);
        }
        #[cfg(windows)]
        {
            // Directory symlink may require privilege; skip soft if it fails.
            if std::os::windows::fs::symlink_dir(&outside, &link).is_ok() {
                assert!(assert_site_folder_deletable(&link).is_err());
                let _ = fs::remove_dir(&link);
            }
        }
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn migrate_strips_legacy_sites_parked_dir() {
        let legacy = legacy_sites_root();
        let managed = managed_sites_root();
        let mut dirs = vec![
            legacy.clone(),
            PathBuf::from("~/Sites"),
            managed.clone(),
            PathBuf::from("/Applications/MAMP/htdocs"),
        ];
        let changed = migrate_parked_dirs(&mut dirs);
        assert!(changed);
        assert!(dirs.iter().all(|d| !paths_equal(d, &legacy)));
        assert!(dirs
            .iter()
            .all(|d| !is_forbidden_external_path(d) || paths_equal(d, &managed)));
        assert!(dirs.iter().any(|d| paths_equal(d, &managed)));
    }

    #[test]
    fn path_within_prefix_not_confused_by_shared_prefix() {
        let root = temp_managed_root();
        let inside = root.join("acme");
        let sibling = PathBuf::from(format!("{}-evil", root.display()));
        assert!(path_is_within(&inside, &root));
        assert!(!path_is_within(&sibling, &root));
        let _ = fs::remove_dir_all(root.parent().unwrap());
    }
}
