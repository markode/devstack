//! Single Nginx instance serving many DevStack sites.

use std::fs;
use std::path::{Path, PathBuf};

use crate::config::{find_installed, latest_installed, AppState, Paths, SiteRecord};
use crate::error::{DevStackError, Result};
use crate::services::php_runtime::{
    nginx_fastcgi_pass, resolve_php, start_php_many, PhpRuntime,
};
use crate::services::process::{find_bin, is_running, read_pid, spawn_logged, stop_pid, write_pid};
use crate::services::tls::ensure_site_cert;

pub fn nginx_root(_paths: &Paths, state: &AppState) -> Result<PathBuf> {
    if let Some(ver) = &state.stack.nginx_version {
        if let Some(rec) = find_installed(state, "nginx", ver) {
            return Ok(rec.path.clone());
        }
    }
    if let Some(rec) = latest_installed(state, "nginx") {
        return Ok(rec.path.clone());
    }
    if let Ok(bin) = which::which("nginx") {
        return Ok(bin
            .parent()
            .unwrap_or_else(|| Path::new("/usr/sbin"))
            .to_path_buf());
    }
    Err(DevStackError::Message(
        "Nginx is not installed. Install it from Services.".into(),
    ))
}

pub fn nginx_bin(root: &Path) -> Result<PathBuf> {
    if let Some(p) = find_bin(root, &["nginx", "nginx.exe"]) {
        return Ok(p);
    }
    which::which("nginx").map_err(|_| DevStackError::Message("nginx binary not found".into()))
}

pub fn render_stack(
    paths: &Paths,
    state: &AppState,
    php_runtimes: &[(String, PhpRuntime)],
) -> Result<PathBuf> {
    let conf_dir = paths.nginx_conf_dir();
    let sites_dir = paths.nginx_sites_dir();
    fs::create_dir_all(&conf_dir)?;
    fs::create_dir_all(&sites_dir)?;
    fs::create_dir_all(paths.nginx.join("temp"))?;
    fs::create_dir_all(paths.logs.join("nginx"))?;
    // Some nginx builds also probe `$prefix/logs/error.log` before reading conf.
    fs::create_dir_all(paths.nginx.join("logs"))?;

    // Drop apache-only / deleted site leftovers before rewriting nginx vhosts.
    crate::services::vhost_ext::purge_stale_vhost_confs(paths, state);
    if sites_dir.exists() {
        for entry in fs::read_dir(&sites_dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("conf") {
                let _ = fs::remove_file(path);
            }
        }
    }

    let http_port = state.stack.http_port;
    let https_port = state.stack.https_port;

    // Catch-all first (lexicographically `00-`) so unmatched Host never hits
    // mailpit/phpMyAdmin proxy blocks.
    write_default_catch_all(&sites_dir, http_port, https_port)?;

    // Only nginx-preferred sites — apache sites must not leave server blocks here.
    for site in state
        .sites
        .iter()
        .filter(|s| !crate::services::httpd::site_uses_apache(s))
    {
        write_site_conf(
            paths,
            state,
            site,
            php_runtimes,
            &sites_dir,
            http_port,
            https_port,
        )?;
    }
    write_phpmyadmin_conf(
        paths,
        state,
        php_runtimes,
        &sites_dir,
        http_port,
        https_port,
    )?;
    crate::services::mobile_preview::write_nginx_conf_if_active(paths, state, &sites_dir);
    // Mailpit vhost only when the process is actually running — never as a
    // default_server / catch-all for other Host headers.
    let mailpit_up = state
        .runtime
        .mailpit_pid
        .map(crate::services::process::is_running)
        .unwrap_or(false);
    if mailpit_up && latest_installed(state, "mailpit").is_some() {
        let _ = crate::services::extras::write_mailpit_nginx(paths, state);
    }

    let temp = paths.nginx.join("temp");
    for sub in ["client_body", "proxy", "fastcgi", "uwsgi", "scgi"] {
        fs::create_dir_all(temp.join(sub))?;
    }

    let conf = conf_dir.join("nginx.conf");
    // Always quote path directives — macOS data roots live under
    // "~/Library/Application Support/…" and unquoted spaces make nginx treat
    // the remainder as the log level (`invalid log level "Support/…"`).
    let body = format!(
        r#"worker_processes auto;
error_log "{error_log}" warn;
pid "{pid}";
events {{ worker_connections 1024; }}
http {{
  include       "{mime}";
  default_type  application/octet-stream;
  # Many .test vhosts + aliases (www.test, api.test, helpers) overflow the
  # default 32/512 hash tables on Windows CI — nginx then exits at startup.
  server_names_hash_bucket_size 128;
  server_names_hash_max_size 1024;
  sendfile on;
  keepalive_timeout 65;
  client_max_body_size 0;
  client_body_timeout 3600s;
  proxy_read_timeout 3600s;
  fastcgi_read_timeout 3600s;
  fastcgi_send_timeout 3600s;
  fastcgi_connect_timeout 60s;
  client_body_temp_path "{temp}/client_body";
  proxy_temp_path "{temp}/proxy";
  fastcgi_temp_path "{temp}/fastcgi";
  uwsgi_temp_path "{temp}/uwsgi";
  scgi_temp_path "{temp}/scgi";
  access_log "{access_log}";
  include "{sites}/*.conf";
}}
"#,
        error_log = crate::paths_util::conf_path(&paths.logs.join("nginx/error.log")),
        pid = crate::paths_util::conf_path(&paths.pid_file("nginx")),
        access_log = crate::paths_util::conf_path(&paths.logs.join("nginx/access.log")),
        sites = crate::paths_util::conf_path(&sites_dir),
        mime = crate::paths_util::conf_path(&conf_dir.join("mime.types")),
        temp = crate::paths_util::conf_path(&temp),
    );
    fs::write(&conf, body)?;

    let mime = conf_dir.join("mime.types");
    if !mime.exists() {
        fs::write(
            &mime,
            "types {\n  text/html html htm shtml;\n  text/css css;\n  application/javascript js;\n  application/json json;\n  image/png png;\n  image/jpeg jpeg jpg;\n  image/gif gif;\n  image/svg+xml svg;\n  application/pdf pdf;\n  text/plain txt;\n}\n",
        )?;
    }
    ensure_fastcgi_params(paths)?;
    Ok(conf)
}

fn php_for_site<'a>(
    site: &SiteRecord,
    runtimes: &'a [(String, PhpRuntime)],
    state: &AppState,
) -> Option<&'a PhpRuntime> {
    let want = site
        .php_version
        .clone()
        .or_else(|| state.stack.php_version.clone())
        .or_else(|| runtimes.first().map(|(v, _)| v.clone()));
    if let Some(want) = want.as_ref() {
        if let Some(rt) = runtimes
            .iter()
            .find(|(v, r)| *v == *want || r.version == *want || r.version.starts_with(want))
            .map(|(_, r)| r)
        {
            return Some(rt);
        }
    }
    // Requested PHP missing — fall back to any installed runtime so the site still serves.
    runtimes.first().map(|(_, r)| r)
}

fn write_default_catch_all(sites_dir: &Path, http_port: u16, _https_port: u16) -> Result<()> {
    // HTTP-only default_server — never proxies. Unmatched Host → clear 404.
    // (Avoid ssl default_server here: needs certs and varies by nginx build.)
    let body = format!(
        r#"server {{
  listen {http_port} default_server;
  listen [::]:{http_port} default_server;
  server_name _;
  return 404 "DevStack: no site matched this Host header.\n";
}}
"#
    );
    fs::write(sites_dir.join("00-default.conf"), body)?;
    Ok(())
}

fn write_site_conf(
    paths: &Paths,
    state: &AppState,
    site: &SiteRecord,
    runtimes: &[(String, PhpRuntime)],
    sites_dir: &Path,
    http_port: u16,
    https_port: u16,
) -> Result<()> {
    let root = expand_home(&site.path);
    let _ = crate::services::sites::ensure_site_placeholder(&root);
    // Always write a server block for the site domain — never leave Host
    // unmatched so nginx falls through to mailpit/phpMyAdmin.
    let php_block = if let Some(runtime) = php_for_site(site, runtimes, state) {
        let fastcgi = nginx_fastcgi_pass(runtime);
        format!(
            r#"  location ~ \.php$ {{
    include {fcgi};
    fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
    fastcgi_pass {fastcgi};
    fastcgi_read_timeout 3600s;
    fastcgi_send_timeout 3600s;
{php_extra}  }}
"#,
            php_extra = crate::services::vhost_ext::nginx_php_extra(paths, site),
            fastcgi = fastcgi_pass_value(&fastcgi),
            fcgi = crate::paths_util::quoted_conf_path(
                &paths.nginx_conf_dir().join("fastcgi_params"),
            ),
        )
    } else {
        String::new()
    };
    let http_block = if site.https {
        // Redirect plain HTTP → canonical HTTPS (correct listen port).
        let dest = crate::services::ports::format_url("https", &site.domain, https_port);
        format!(
            r#"server {{
  listen {http_port};
  listen [::]:{http_port};
  server_name {domain};
{logs}
  return 302 {dest}$request_uri;
}}
"#,
            domain = crate::services::vhost_ext::nginx_server_names(site),
            logs = crate::services::vhost_ext::nginx_log_lines(paths, site),
            dest = dest,
        )
    } else {
        format!(
            r#"server {{
  listen {http_port};
  listen [::]:{http_port};
  server_name {domain};
{logs}
  root {root};
  index index.php index.html;
  client_max_body_size 0;
  location / {{
    try_files $uri $uri/ /index.php?$query_string;
  }}
{php_block}}}
"#,
            domain = crate::services::vhost_ext::nginx_server_names(site),
            logs = crate::services::vhost_ext::nginx_log_lines(paths, site),
            root = crate::paths_util::quoted_conf_path(&root),
            php_block = php_block,
        )
    };
    let mut server = http_block;

    if site.https {
        let certs = crate::services::tls::ensure_site_cert_for(paths, site)?;
        let php_ssl = if let Some(runtime) = php_for_site(site, runtimes, state) {
            let fastcgi = nginx_fastcgi_pass(runtime);
            format!(
                r#"  location ~ \.php$ {{
    include {fcgi};
    fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
    fastcgi_pass {fastcgi};
    fastcgi_read_timeout 3600s;
    fastcgi_send_timeout 3600s;
{php_extra}  }}
"#,
                php_extra = crate::services::vhost_ext::nginx_php_extra(paths, site),
                fastcgi = fastcgi_pass_value(&fastcgi),
                fcgi = crate::paths_util::quoted_conf_path(
                    &paths.nginx_conf_dir().join("fastcgi_params"),
                ),
            )
        } else {
            String::new()
        };
        server.push_str(&format!(
            r#"
server {{
  listen {https_port} ssl;
  listen [::]:{https_port} ssl;
  server_name {domain};
{logs}
  root {root};
  index index.php index.html;
  client_max_body_size 0;
  ssl_certificate     {cert};
  ssl_certificate_key {key};
  location / {{
    try_files $uri $uri/ /index.php?$query_string;
  }}
{php_ssl}}}
"#,
            domain = crate::services::vhost_ext::nginx_server_names(site),
            logs = crate::services::vhost_ext::nginx_log_lines(paths, site),
            root = crate::paths_util::quoted_conf_path(&root),
            cert = crate::paths_util::quoted_conf_path(&certs.site_cert),
            key = crate::paths_util::quoted_conf_path(&certs.site_key),
            php_ssl = php_ssl,
        ));
    }

    fs::write(sites_dir.join(format!("{}.conf", site.id)), server)?;
    Ok(())
}

fn write_phpmyadmin_conf(
    paths: &Paths,
    state: &AppState,
    runtimes: &[(String, PhpRuntime)],
    sites_dir: &Path,
    http_port: u16,
    https_port: u16,
) -> Result<()> {
    let Some(pma) = latest_installed(state, "phpmyadmin") else {
        return Ok(());
    };
    let Some((_, runtime)) = runtimes.first() else {
        return Ok(());
    };
    let root = crate::paths_util::quoted_conf_path(&pma.path);
    let fastcgi = nginx_fastcgi_pass(runtime);
    let certs = ensure_site_cert(paths, "phpmyadmin.test")?;
    let body = format!(
        r#"server {{
  listen {http_port};
  listen {https_port} ssl;
  server_name phpmyadmin.test;
  root {root};
  index index.php;
  client_max_body_size 0;
  ssl_certificate {cert};
  ssl_certificate_key {key};
  location / {{
    try_files $uri $uri/ /index.php?$query_string;
  }}
  location ~ \.php$ {{
    include {fcgi};
    fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
    fastcgi_pass {fastcgi};
    fastcgi_read_timeout 3600s;
  }}
}}
"#,
        root = root,
        cert = crate::paths_util::quoted_conf_path(&certs.site_cert),
        key = crate::paths_util::quoted_conf_path(&certs.site_key),
        fastcgi = fastcgi_pass_value(&fastcgi),
        fcgi = crate::paths_util::quoted_conf_path(
            &paths.nginx_conf_dir().join("fastcgi_params"),
        ),
    );
    fs::write(sites_dir.join("phpmyadmin.conf"), body)?;
    Ok(())
}

fn fastcgi_pass_value(listen: &str) -> String {
    // `unix:/path with spaces/php.sock` must be quoted or nginx sees extra args.
    if listen.contains(' ') {
        format!("\"{listen}\"")
    } else {
        listen.to_string()
    }
}

fn ensure_fastcgi_params(paths: &Paths) -> Result<()> {
    let p = paths.nginx_conf_dir().join("fastcgi_params");
    if p.exists() {
        return Ok(());
    }
    fs::write(
        p,
        r#"fastcgi_param  QUERY_STRING       $query_string;
fastcgi_param  REQUEST_METHOD     $request_method;
fastcgi_param  CONTENT_TYPE       $content_type;
fastcgi_param  CONTENT_LENGTH     $content_length;
fastcgi_param  SCRIPT_NAME        $fastcgi_script_name;
fastcgi_param  REQUEST_URI        $request_uri;
fastcgi_param  DOCUMENT_URI       $document_uri;
fastcgi_param  DOCUMENT_ROOT      $document_root;
fastcgi_param  SERVER_PROTOCOL    $server_protocol;
fastcgi_param  REQUEST_SCHEME     $scheme;
fastcgi_param  HTTPS              $https if_not_empty;
fastcgi_param  GATEWAY_INTERFACE  CGI/1.1;
fastcgi_param  SERVER_SOFTWARE    nginx;
fastcgi_param  REMOTE_ADDR        $remote_addr;
fastcgi_param  REMOTE_PORT        $remote_port;
fastcgi_param  SERVER_ADDR        $server_addr;
fastcgi_param  SERVER_PORT        $server_port;
fastcgi_param  SERVER_NAME        $server_name;
"#,
    )?;
    Ok(())
}

pub fn expand_home(path: &Path) -> PathBuf {
    crate::paths_util::expand_home(path)
}

pub fn collect_php_versions(state: &AppState) -> Vec<String> {
    let mut versions: Vec<String> = state
        .sites
        .iter()
        .filter_map(|s| s.php_version.clone())
        .collect();
    if let Some(v) = &state.stack.php_version {
        versions.push(v.clone());
    }
    if versions.is_empty() {
        if let Some(rec) = latest_installed(state, "php") {
            versions.push(rec.version.clone());
        } else {
            versions.push("8.3".into());
        }
    }
    versions.sort();
    versions.dedup();
    versions
}

pub fn start_nginx(paths: &Paths, state: &mut AppState) -> Result<()> {
    crate::services::vhost_ext::purge_stale_vhost_confs(paths, state);
    if let Some(pid) = state.runtime.nginx_pid {
        if is_running(pid) {
            return reload_nginx(paths, state);
        }
    }
    // Kill stale DevStack nginx masters left by prior runs (never touches WAMP /
    // live PHP workers that warm apply intentionally keeps).
    let keep: Vec<u32> = state.runtime.php_pids.values().copied().collect();
    crate::startup::reclaim_orphans_for_names(paths, &["nginx.exe"], &keep);
    crate::services::ports::ensure_ports_free(&state.stack, "nginx")?;

    let versions = collect_php_versions(state);
    // Parallel + no-op fast for versions already listening (stack start pre-warms them).
    let mut runtimes = Vec::new();
    for (v, res) in start_php_many(paths, state, &versions) {
        match res {
            Ok(rt) => runtimes.push((v, rt)),
            Err(e) => eprintln!("php start {v}: {e}"),
        }
    }
    if runtimes.is_empty() {
        return Err(DevStackError::Message("no PHP runtime available".into()));
    }

    let conf = render_stack(paths, state, &runtimes)?;
    let root = nginx_root(paths, state)?;
    let bin = nginx_bin(&root)?;
    let prefix = paths.nginx.clone();
    let log_out = paths.logs.join("nginx/stdout.log");
    let log_err = paths.logs.join("nginx/stderr.log");
    let conf_s = conf.to_string_lossy().to_string();
    let prefix_s = prefix.to_string_lossy().to_string();
    let child = spawn_logged(
        &bin,
        &["-c", &conf_s, "-p", &prefix_s, "-g", "daemon off;"],
        Some(&root),
        &log_out,
        &log_err,
    )?;
    let pid = child.id();
    std::mem::forget(child);
    write_pid(&paths.pid_file("nginx"), pid)?;
    state.runtime.nginx_pid = Some(pid);
    if let Err(e) = wait_nginx_listen(
        pid,
        state.stack.http_port,
        state.stack.https_port,
        &log_err,
        paths,
        &state.runtime,
    ) {
        state.runtime.nginx_pid = None;
        return Err(e);
    }
    // Only mark Nginx-backed sites running — Apache sites keep their own status.
    for site in &mut state.sites {
        if !crate::services::httpd::site_uses_apache(site) {
            site.status = "running".into();
        }
    }
    Ok(())
}

/// Short backoff poll (5ms → 25ms, ≤3s) until nginx accepts on its HTTP port.
/// Fails fast with the error log if the master exits during startup.
fn wait_nginx_listen(
    pid: u32,
    http_port: u16,
    https_port: u16,
    log_err: &Path,
    paths: &Paths,
    runtime: &crate::config::RuntimeState,
) -> Result<()> {
    use std::time::Duration;
    let http_addr = std::net::SocketAddr::from(([127, 0, 0, 1], http_port));
    let https_addr = std::net::SocketAddr::from(([127, 0, 0, 1], https_port));
    let mut died = false;
    let ready = crate::services::perf::poll_backoff(
        Duration::from_millis(5),
        Duration::from_millis(25),
        Duration::from_secs(3),
        || {
            if !is_running(pid) {
                died = true;
                return Some(());
            }
            let http_ok =
                std::net::TcpStream::connect_timeout(&http_addr, Duration::from_millis(50)).is_ok();
            let https_ok =
                std::net::TcpStream::connect_timeout(&https_addr, Duration::from_millis(50)).is_ok();
            (http_ok && https_ok).then_some(())
        },
    )
    .is_some();
    if died {
        let err = std::fs::read_to_string(log_err).unwrap_or_default();
        return Err(DevStackError::Message(format!(
            "Nginx exited during startup.\n--- stderr ---\n{err}"
        )));
    }
    if !ready {
        let err = std::fs::read_to_string(log_err).unwrap_or_default();
        return Err(DevStackError::Message(format!(
            "Nginx started (pid {pid}) but ports {http_port}/{https_port} never became ready.\n--- stderr ---\n{err}"
        )));
    }
    crate::services::ports::assert_single_owned_listener(http_port, paths, runtime)?;
    crate::services::ports::assert_single_owned_listener(https_port, paths, runtime)?;
    Ok(())
}

pub fn reload_nginx(paths: &Paths, state: &mut AppState) -> Result<()> {
    crate::services::vhost_ext::purge_stale_vhost_confs(paths, state);
    let versions = collect_php_versions(state);
    let mut runtimes = Vec::new();
    for (v, res) in start_php_many(paths, state, &versions) {
        match res {
            Ok(rt) => runtimes.push((v, rt)),
            Err(_) => {
                if let Ok(rt) = resolve_php(paths, state, &v) {
                    runtimes.push((v, rt));
                }
            }
        }
    }
    if runtimes.is_empty() {
        if let Ok(rt) = resolve_php(paths, state, "8.3") {
            runtimes.push(("8.3".into(), rt));
        }
    }
    let conf = render_stack(paths, state, &runtimes)?;
    let root = nginx_root(paths, state)?;
    let bin = nginx_bin(&root)?;
    let conf_s = conf.display().to_string();
    let prefix_s = paths.nginx.display().to_string();

    // Validate before signalling the master — surface syntax errors in the UI.
    let test = crate::services::process::command(&bin)
        .args(["-t", "-c", &conf_s, "-p", &prefix_s])
        .output();
    if let Ok(out) = &test {
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let stdout = String::from_utf8_lossy(&out.stdout);
            return Err(DevStackError::Message(format!(
                "Nginx config test failed: {stderr}{stdout}"
            )));
        }
    }

    if state
        .runtime
        .nginx_pid
        .filter(|p| is_running(*p))
        .is_none()
    {
        return start_nginx(paths, state);
    }

    let status = crate::services::process::command(&bin)
        .args(["-c", &conf_s, "-p", &prefix_s, "-s", "reload"])
        .status();
    if status.map(|s| s.success()).unwrap_or(false) {
        return Ok(());
    }
    stop_nginx(paths, state)?;
    start_nginx(paths, state)
}

pub fn stop_nginx(paths: &Paths, state: &mut AppState) -> Result<()> {
    if let Some(pid) = state.runtime.nginx_pid.take() {
        stop_pid(pid)?;
    }
    if let Some(pid) = read_pid(&paths.pid_file("nginx")) {
        let _ = stop_pid(pid);
    }
    for site in &mut state.sites {
        if !crate::services::httpd::site_uses_apache(site) {
            site.status = "stopped".into();
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{AppState, Paths};

    #[test]
    fn render_stack_raises_server_names_hash_bucket() {
        let dir = std::env::temp_dir().join(format!("devstack-nginx-hash-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let paths = Paths::from_root(dir.clone()).unwrap();
        let state = AppState::default();
        let conf = render_stack(&paths, &state, &[]).unwrap();
        let body = fs::read_to_string(&conf).unwrap();
        assert!(
            body.contains("server_names_hash_bucket_size 128;"),
            "missing hash bucket bump: {body}"
        );
        assert!(body.contains("server_names_hash_max_size 1024;"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn render_stack_quotes_paths_with_spaces() {
        let dir = std::env::temp_dir().join(format!(
            "devstack Application Support nginx-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        let paths = Paths::from_root(dir.clone()).unwrap();
        let state = AppState::default();
        let conf = render_stack(&paths, &state, &[]).unwrap();
        let body = fs::read_to_string(&conf).unwrap();
        let error_log = crate::paths_util::conf_path(&paths.logs.join("nginx/error.log"));
        assert!(
            body.contains(&format!("error_log \"{error_log}\" warn;")),
            "error_log must be quoted when the data root has spaces:\n{body}"
        );
        assert!(
            body.contains("include \"") && body.contains("/*.conf\";"),
            "include glob must keep the whole pattern inside quotes:\n{body}"
        );
        assert!(
            !body.contains(&format!("error_log {error_log} warn;")),
            "unquoted error_log breaks nginx log-level parsing:\n{body}"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fastcgi_pass_quotes_unix_socket_with_spaces() {
        let quoted = fastcgi_pass_value("unix:/tmp/Application Support/devstack/php/php-8.4.sock");
        assert_eq!(
            quoted,
            "\"unix:/tmp/Application Support/devstack/php/php-8.4.sock\""
        );
        assert_eq!(fastcgi_pass_value("127.0.0.1:9000"), "127.0.0.1:9000");
    }

    #[test]
    fn https_redirect_uses_302_not_301() {
        let dir = std::env::temp_dir().join(format!("devstack-nginx-302-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let paths = Paths::from_root(dir.clone()).unwrap();
        let site_path = dir.join("sites/shop");
        fs::create_dir_all(&site_path).unwrap();
        let mut state = AppState::default();
        state.sites.push(SiteRecord {
            id: "shop".into(),
            name: "shop".into(),
            path: site_path,
            domain: "shop.test".into(),
            php_version: None,
            node_version: None,
            https: true,
            web_server: Some("nginx".into()),
            framework: None,
            database_engine: None,
            database_name: None,
            database_user: None,
            database_password: None,
            status: "stopped".into(),
            is_template: false,
            parked: false,
            xdebug: false,
            tld: "test".into(),
            aliases: Vec::new(),
            wildcard: false,
            wp_auto_login: false,
            wp_auto_login_user: None,
        });
        let _ = render_stack(&paths, &state, &[]).unwrap();
        let vhost = fs::read_to_string(paths.nginx_sites_dir().join("shop.conf")).unwrap();
        assert!(
            vhost.contains("return 302 "),
            "expected temporary redirect, got:\n{vhost}"
        );
        assert!(
            !vhost.contains("return 301 "),
            "301 caches in browsers — must not be used:\n{vhost}"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn render_skips_apache_preferred_sites() {
        let dir = std::env::temp_dir().join(format!("devstack-nginx-skip-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let paths = Paths::from_root(dir.clone()).unwrap();
        let mut state = AppState::default();
        state.sites.push(SiteRecord {
            id: "blog".into(),
            name: "blog".into(),
            path: dir.join("blog"),
            domain: "blog.test".into(),
            php_version: None,
            node_version: None,
            https: false,
            web_server: Some("apache".into()),
            framework: None,
            database_engine: None,
            database_name: None,
            database_user: None,
            database_password: None,
            status: "stopped".into(),
            is_template: false,
            parked: false,
            xdebug: false,
            tld: "test".into(),
            aliases: Vec::new(),
            wildcard: false,
            wp_auto_login: false,
            wp_auto_login_user: None,
        });
        let _ = render_stack(&paths, &state, &[]).unwrap();
        assert!(!paths.nginx_sites_dir().join("blog.conf").exists());
        assert!(paths.nginx_sites_dir().join("00-default.conf").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
