//! One-click WordPress admin auto-login for local DevStack sites.
//!
//! Security model:
//! - Short-lived, single-use tokens stored under the DevStack data dir (not in the site).
//! - A managed mu-plugin accepts tokens only from loopback clients.
//! - Toggle off removes the mu-plugin; it is never a permanent backdoor.
//! - The plugin path is excluded from hosting sync, archives (backup/clone/template), etc.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rand::RngCore;
use serde::{Deserialize, Serialize};

use crate::config::{Paths, SiteRecord};
use crate::error::{DevStackError, Result};
use crate::paths_util::conf_path;

pub const MU_PLUGIN_REL: &str = "wp-content/mu-plugins/devstack-auto-login.php";
pub const MU_PLUGIN_BASENAME: &str = "devstack-auto-login.php";
const TTL_SECS: u64 = 60;
const QUERY_PARAM: &str = "devstack_auto_login";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WpAutoLoginToken {
    pub site_id: String,
    pub user_login: String,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WpAdminUser {
    pub id: u64,
    pub user_login: String,
    pub display_name: String,
    pub user_email: String,
}

fn tokens_dir(paths: &Paths) -> PathBuf {
    paths.root.join("wp-auto-login-tokens")
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn random_token() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

pub fn ensure_tokens_dir(paths: &Paths) -> Result<()> {
    fs::create_dir_all(tokens_dir(paths)).map_err(|e| {
        DevStackError::Message(format!("could not create wp-auto-login-tokens dir: {e}"))
    })
}

pub fn cleanup_expired_tokens(paths: &Paths) {
    let dir = tokens_dir(paths);
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    let now = now_secs();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let stale = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<WpAutoLoginToken>(&raw).ok())
            .map(|p| now.saturating_sub(p.created_at) > TTL_SECS)
            .unwrap_or(true);
        if stale {
            let _ = fs::remove_file(path);
        }
    }
}

pub fn mu_plugin_path(site_abs: &Path) -> PathBuf {
    site_abs.join("wp-content").join("mu-plugins").join(MU_PLUGIN_BASENAME)
}

/// Patterns to keep the managed plugin out of sync / archives.
pub fn exclude_patterns() -> Vec<String> {
    vec![
        MU_PLUGIN_REL.to_string(),
        MU_PLUGIN_BASENAME.to_string(),
        "wp-content/mu-plugins/devstack-*.php".into(),
    ]
}

fn plugin_source(tokens_dir_conf: &str) -> String {
    // tokens_dir_conf is a PHP-safe absolute path with forward slashes.
    format!(
        r#"<?php
/**
 * Plugin Name: DevStack Auto Login
 * Description: Local-only, single-use admin login for DevStack. Safe to delete.
 * Version: 1.0.0
 *
 * Managed by DevStack — do not copy to production hosts.
 */
if (!defined('ABSPATH')) {{
    exit;
}}

add_action('plugins_loaded', function () {{
    if (empty($_GET['{param}'])) {{
        return;
    }}

    $remote = $_SERVER['REMOTE_ADDR'] ?? '';
    $loopback = in_array($remote, array('127.0.0.1', '::1'), true)
        || (PHP_OS_FAMILY === 'Windows' && $remote === '0:0:0:0:0:0:0:1');
    if (!$loopback) {{
        status_header(403);
        wp_die('DevStack auto-login is only available from localhost.', 'Forbidden', array('response' => 403));
    }}

    $token = preg_replace('/[^a-f0-9]/', '', strtolower((string) $_GET['{param}']));
    if ($token === '') {{
        return;
    }}

    $dir = '{tokens_dir}';
    $ttl = {ttl};
    $file = $dir . DIRECTORY_SEPARATOR . $token . '.json';
    if (!is_file($file)) {{
        return;
    }}

    $age = time() - (int) @filemtime($file);
    $raw = @file_get_contents($file);
    @unlink($file);
    if ($raw === false || $age < 0 || $age > $ttl) {{
        return;
    }}

    $data = json_decode($raw, true);
    if (!is_array($data)) {{
        return;
    }}
    $login = isset($data['userLogin']) ? (string) $data['userLogin'] : (isset($data['user_login']) ? (string) $data['user_login'] : '');
    if ($login === '') {{
        return;
    }}

    $user = get_user_by('login', $login);
    if (!$user instanceof WP_User || !user_can($user, 'manage_options')) {{
        status_header(403);
        wp_die('DevStack auto-login user is not an administrator.', 'Forbidden', array('response' => 403));
    }}

    wp_set_current_user($user->ID);
    wp_set_auth_cookie($user->ID, false, is_ssl());
    do_action('wp_login', $user->user_login, $user);

    $redirect = admin_url();
    if (!empty($_GET['redirect_to'])) {{
        $candidate = wp_validate_redirect(wp_unslash((string) $_GET['redirect_to']), false);
        if ($candidate) {{
            $redirect = $candidate;
        }}
    }}
    wp_safe_redirect($redirect);
    exit;
}}, 0);
"#,
        param = QUERY_PARAM,
        tokens_dir = tokens_dir_conf.replace('\\', "\\\\").replace('\'', "\\'"),
        ttl = TTL_SECS,
    )
}

pub fn install_mu_plugin(paths: &Paths, site_abs: &Path) -> Result<()> {
    ensure_tokens_dir(paths)?;
    let dest = mu_plugin_path(site_abs);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    let conf = conf_path(&tokens_dir(paths));
    fs::write(&dest, plugin_source(&conf))?;
    Ok(())
}

pub fn remove_mu_plugin(site_abs: &Path) -> Result<()> {
    let dest = mu_plugin_path(site_abs);
    if dest.exists() {
        fs::remove_file(&dest).map_err(DevStackError::Io)?;
    }
    Ok(())
}

pub fn sync_mu_plugin_for_site(paths: &Paths, site: &SiteRecord, site_abs: &Path) -> Result<()> {
    let is_wp = site
        .framework
        .as_deref()
        .map(|f| f == "wordpress" || f == "woocommerce")
        .unwrap_or(false)
        || site_abs.join("wp-config.php").is_file();
    if !is_wp {
        return Ok(());
    }
    if site.wp_auto_login {
        install_mu_plugin(paths, site_abs)
    } else {
        remove_mu_plugin(site_abs)
    }
}

/// List administrator users via WP-CLI when available.
pub fn list_admin_users(
    php_bin: &Path,
    wp_cli: &Path,
    site_abs: &Path,
    php_root: Option<&Path>,
) -> Result<Vec<WpAdminUser>> {
    let raw = crate::services::wordpress::run_wp_cli_with_ini(
        php_bin,
        wp_cli,
        site_abs,
        &[
            "user",
            "list",
            "--role=administrator",
            "--fields=ID,user_login,display_name,user_email",
            "--format=json",
        ],
        php_root,
    )?;
    #[derive(Deserialize)]
    struct Row {
        #[serde(rename = "ID")]
        id: u64,
        user_login: String,
        display_name: String,
        user_email: String,
    }
    let rows: Vec<Row> = serde_json::from_str(raw.trim()).unwrap_or_default();
    Ok(rows
        .into_iter()
        .map(|r| WpAdminUser {
            id: r.id,
            user_login: r.user_login,
            display_name: r.display_name,
            user_email: r.user_email,
        })
        .collect())
}

pub fn resolve_login_user(site: &SiteRecord, admins: &[WpAdminUser]) -> Result<String> {
    if let Some(preferred) = site
        .wp_auto_login_user
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if admins.iter().any(|a| a.user_login == preferred) {
            return Ok(preferred.to_string());
        }
    }
    admins
        .first()
        .map(|a| a.user_login.clone())
        .ok_or_else(|| {
            DevStackError::Message(
                "No WordPress administrator found for auto-login".into(),
            )
        })
}

/// Mint a one-time auto-login URL for the site (includes scheme/host/port).
pub fn mint_auto_login_url(
    paths: &Paths,
    site: &SiteRecord,
    site_abs: &Path,
    public_base_url: &str,
    user_login: &str,
) -> Result<String> {
    if !site.wp_auto_login {
        return Err(DevStackError::Message(
            "WP auto-login is disabled for this site".into(),
        ));
    }
    install_mu_plugin(paths, site_abs)?;
    cleanup_expired_tokens(paths);
    ensure_tokens_dir(paths)?;
    let token = random_token();
    let payload = WpAutoLoginToken {
        site_id: site.id.clone(),
        user_login: user_login.to_string(),
        created_at: now_secs(),
    };
    fs::write(
        tokens_dir(paths).join(format!("{token}.json")),
        serde_json::to_string(&payload)?,
    )?;
    let base = public_base_url.trim_end_matches('/');
    let redirect = format!("{base}/wp-admin/");
    let encoded = url::form_urlencoded::byte_serialize(redirect.as_bytes()).collect::<String>();
    // Hit the site front controller so WordPress + mu-plugins load, then redirect to wp-admin.
    Ok(format!(
        "{base}/?{QUERY_PARAM}={token}&redirect_to={encoded}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Paths, SiteRecord};

    #[test]
    fn plugin_source_requires_loopback_and_single_use() {
        let src = plugin_source("/tmp/tokens");
        assert!(src.contains("127.0.0.1"));
        assert!(src.contains("@unlink($file)"));
        assert!(src.contains("devstack_auto_login"));
        assert!(src.contains("manage_options"));
    }

    #[test]
    fn mint_writes_token_without_password() {
        let dir = std::env::temp_dir().join(format!("devstack-wp-al-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let paths = Paths::from_root(dir.clone()).unwrap();
        let site_abs = dir.join("site");
        fs::create_dir_all(site_abs.join("wp-content")).unwrap();
        let site = SiteRecord {
            id: "demo".into(),
            name: "demo".into(),
            path: site_abs.clone(),
            domain: "demo.test".into(),
            php_version: None,
            node_version: None,
            https: true,
            web_server: Some("apache".into()),
            framework: Some("wordpress".into()),
            database_engine: None,
            database_name: None,
            database_user: None,
            database_password: None,
            status: "running".into(),
            is_template: false,
            parked: false,
            xdebug: false,
            tld: "test".into(),
            aliases: vec![],
            wildcard: false,
            wp_auto_login: true,
            wp_auto_login_user: Some("admin".into()),
        };
        let url = mint_auto_login_url(
            &paths,
            &site,
            &site_abs,
            "https://demo.test:8444",
            "admin",
        )
        .unwrap();
        assert!(url.contains("devstack_auto_login="), "{url}");
        assert!(url.contains("https://demo.test:8444"), "{url}");
        assert!(mu_plugin_path(&site_abs).is_file());
        let token = url
            .split("devstack_auto_login=")
            .nth(1)
            .unwrap()
            .split('&')
            .next()
            .unwrap();
        let file = tokens_dir(&paths).join(format!("{token}.json"));
        let raw = fs::read_to_string(&file).unwrap();
        assert!(raw.contains("admin"));
        assert!(!url.contains("password"), "{url}");
        remove_mu_plugin(&site_abs).unwrap();
        assert!(!mu_plugin_path(&site_abs).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn exclude_patterns_cover_plugin() {
        let ex = exclude_patterns();
        assert!(ex.iter().any(|e| e.contains("devstack-auto-login.php")));
    }
}
