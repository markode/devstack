//! MySQL / MariaDB process lifecycle + huge-DB tuned config.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::config::{find_installed, latest_installed, AppState, Paths};
use crate::error::{DevStackError, Result};
use crate::paths_util::{posix_path, quoted_conf_path};
use crate::services::process::{
    find_bin, is_running, read_pid, spawn_logged_attached, stop_pid, write_pid,
};


pub fn engine_install_dir(state: &AppState, engine: &str) -> Result<PathBuf> {
    let preferred = match engine {
        "mysql" => state.stack.mysql_version.clone(),
        _ => state.stack.mariadb_version.clone(),
    };
    if let Some(ver) = preferred {
        if let Some(rec) = find_installed(state, engine, &ver) {
            return Ok(rec.path.clone());
        }
    }
    latest_installed(state, engine)
        .map(|r| r.path.clone())
        .ok_or_else(|| DevStackError::Message(format!("{engine} is not installed")))
}

pub fn write_db_config(
    paths: &Paths,
    engine: &str,
    datadir: &Path,
    port: u16,
) -> Result<PathBuf> {
    let conf_dir = paths.databases.join(engine);
    fs::create_dir_all(&conf_dir)?;
    fs::create_dir_all(datadir)?;
    let conf = conf_dir.join("my.cnf");
    let sock = paths.databases.join(format!("{engine}.sock"));
    // Forward slashes + quotes — Windows paths with spaces break unquoted datadir=.
    // Omit socket= on Windows (named-pipe confusion); TCP only.
    let socket_mysqld = if cfg!(windows) {
        String::new()
    } else {
        format!("socket={}\n", quoted_conf_path(&sock))
    };
    let socket_client = if cfg!(windows) {
        String::new()
    } else {
        format!("socket={}\n", quoted_conf_path(&sock))
    };
    // MySQL 8.0.30+ / 9.x removed `innodb_log_file_size` (use redo_log_capacity).
    // MariaDB still wants the classic log_file_size knob.
    let redo_log = if engine == "mysql" {
        "innodb_redo_log_capacity=268435456\n"
    } else {
        "innodb_log_file_size=256M\n"
    };
    let body = format!(
        r#"[mysqld]
port={port}
bind-address=127.0.0.1
datadir={datadir}
{socket_mysqld}max_allowed_packet=1G
# Keep redo size stable across releases — resizing forces a slow rebuild.
innodb_buffer_pool_size=128M
{redo_log}innodb_log_buffer_size=16M
innodb_flush_log_at_trx_commit=2
# Clean stop → fast warm start (avoid crash recovery after force-kill).
innodb_fast_shutdown=1
wait_timeout=28800
interactive_timeout=28800
net_read_timeout=600
net_write_timeout=600
max_connections=200
skip_name_resolve=ON
character-set-server=utf8mb4
collation-server=utf8mb4_unicode_ci

[client]
port={port}
host=127.0.0.1
{socket_client}default-character-set=utf8mb4
"#,
        datadir = quoted_conf_path(datadir),
        socket_mysqld = socket_mysqld,
        socket_client = socket_client,
        redo_log = redo_log,
    );
    fs::write(&conf, body)?;
    Ok(conf)
}

/// Root client connect args — TCP on Windows (no Unix sockets), socket elsewhere.
pub fn mysql_root_args(paths: &Paths, state: &AppState, engine: &str) -> Vec<String> {
    let mut args = mysql_root_connect_base(paths, state, engine);
    // Short connect timeout so readiness polls don't hang for minutes.
    // Only the mysql/mariadb *client* accepts this; mysqldump rejects it.
    args.insert(args.len().saturating_sub(1), "--connect-timeout=2".into());
    args
}

/// Connect args safe for mysqldump / mariadb-dump (no `--connect-timeout`).
pub fn mysql_dump_root_args(paths: &Paths, state: &AppState, engine: &str) -> Vec<String> {
    mysql_root_connect_base(paths, state, engine)
}

fn mysql_root_connect_base(paths: &Paths, state: &AppState, engine: &str) -> Vec<String> {
    let port = crate::services::ports::engine_db_port(&state.stack, engine);
    if cfg!(windows) {
        vec![
            "--protocol=TCP".into(),
            "--host=127.0.0.1".into(),
            format!("--port={port}"),
            "-uroot".into(),
        ]
    } else {
        let sock = socket_path(paths, engine);
        if sock.exists() {
            vec![format!("--socket={}", sock.display()), "-uroot".into()]
        } else {
            vec![
                "--host=127.0.0.1".into(),
                format!("--port={port}"),
                "-uroot".into(),
            ]
        }
    }
}

fn server_bin(root: &Path) -> Result<PathBuf> {
    find_bin(root, &["mariadbd", "mysqld", "mysqld.exe", "mariadbd.exe"]).ok_or_else(|| {
        DevStackError::Message(format!("mysqld/mariadbd not found under {}", root.display()))
    })
}

pub fn client_bin_for(root: &Path) -> Result<PathBuf> {
    find_bin(root, &["mariadb", "mysql", "mysql.exe", "mariadb.exe"]).ok_or_else(|| {
        DevStackError::Message(format!("mysql client not found under {}", root.display()))
    })
}

pub fn dump_bin_for(root: &Path) -> Result<PathBuf> {
    find_bin(
        root,
        &[
            "mariadb-dump",
            "mysqldump",
            "mysqldump.exe",
            "mariadb-dump.exe",
        ],
    )
    .ok_or_else(|| {
        DevStackError::Message(format!(
            "mysqldump not found under {}",
            root.display()
        ))
    })
}

pub fn socket_path(paths: &Paths, engine: &str) -> PathBuf {
    paths.databases.join(format!("{engine}.sock"))
}

fn client_bin(root: &Path) -> Result<PathBuf> {
    client_bin_for(root)
}

fn install_db_if_needed(root: &Path, datadir: &Path, conf: &Path) -> Result<()> {
    if datadir.join("mysql").exists() {
        return Ok(());
    }
    fs::create_dir_all(datadir)?;
    let mut errors: Vec<String> = Vec::new();

    // Prefer a direct mariadbd/mysqld --bootstrap. Homebrew's
    // `mariadb-install-db` is a shell script that unquotes `$basedir` /
    // `$ldata` in several places — it breaks when the package lives under
    // "Application Support" (spaces). Calling the server binary via argv
    // avoids that shell quoting bug entirely.
    match bootstrap_datadir(root, datadir) {
        Ok(()) if datadir.join("mysql").exists() => return Ok(()),
        Ok(()) => errors.push("bootstrap finished but mysql/ system tables are missing".into()),
        Err(e) => errors.push(format!("bootstrap: {e}")),
    }

    // Prefer mariadb-install-db / mysql_install_db (include .exe for Windows).
    if let Some(install) = find_bin(
        root,
        &[
            "mysql_install_db.exe",
            "mariadb-install-db.exe",
            "mariadb-install-db",
            "mysql_install_db",
        ],
    ) {
        // Windows install-db rejects Unix-only auth flags — keep args minimal.
        let mut args = vec![
            format!("--datadir={}", datadir.display()),
            format!("--basedir={}", root.display()),
        ];
        if !cfg!(windows) {
            args.push("--auth-root-authentication-method=normal".into());
            // Force the script past hostname lookup failures in CI / sandboxes.
            args.push("--force".into());
        }
        // Windows mysql_install_db.exe rejects --basedir= as an unknown variable.
        let args: Vec<String> = if cfg!(windows) {
            vec![format!("--datadir={}", datadir.display())]
        } else {
            args
        };
        let out = crate::services::process::command(&install)
            .args(&args)
            .current_dir(root)
            .output();
        match &out {
            Ok(o) if o.status.success() && datadir.join("mysql").exists() => return Ok(()),
            Ok(o) => {
                let err = String::from_utf8_lossy(&o.stderr);
                let out = String::from_utf8_lossy(&o.stdout);
                let msg = format!(
                    "mariadb-install-db exit={:?}: {}{}",
                    o.status.code(),
                    err.trim(),
                    out.trim()
                );
                eprintln!("{msg}");
                errors.push(msg);
            }
            Err(e) => errors.push(format!("mariadb-install-db spawn: {e}")),
        }
        if datadir.join("mysql").exists() {
            return Ok(());
        }
    }
    // MySQL-only: mysqld --initialize-insecure (MariaDB rejects this flag).
    let mysqld = server_bin(root)?;
    let name = mysqld
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if name == "mysqld" || name == "mysqld.exe" {
        let out = crate::services::process::command(&mysqld)
            .args([
                format!("--defaults-file={}", conf.display()),
                "--initialize-insecure".into(),
            ])
            .current_dir(root)
            .output()
            .map_err(|e| DevStackError::Message(format!("initialize-insecure failed: {e}")))?;
        if out.status.success() && datadir.join("mysql").exists() {
            return Ok(());
        }
        if !out.status.success() && !datadir.join("mysql").exists() {
            errors.push(format!(
                "mysqld --initialize-insecure: {}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
    }
    if !datadir.join("mysql").exists() {
        let detail = if errors.is_empty() {
            "no install-db / bootstrap tool succeeded".into()
        } else {
            errors.join(" | ")
        };
        return Err(DevStackError::Message(format!(
            "failed to initialize database datadir (install-db / initialize-insecure): {detail}"
        )));
    }
    Ok(())
}

/// Feed MariaDB/MySQL system-table SQL into `mariadbd`/`mysqld --bootstrap`.
///
/// Avoids the Homebrew `mariadb-install-db` shell script, which breaks when
/// `--basedir` / `--datadir` contain spaces (unquoted expansions).
fn bootstrap_datadir(root: &Path, datadir: &Path) -> Result<()> {
    let server = server_bin(root)?;
    let share = [
        root.join("share/mysql"),
        root.join("share/mariadb"),
        root.join("share"),
    ]
    .into_iter()
    .find(|p| p.is_dir())
    .ok_or_else(|| {
        DevStackError::Message(format!(
            "MariaDB share/mysql missing under {}",
            root.display()
        ))
    })?;

    // Mirror mariadb-install-db's cat_sql() order + empty-password root
    // (`--auth-root-authentication-method=normal` → @auth_root_socket=NULL).
    let sql_files = [
        "mariadb_system_tables.sql",
        "mariadb_performance_tables.sql",
        "mariadb_system_tables_data.sql",
        "fill_help_tables.sql",
        "maria_add_gis_sp_bootstrap.sql",
        "mariadb_sys_schema.sql",
        // MySQL naming fallbacks
        "mysql_system_tables.sql",
        "mysql_system_tables_data.sql",
        "mysql_sys_schema.sql",
    ];
    let mut sql = String::from(
        "create database if not exists mysql;\nuse mysql;\nSET @auth_root_socket=NULL;\n",
    );
    let mut found = 0usize;
    for name in sql_files {
        let path = share.join(name);
        if path.is_file() {
            sql.push_str(&fs::read_to_string(&path).map_err(|e| {
                DevStackError::Message(format!("read {}: {e}", path.display()))
            })?);
            sql.push('\n');
            found += 1;
        }
    }
    if found == 0 {
        return Err(DevStackError::Message(format!(
            "no bootstrap SQL under {}",
            share.display()
        )));
    }

    let lang = [
        share.join("english"),
        root.join("share/english"),
        root.join("share/mysql/english"),
    ]
    .into_iter()
    .find(|p| p.join("errmsg.sys").is_file());

    let mut cmd = crate::services::process::command(&server);
    cmd.current_dir(root)
        .arg(format!("--basedir={}", root.display()))
        .arg(format!("--datadir={}", datadir.display()))
        .arg("--bootstrap")
        .arg("--log-warnings=0")
        .arg("--enforce-storage-engine=")
        .arg("--silent-startup");
    if let Some(lang_dir) = lang {
        if let Some(parent) = lang_dir.parent() {
            cmd.arg(format!("--lc-messages-dir={}", parent.display()));
        }
    }
    cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| DevStackError::Message(format!("spawn bootstrap: {e}")))?;
    if let Some(mut stdin) = child.stdin.take() {
        use std::io::Write;
        stdin
            .write_all(sql.as_bytes())
            .map_err(|e| DevStackError::Message(format!("bootstrap stdin: {e}")))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| DevStackError::Message(format!("bootstrap wait: {e}")))?;
    if !out.status.success() && !datadir.join("mysql").exists() {
        return Err(DevStackError::Message(format!(
            "{} --bootstrap failed: {}{}",
            server.display(),
            String::from_utf8_lossy(&out.stderr).trim(),
            String::from_utf8_lossy(&out.stdout).trim()
        )));
    }
    if datadir.join("mysql").exists() {
        let _ = fs::write(datadir.join("mariadb_upgrade_info"), "devstack-bootstrap\n");
    }
    Ok(())
}

pub fn start_database(paths: &Paths, state: &mut AppState, engine: &str) -> Result<()> {
    if let Some(pid) = state.runtime.database_pid {
        if is_running(pid) && state.runtime.database_engine.as_deref() == Some(engine) {
            println!("[database] {engine} pid={pid} still running — skip restart");
            return Ok(());
        }
        // Stale PID but our listen port still answers SELECT 1 (warm apply after
        // stop_web_stack / pid-file drift): reuse the live server instead of a
        // 45s InnoDB respawn that blows the Windows warm budget.
        let port = crate::services::ports::engine_db_port(&state.stack, engine);
        let sock = socket_path(paths, engine);
        if db_accepting(&sock, port) && database_select_ok(paths, state, engine) {
            if let Some(live) = read_pid(&paths.pid_file(engine)).filter(|p| is_running(*p)) {
                state.runtime.database_pid = Some(live);
            }
            state.runtime.database_engine = Some(engine.into());
            state.active_database = Some(engine.into());
            println!("[database] {engine} already accepting on port {port} — reusing without restart");
            crate::applog::info(
                "database",
                &format!("{engine} already accepting on port {port} — reusing without restart"),
            );
            return Ok(());
        }
        let _ = stop_database(paths, state);
    }
    crate::services::ports::ensure_ports_free(&state.stack, engine)?;

    let root = engine_install_dir(state, engine)?;
    let datadir = paths.databases.join(engine).join("data");
    let port = crate::services::ports::engine_db_port(&state.stack, engine);
    let conf = write_db_config(paths, engine, &datadir, port)?;
    install_db_if_needed(&root, &datadir, &conf)?;

    let mysqld = server_bin(&root)?;
    if !cfg!(windows) {
        // Stale socket from a killed server would satisfy the readiness probe early.
        let _ = fs::remove_file(socket_path(paths, engine));
    }
    let log_out = paths.logs.join(format!("{engine}.out"));
    let log_err = paths.logs.join(format!("{engine}.err"));
    let defaults = format!("--defaults-file={}", conf.display());
    // Attached (no DETACHED_PROCESS) + --console on Windows so mysqld stays up
    // and writes to our redirected stderr.
    let spawn_sw = crate::services::perf::Stopwatch::start();
    let child = if cfg!(windows) {
        spawn_logged_attached(
            &mysqld,
            &[&defaults, "--console"],
            Some(&root),
            &log_out,
            &log_err,
        )?
    } else {
        spawn_logged_attached(&mysqld, &[&defaults], Some(&root), &log_out, &log_err)?
    };
    let pid = child.id();
    std::mem::forget(child);
    write_pid(&paths.pid_file(engine), pid)?;
    state.runtime.database_pid = Some(pid);
    state.runtime.database_engine = Some(engine.into());
    state.active_database = Some(engine.into());

    // Wait for accept. Cold InnoDB init can take >10s so the ceiling stays 45s, but
    // the poll starts at 5ms and backs off to 50ms so warm restarts return fast.
    // Prefer the cheap TCP/socket probe; only run SELECT 1 once the port is open
    // (avoids burning the 2s --connect-timeout on every failed poll).
    let client = client_bin(&root).ok();
    let connect = mysql_root_args(paths, state, engine);
    let sock = socket_path(paths, engine);
    let mut died = false;
    let mut select_ok = false;
    let ready = crate::services::perf::poll_backoff(
        Duration::from_millis(5),
        Duration::from_millis(50),
        Duration::from_secs(45),
        || {
            if !is_running(pid) {
                died = true;
                return Some(());
            }
            if !db_accepting(&sock, port) {
                return None;
            }
            match &client {
                Some(cli) => {
                    let mut args = connect.clone();
                    args.push("-e".into());
                    args.push("SELECT 1".into());
                    let ok = crate::services::process::command(cli)
                        .args(&args)
                        .output()
                        .map(|o| o.status.success())
                        .unwrap_or(false);
                    if ok {
                        select_ok = true;
                        Some(())
                    } else {
                        None
                    }
                }
                None => {
                    select_ok = true;
                    Some(())
                }
            }
        },
    )
    .is_some();
    crate::applog::info(
        "perf",
        &format!(
            "{engine} start pid={pid} port={port} spawn_to_ready_ms={} ready={ready} select_ok={select_ok} died={died}",
            spawn_sw.elapsed_ms()
        ),
    );
    if died {
        let err = fs::read_to_string(&log_err).unwrap_or_default();
        let out = fs::read_to_string(&log_out).unwrap_or_default();
        return Err(DevStackError::Message(format!(
            "{engine} exited during startup.\nstderr:\n{err}\nstdout:\n{out}"
        )));
    }
    if ready {
        return Ok(());
    }
    let err = fs::read_to_string(&log_err).unwrap_or_default();
    Err(DevStackError::Message(format!(
        "{engine} started but never became ready (no accept on port {port}).\nstderr:\n{err}"
    )))
}

/// Cheap readiness probe: unix socket file present or TCP port accepting.
/// mysqld/mariadbd only create both once they are ready for connections.
fn db_accepting(sock: &Path, port: u16) -> bool {
    if !cfg!(windows) && sock.exists() {
        return true;
    }
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(50)).is_ok()
}

/// True when `SELECT 1` succeeds against the configured root account (fast probe).
fn database_select_ok(paths: &Paths, state: &AppState, engine: &str) -> bool {
    let Ok(root) = engine_install_dir(state, engine) else {
        return false;
    };
    let Ok(cli) = client_bin(&root) else {
        return false;
    };
    let mut args = mysql_root_args(paths, state, engine);
    args.push("-e".into());
    args.push("SELECT 1".into());
    crate::services::process::command(&cli)
        .args(&args)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

pub fn stop_database(paths: &Paths, state: &mut AppState) -> Result<()> {
    if state.db_files.auto_export_on_stop {
        let progress = crate::services::progress::noop_job_progress();
        let _ = crate::services::db_files::export_all_running(
            paths,
            state,
            &progress,
            "export-on-stop",
        );
    }
    // Prefer graceful shutdown so InnoDB flushes cleanly (never kill foreign PIDs).
    let engine = state.runtime.database_engine.clone();
    if let Some(ref eng) = engine {
        let _ = mysqladmin_shutdown(paths, state, eng);
    }
    if let Some(pid) = state.runtime.database_pid.take() {
        // Wait for a clean InnoDB shutdown — force-killing after 2s left Windows
        // warm starts stuck in ~45s crash recovery (CI perf bench).
        let grace = if cfg!(windows) {
            Duration::from_secs(20)
        } else {
            Duration::from_secs(10)
        };
        let _ = crate::services::perf::poll_backoff(
            Duration::from_millis(5),
            Duration::from_millis(50),
            grace,
            || (!is_running(pid)).then_some(()),
        );
        if is_running(pid) {
            let _ = stop_pid(pid);
            // After a forced kill, wait for the port to free before returning so the
            // next start_database doesn't race a dying mysqld.
            let port = engine
                .as_deref()
                .map(|e| crate::services::ports::engine_db_port(&state.stack, e))
                .unwrap_or(3306);
            let _ = crate::services::perf::poll_backoff(
                Duration::from_millis(10),
                Duration::from_millis(50),
                Duration::from_secs(5),
                || {
                    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
                    std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(30))
                        .err()
                        .map(|_| ())
                },
            );
        }
    }
    for eng in ["mariadb", "mysql"] {
        if let Some(pid) = read_pid(&paths.pid_file(eng)) {
            if is_running(pid) {
                let _ = stop_pid(pid);
            }
        }
    }
    state.runtime.database_engine = None;
    Ok(())
}

fn mysqladmin_shutdown(paths: &Paths, state: &AppState, engine: &str) -> Result<()> {
    let root = engine_install_dir(state, engine)?;
    let admin = find_bin(
        &root,
        &["mysqladmin", "mariadb-admin", "mysqladmin.exe", "mariadb-admin.exe"],
    )
    .ok_or_else(|| DevStackError::Message("mysqladmin not found".into()))?;
    let mut args = mysql_root_args(paths, state, engine);
    args.push("shutdown".into());
    let _ = crate::services::process::command(&admin).args(&args).status();
    Ok(())
}

pub fn ensure_database(
    paths: &Paths,
    state: &AppState,
    engine: &str,
    db_name: &str,
    user: &str,
    pass: &str,
) -> Result<()> {
    let root = engine_install_dir(state, engine)?;
    let client = client_bin(&root)?;
    let connect = mysql_root_args(paths, state, engine);
    // Always (re)set password — CREATE USER IF NOT EXISTS leaves stale passwords around.
    let sql = format!(
        "CREATE DATABASE IF NOT EXISTS `{db_name}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;\n\
         CREATE USER IF NOT EXISTS '{user}'@'localhost' IDENTIFIED BY '{pass}';\n\
         CREATE USER IF NOT EXISTS '{user}'@'127.0.0.1' IDENTIFIED BY '{pass}';\n\
         ALTER USER '{user}'@'localhost' IDENTIFIED BY '{pass}';\n\
         ALTER USER '{user}'@'127.0.0.1' IDENTIFIED BY '{pass}';\n\
         GRANT ALL PRIVILEGES ON `{db_name}`.* TO '{user}'@'localhost';\n\
         GRANT ALL PRIVILEGES ON `{db_name}`.* TO '{user}'@'127.0.0.1';\n\
         FLUSH PRIVILEGES;"
    );
    let mut args = connect.clone();
    args.push("-e".into());
    args.push(sql);
    let status = crate::services::process::command(&client)
        .args(&args)
        .status()
        .map_err(|e| DevStackError::Message(e.to_string()))?;
    if !status.success() {
        // try without IF NOT EXISTS user syntax for older servers
        let sql2 = format!(
            "CREATE DATABASE IF NOT EXISTS `{db_name}`;\n\
             GRANT ALL PRIVILEGES ON `{db_name}`.* TO '{user}'@'localhost' IDENTIFIED BY '{pass}';\n\
             GRANT ALL PRIVILEGES ON `{db_name}`.* TO '{user}'@'127.0.0.1' IDENTIFIED BY '{pass}';\n\
             FLUSH PRIVILEGES;"
        );
        let mut args2 = connect;
        args2.push("-e".into());
        args2.push(sql2);
        let status2 = crate::services::process::command(&client)
            .args(&args2)
            .status()
            .map_err(|e| DevStackError::Message(e.to_string()))?;
        if !status2.success() {
            return Err(DevStackError::Message(format!(
                "failed to create database `{db_name}`"
            )));
        }
    }
    Ok(())
}

pub fn configure_phpmyadmin(paths: &Paths, state: &AppState) -> Result<()> {
    let Some(pma) = latest_installed(state, "phpmyadmin") else {
        return Ok(());
    };
    let engine = state
        .active_database
        .clone()
        .or_else(|| state.runtime.database_engine.clone())
        .unwrap_or_else(|| "mariadb".into());
    let port = crate::services::ports::engine_db_port(&state.stack, &engine);
    let sock = paths.databases.join(format!("{engine}.sock"));
    let conf = pma.path.join("config.inc.php");
    let signon = pma.path.join("devstack-signon.php");
    // Windows: TCP only. Unix: socket when available.
    let (host, connect_type, socket_line) = if cfg!(windows) {
        (
            "127.0.0.1".to_string(),
            "tcp".to_string(),
            String::new(),
        )
    } else {
        (
            "localhost".to_string(),
            "socket".to_string(),
            format!(
                "$cfg['Servers'][$i]['socket'] = '{}';\n",
                posix_path(&sock)
            ),
        )
    };
    crate::services::pma_signon::ensure_tokens_dir(paths)?;
    let tokens_dir = crate::services::pma_signon::tokens_dir_conf(paths);
    fs::write(
        &signon,
        format!(
            r#"<?php
// DevStack one-time sign-on — credentials come from a short-lived token file,
// never from ?pass= in the URL.
session_name('SignonSession');
session_start();
$token = isset($_GET['token']) ? preg_replace('/[^a-f0-9]/', '', strtolower((string)$_GET['token'])) : '';
$dir = '{tokens_dir}';
$ttl = 60;
if ($token !== '' && is_dir($dir)) {{
  $file = $dir . DIRECTORY_SEPARATOR . $token . '.json';
  if (is_file($file)) {{
    $age = time() - (int)@filemtime($file);
    $raw = @file_get_contents($file);
    @unlink($file);
    if ($raw !== false && $age >= 0 && $age <= $ttl) {{
      $data = json_decode($raw, true);
      if (is_array($data)) {{
        $_SESSION['PMA_single_signon_user'] = $data['user'] ?? 'root';
        $_SESSION['PMA_single_signon_password'] = $data['pass'] ?? '';
        $_SESSION['PMA_single_signon_host'] = $data['host'] ?? '{host}';
        $_SESSION['PMA_single_signon_port'] = (string)($data['port'] ?? '{port}');
        if (!empty($data['db'])) {{
          $_SESSION['PMA_single_signon_only_database'] = $data['db'];
        }}
      }}
    }}
  }}
}}
header('Location: index.php');
exit;
"#,
            tokens_dir = tokens_dir.replace('\\', "\\\\").replace('\'', "\\'"),
            host = host,
            port = port,
        ),
    )?;
    let cfg = format!(
        r#"<?php
$cfg['blowfish_secret'] = 'devstack-local-secret-change-me-32b';
$cfg['ExecTimeLimit'] = 0;
$cfg['MemoryLimit'] = '0';
$cfg['UploadDir'] = '';
$cfg['SaveDir'] = '';
$cfg['LoginCookieValidity'] = 36000;
$cfg['MaxSizeForInputField'] = 0;
$i = 0;
$i++;
$cfg['Servers'][$i]['auth_type'] = 'signon';
$cfg['Servers'][$i]['SignonSession'] = 'SignonSession';
$cfg['Servers'][$i]['SignonURL'] = 'devstack-signon.php';
$cfg['Servers'][$i]['host'] = '{host}';
$cfg['Servers'][$i]['port'] = '{port}';
$cfg['Servers'][$i]['connect_type'] = '{connect_type}';
{socket_line}$cfg['Servers'][$i]['AllowNoPassword'] = true;
$cfg['Servers'][$i]['compress'] = false;
$cfg['Servers'][$i]['AllowRoot'] = true;
// Also keep a cookie server for manual login
$i++;
$cfg['Servers'][$i]['auth_type'] = 'cookie';
$cfg['Servers'][$i]['host'] = '{host}';
$cfg['Servers'][$i]['port'] = '{port}';
$cfg['Servers'][$i]['connect_type'] = '{connect_type}';
{socket_line}$cfg['Servers'][$i]['AllowNoPassword'] = true;
"#,
        host = host,
        port = port,
        connect_type = connect_type,
        socket_line = socket_line,
    );
    fs::write(conf, cfg)?;
    Ok(())
}

#[cfg(test)]
mod perf_tests {
    use super::*;

    #[test]
    fn db_accepting_detects_listening_tcp_port() {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let missing = std::path::Path::new("/definitely/not/here.sock");
        assert!(db_accepting(missing, port));
        drop(listener);
        assert!(!db_accepting(missing, port));
    }

    #[test]
    fn mysql_config_uses_redo_log_capacity_not_log_file_size() {
        let dir = std::env::temp_dir().join(format!(
            "devstack-dbconf-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        let paths = crate::config::Paths::from_root(dir.clone()).unwrap();
        let datadir = paths.databases.join("mysql/data");
        fs::create_dir_all(&datadir).unwrap();
        let conf = write_db_config(&paths, "mysql", &datadir, 3307).unwrap();
        let body = fs::read_to_string(&conf).unwrap();
        assert!(
            body.contains("innodb_redo_log_capacity="),
            "MySQL 9 rejects innodb_log_file_size: {body}"
        );
        assert!(
            !body.contains("innodb_log_file_size="),
            "must not emit removed MySQL knob: {body}"
        );
        let conf_m = write_db_config(&paths, "mariadb", &datadir, 3308).unwrap();
        let body_m = fs::read_to_string(&conf_m).unwrap();
        assert!(body_m.contains("innodb_log_file_size=256M"));
        let _ = fs::remove_dir_all(&dir);
    }
}
