pub mod applog;
pub mod commands;
pub mod commands_v030;
pub mod config;
pub mod downloads;
pub mod error;
pub mod packages;
pub mod paths_util;
pub mod php;
pub mod services;
pub mod startup;
pub mod tray;
pub mod windows_matrix;

use std::sync::Arc;

use commands::{
    append_app_log, apply_dev_stack, apply_next_free_ports, backup_site_database, bootstrap_ctx,
    check_service_ports_cmd, clear_app_log_error_count, clear_app_logs, create_site_cmd,
    create_wordpress, delete_all_sites_cmd, delete_site_cmd, download_site_database, duplicate_site,
    get_default_sites_root,
    export_all_databases_to_folder, export_database_to_folder, get_app_info, get_app_log_error_count,
    get_app_logs, get_backups_dir, get_databases_folder, get_db_files_settings,
    get_developer_settings, get_hosts_status, get_ports_config, get_service_log, get_site_details,
    get_sites, get_stack_status, get_templates, import_database_from_folder,
    import_site_database_file, install_package, list_database_files, list_installed,
    list_managed_services_cmd, list_package_versions, list_packages, list_php_extension_settings,
    list_site_details, list_site_details_probed, list_wp_admin_users, mark_template,
    mint_phpmyadmin_signon_url, mint_wp_auto_login_url,
    open_app_log_folder, open_path_cmd, prefetch_version_lists, probe_all_site_reachability,
    register_system_php_cmd, repair_hosts, repair_site_url_cmd, restore_site_database,
    reveal_path_cmd, seed_site_large_table, set_coexistence_mode, set_php_manifest_url,
    set_php_xdebug, set_site_wp_auto_login,
    start_dev_stack, start_managed_service, stop_dev_stack, stop_managed_service,
    uninstall_package, update_db_files_settings, update_developer_settings, update_package,
    update_ports_config, update_site_environment,
    backup_site_full, clear_php_dumps, clone_site, delete_site_backup_cmd, get_backup_settings,
    get_dump_status, get_share_status, get_sites_settings, get_tools_status, get_xdebug_launch_hints,
    install_dev_tools, list_php_dumps, list_site_backups_cmd, open_site_terminal,
    restore_site_backup_cmd, run_due_site_backups_cmd, set_site_xdebug, start_site_share,
    stop_site_share, sync_parked_sites_cmd, update_backup_settings, update_sites_settings,
};
use config::default_data_root;
use services::db_files::{
    databases_folder, export_all_running, new_suppress_set, spawn_folder_watcher,
};
use services::progress::noop_job_progress;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Tiny DNS daemon mode for detached helper process.
    let args: Vec<String> = std::env::args().collect();
    if let Some(i) = args.iter().position(|a| a == "--devstack-dns") {
        let port = args
            .get(i + 1)
            .and_then(|p| p.parse().ok())
            .unwrap_or(5353u16);
        // Never panic the helper — Windows bind 10013 (access denied / in use)
        // must fall back to hosts-only DNS without taking down the process tree.
        if let Err(e) = services::dns::run_dns_daemon(port) {
            eprintln!("devstack-dns: {e}");
            std::process::exit(1);
        }
        return;
    }

    startup::spawn_watchdog();
    startup::phase("bootstrap", "creating AppCtx");
    let ctx = bootstrap_ctx(default_data_root()).expect("failed to init DevStack data dir");
    let ctx = Arc::new(ctx);
    startup::phase("bootstrap", "AppCtx ready");

    // Orphan reclaim + dump receiver + version prefetch must never run on the
    // UI/setup thread. Kill only processes whose cmdline references our data dir.
    {
        let orphan_paths = ctx.paths.clone();
        std::thread::spawn(move || {
            startup::reclaim_orphans(&orphan_paths);
            startup::heartbeat();
        });
    }

    if let Err(e) = services::dump::start_dump_server(&ctx.paths) {
        eprintln!("devstack dump receiver: {e}");
    }
    startup::phase("dump", "receiver started (or skipped)");
    prefetch_version_lists(ctx.clone());
    // Background launch work. The state lock is held only for the cheap state
    // mutations (port remap, parked sync); php.ini regeneration, WP URL rewrites and
    // the hosts/UAC check run lock-free on a snapshot so window setup and IPC
    // commands never block behind them.
    {
        let launch_ctx = ctx.clone();
        std::thread::spawn(move || {
            startup::phase("launch", "background launch thread begin");
            let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            else {
                return;
            };
            // Port remap can take a moment (TCP table); parked sync scans dirs —
            // both must stay off the main/setup thread and not starve tray refresh.
            let (snapshot, remap_before) = rt.block_on(async {
                let mut state = launch_ctx.state.lock().await;
                let before = crate::services::ports::PortSnapshot::from_stack(&state.stack);
                let owned = crate::services::ports::owned_runtime_pids_with_files(
                    &launch_ctx.paths,
                    &state.runtime,
                );
                let runtime_snap = state.runtime.clone();
                let remap = crate::services::ports::auto_separate_busy_ports(
                    &mut state.stack,
                    &owned,
                    &runtime_snap,
                );
                let mut notice = remap.messages.clone();
                notice.extend(crate::services::ports::classic_web_port_notice(&state.stack));
                state.runtime.port_notice = notice;
                let mut dirty = remap.changed;
                // Drop the lock before filesystem walks would be ideal, but
                // sync_parked_sites only reads immediate children (not recursive).
                if let Ok(n) = crate::services::parked::sync_parked_sites(&launch_ctx.paths, &mut state) {
                    dirty |= n > 0;
                }
                if dirty {
                    let _ = crate::config::save_state(&launch_ctx.paths.state_file, &state);
                }
                (state.clone(), remap.changed.then_some(before))
            });
            startup::phase("launch", "port remap + parked sync done");
            startup::heartbeat();
            if let Some(before) = remap_before {
                let _ = crate::services::stack::rewrite_all_wp_urls_for_port_remap(
                    &launch_ctx.paths,
                    &snapshot,
                    before,
                );
            }
            let _ = crate::services::db_files::databases_folder(&launch_ctx.paths, &snapshot.db_files);
            let _ = crate::php::regenerate_all_php_ini(&launch_ctx.paths, &snapshot);
            crate::services::metrics::reapply_spx(&launch_ctx.paths, &snapshot);
            if let Err(e) = crate::services::dns::ensure_hosts_if_needed(&launch_ctx.paths, &snapshot) {
                eprintln!("devstack hosts auto-sync: {e}");
            }
            startup::phase("launch", "background launch thread complete");
            startup::heartbeat();
        });
    }

    // Folder watcher + scheduled auto-export for Databases/ — set up off the main
    // thread so startup never waits on the state lock.
    {
        let watch_ctx = ctx.clone();
        std::thread::spawn(move || {
            let suppress = new_suppress_set();
            let running = Arc::new(std::sync::atomic::AtomicBool::new(true));
            let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            else {
                return;
            };
            let folder = rt.block_on(async {
                let state = watch_ctx.state.lock().await;
                databases_folder(&watch_ctx.paths, &state.db_files).ok()
            });
            if let Some(root) = folder {
                let emit_ctx = watch_ctx.clone();
                let _ = spawn_folder_watcher(root, suppress, running.clone(), move |mut ev| {
                    let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                    else {
                        return;
                    };
                    rt.block_on(async {
                        let mode = emit_ctx.state.lock().await.db_files.import_mode.clone();
                        ev.import_mode = mode.clone();
                        if mode == "auto" {
                            let progress = noop_job_progress();
                            let state = emit_ctx.state.lock().await;
                            let _ = crate::services::db_files::import_database_file(
                                &emit_ctx.paths,
                                &state,
                                &ev.engine,
                                &ev.database,
                                std::path::Path::new(&ev.path),
                                &progress,
                                "watch-import",
                            );
                        }
                        let _ = ev;
                    });
                });
            }

            // Interval auto-export (this thread becomes the export loop).
            loop {
                let secs = rt.block_on(async {
                    watch_ctx.state.lock().await.db_files.auto_export_interval_secs
                });
                if secs == 0 {
                    std::thread::sleep(std::time::Duration::from_secs(30));
                    continue;
                }
                std::thread::sleep(std::time::Duration::from_secs(secs.max(30)));
                let progress = noop_job_progress();
                rt.block_on(async {
                    let state = watch_ctx.state.lock().await;
                    let _ = export_all_running(
                        &watch_ctx.paths,
                        &state,
                        &progress,
                        "auto-export",
                    );
                });
            }
        });
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(ctx)
        .setup(|app| {
            startup::phase("setup", "enter");
            let handle = app.handle().clone();
            {
                use tauri::Manager;
                if let Some(win) = app.get_webview_window("main") {
                    // Platform windows.conf can replace the window array and drop
                    // product title — force DevStack so Win11 never shows "Tauri App".
                    let _ = win.set_title("DevStack");
                    startup::phase("setup", "window title set");
                }
            }
            {
                let dump_handle = handle.clone();
                crate::services::dump::attach_emitter(move |entry| {
                    use tauri::Emitter;
                    let _ = dump_handle.emit("php-dump", entry);
                });
            }
            {
                use tauri::Manager;
                let ctx: Arc<commands::AppCtx> = app.state::<Arc<commands::AppCtx>>().inner().clone();
                // Tray must not block_on the state mutex (nested runtime → AppHangB1).
                startup::phase("setup", "tray begin");
                if let Err(e) = tray::setup(&handle, &ctx) {
                    crate::applog::warn("tray", format!("tray unavailable: {e}"));
                }
                startup::phase("setup", "tray placeholder ready");
                // Fill the real tray menu off the setup path.
                {
                    let (tray_app, tray_ctx) = (handle.clone(), ctx.clone());
                    tauri::async_runtime::spawn(async move {
                        startup::phase("tray", "async refresh begin");
                        tray::refresh(&tray_app, &tray_ctx).await;
                        startup::phase("tray", "async refresh done");
                        startup::heartbeat();
                    });
                }
                spawn_background_jobs(handle.clone(), ctx);
                startup::phase("setup", "background jobs spawned");
            }
            crate::applog::attach_emitter(move |entry| {
                use tauri::Emitter;
                let _ = handle.emit("app-log", entry);
            });
            // Windows: undecorated chrome + DWM shadow. Defer off setup so a
            // stuck WebView2/DWM call cannot hang the main thread before paint.
            #[cfg(target_os = "windows")]
            {
                use tauri::Manager;
                let win_handle = app.handle().clone();
                std::thread::spawn(move || {
                    startup::phase("chrome", "set_decorations/set_shadow begin");
                    if let Some(win) = win_handle.get_webview_window("main") {
                        let _ = win.set_decorations(false);
                        let _ = win.set_shadow(true);
                        let _ = win.set_title("DevStack");
                    }
                    startup::phase("chrome", "set_decorations/set_shadow done");
                    startup::heartbeat();
                });
            }
            startup::arm_ui_heartbeat(app.handle().clone());
            startup::mark_setup_complete();
            crate::applog::info("app", "Tauri setup complete");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_info,
            get_backups_dir,
            list_packages,
            list_package_versions,
            list_installed,
            install_package,
            uninstall_package,
            get_sites,
            list_site_details,
            list_site_details_probed,
            probe_all_site_reachability,
            get_site_details,
            create_site_cmd,
            update_site_environment,
            list_php_extension_settings,
            set_php_xdebug,
            set_php_manifest_url,
            get_stack_status,
            start_dev_stack,
            stop_dev_stack,
            apply_dev_stack,
            register_system_php_cmd,
            create_wordpress,
            mark_template,
            get_templates,
            duplicate_site,
            backup_site_database,
            restore_site_database,
            seed_site_large_table,
            list_managed_services_cmd,
            start_managed_service,
            stop_managed_service,
            get_service_log,
            update_package,
            get_db_files_settings,
            get_databases_folder,
            update_db_files_settings,
            list_database_files,
            export_database_to_folder,
            export_all_databases_to_folder,
            import_database_from_folder,
            download_site_database,
            import_site_database_file,
            get_ports_config,
            update_ports_config,
            set_coexistence_mode,
            check_service_ports_cmd,
            apply_next_free_ports,
            get_hosts_status,
            repair_hosts,
            repair_site_url_cmd,
            mint_phpmyadmin_signon_url,
            mint_wp_auto_login_url,
            list_wp_admin_users,
            set_site_wp_auto_login,
            delete_site_cmd,
            delete_all_sites_cmd,
            get_default_sites_root,
            open_path_cmd,
            reveal_path_cmd,
            get_app_logs,
            get_app_log_error_count,
            clear_app_logs,
            clear_app_log_error_count,
            open_app_log_folder,
            append_app_log,
            get_developer_settings,
            update_developer_settings,
            get_sites_settings,
            update_sites_settings,
            sync_parked_sites_cmd,
            get_share_status,
            start_site_share,
            stop_site_share,
            get_dump_status,
            list_php_dumps,
            clear_php_dumps,
            get_tools_status,
            install_dev_tools,
            get_backup_settings,
            update_backup_settings,
            backup_site_full,
            list_site_backups_cmd,
            restore_site_backup_cmd,
            delete_site_backup_cmd,
            run_due_site_backups_cmd,
            set_site_xdebug,
            get_xdebug_launch_hints,
            open_site_terminal,
            clone_site,
            commands_v030::set_reverb_site,
            commands_v030::get_site_php_ini,
            commands_v030::set_site_php_ini,
            commands_v030::set_site_php_ini_sliders,
            commands_v030::list_site_template_kinds,
            commands_v030::list_site_starter_kinds,
            commands_v030::cancel_site_template_job,
            commands_v030::create_site_from_template,
            commands_v030::hosting_tools_status,
            commands_v030::hosting_list_profiles,
            commands_v030::hosting_save_profile,
            commands_v030::hosting_delete_profile,
            commands_v030::hosting_test_connection,
            commands_v030::hosting_preview,
            commands_v030::hosting_run_sync,
            commands_v030::get_tld_settings,
            commands_v030::set_default_tld,
            commands_v030::update_site_domain,
            commands_v030::list_site_log_sources,
            commands_v030::read_site_logs,
            commands_v030::get_site_queue_status,
            commands_v030::get_mobile_preview_status,
            commands_v030::start_mobile_preview,
            commands_v030::stop_mobile_preview,
            commands_v030::get_metrics_snapshot,
            commands_v030::get_slow_query_info,
            commands_v030::set_slow_query_log,
            commands_v030::get_spx_status,
            commands_v030::set_spx_enabled,
            commands_v030::ensure_spx_extension,
            commands_v030::enable_xdebug_profiling,
            commands_v030::export_config,
            commands_v030::inspect_config_archive,
            commands_v030::import_config,
            commands_v030::get_performance_settings,
            commands_v030::set_defender_exclusions,
        ])
        .run(tauri::generate_context!())
        .expect("error while running DevStack");
}

pub use commands::AppCtx as DevStackCtx;
pub use config::default_data_root as data_root;

/// Parked-folder watcher + scheduled full-site backups.
fn spawn_background_jobs(app: tauri::AppHandle, ctx: Arc<commands::AppCtx>) {
    // Never block window setup on the state mutex: read the watcher config on a
    // background thread, then arm the parked watcher.
    let (watch_app, watch_ctx) = (app.clone(), ctx.clone());
    std::thread::spawn(move || {
        let (watch, dirs) = tauri::async_runtime::block_on(async {
            let s = watch_ctx.state.lock().await;
            (s.sites_settings.watch_enabled, s.sites_settings.parked_dirs.clone())
        });
        if !watch {
            return;
        }
        let running = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let (app, ctx) = (watch_app, watch_ctx);
        let _ = services::parked::spawn_parked_watcher(dirs, running, move || {
            let (app, ctx) = (app.clone(), ctx.clone());
            tauri::async_runtime::spawn(async move {
                let _ = commands::sync_parked_now(Some(&app), &ctx).await;
            });
        });
    });

    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(60));
        let snapshot = tauri::async_runtime::block_on(async {
            let s = ctx.state.lock().await;
            (s.backup_settings.interval_secs > 0).then(|| s.clone())
        });
        let Some(state) = snapshot else { continue };
        let emit_app = app.clone();
        let progress: services::progress::JobProgressFn = Arc::new(move |ev| {
            use tauri::Emitter;
            let _ = emit_app.emit("job-progress", ev);
        });
        let _ = services::site_backup::run_due_backups(&ctx.paths, &state, &progress);
    });
}
