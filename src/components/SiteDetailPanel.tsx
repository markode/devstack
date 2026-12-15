import { useEffect, useState } from "react";
import * as client from "../client";
import { DeleteSiteModal } from "./DeleteSiteModal";
import { SiteBackupsPanel } from "./SiteBackupsPanel";
import { SiteDomainPanel } from "./SiteDomainPanel";
import { SiteLogsPanel } from "./SiteLogsPanel";
import { SitePhpIniPanel } from "./SitePhpIniPanel";
import { siteState } from "./SiteTile";
import { XdebugHints } from "./XdebugHints";
import {
  IconBackup,
  IconDb,
  IconExternal,
  IconFolder,
  IconLock,
  IconLogs,
  IconMail,
  IconPlay,
  IconShield,
  IconStop,
  IconTerminal,
} from "./icons";
import {
  browseDatabaseDump,
  openInBrowser,
  openInEditor,
  openInFileManager,
  siteOpenUrl,
} from "../open";
import type {
  InstalledPackage,
  SiteDetails,
  StackStatus,
  WpAdminUser,
} from "../types";

export type DetailTab = "overview" | "database" | "tools" | "logs";

function runtimeValue(pkg: InstalledPackage): string {
  return pkg.channel || pkg.version;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function displayPath(absolute: string): string {
  // Prefer ~/… for managed sites under the user home.
  try {
    const home =
      (typeof window !== "undefined" &&
        (window as unknown as { __devstackHome?: string }).__devstackHome) ||
      "";
    if (home && absolute.startsWith(home)) {
      return `~${absolute.slice(home.length)}`;
    }
  } catch {
    /* ignore */
  }
  const marker = "/devstack_sites/";
  const idx = absolute.replace(/\\/g, "/").indexOf(marker);
  if (idx >= 0) return `~${absolute.replace(/\\/g, "/").slice(idx)}`;
  return absolute;
}

export function SiteDetailPanel({
  details,
  stack,
  phpInstalled,
  nodeInstalled,
  busy,
  patching,
  lastBackup,
  hostsOk,
  tab,
  onTab,
  stackRunning,
  starting,
  stackBusy,
  onToggleStack,
  onPatch,
  onMarkTemplate,
  onDuplicate,
  onBackup,
  onRestore,
  onOpenInBrowser,
  onFixHosts,
  onToast,
  onXdebug,
  onTerminal,
  onRefresh,
  onMobilePreview,
  onDeleted,
}: {
  details: SiteDetails;
  stack: StackStatus | null;
  phpInstalled: InstalledPackage[];
  nodeInstalled: InstalledPackage[];
  busy: boolean;
  patching?: boolean;
  lastBackup: string | null;
  hostsOk: boolean;
  tab: DetailTab;
  onTab: (t: DetailTab) => void;
  stackRunning: boolean;
  starting?: boolean;
  stackBusy?: boolean;
  onToggleStack: () => void;
  onPatch: (u: {
    phpVersion?: string | null;
    nodeVersion?: string | null;
    https?: boolean;
    webServer?: string | null;
  }) => void;
  onMarkTemplate: () => void;
  onDuplicate: () => void;
  onBackup: () => void;
  onRestore: (path: string) => void;
  onOpenInBrowser: () => void;
  onFixHosts: () => void;
  onToast: (message: string | null) => void;
  onXdebug: (enabled: boolean) => void;
  onTerminal: () => void;
  onRefresh: () => void;
  onMobilePreview: () => void;
  onDeleted: (warnings: string[]) => void;
}) {
  const site = details.site;
  const siteUrl = siteOpenUrl(site, stack);
  const [restorePath, setRestorePath] = useState("");
  const [importPath, setImportPath] = useState("");
  const [srFrom, setSrFrom] = useState("");
  const [srTo, setSrTo] = useState("");
  const [backupsDir, setBackupsDir] = useState<string | null>(null);
  const [showDelete, setShowDelete] = useState(false);
  const [wpAdmins, setWpAdmins] = useState<WpAdminUser[]>([]);
  const webServer = (site.webServer ?? "nginx").toLowerCase();
  const dbName = details.databaseName ?? site.databaseName ?? null;
  const state = siteState(details);
  const running = state === "running" || stackRunning;
  const isWp =
    details.framework === "wordpress" ||
    details.framework === "woocommerce" ||
    Boolean(details.hasWpConfig);
  const httpPort =
    webServer === "apache"
      ? stack?.apacheHttpPort ?? 8080
      : stack?.httpPort ?? 8080;

  useEffect(() => {
    void client
      .getBackupsDir()
      .then(setBackupsDir)
      .catch((e) => onToast(e instanceof Error ? e.message : String(e)));
  }, [onToast]);

  useEffect(() => {
    if (!isWp) {
      setWpAdmins([]);
      return;
    }
    let cancelled = false;
    void client
      .listWpAdminUsers(site.id)
      .then((users) => {
        if (!cancelled) setWpAdmins(users);
      })
      .catch(() => {
        if (!cancelled) setWpAdmins([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isWp, site.id]);

  const runOpen = (fn: () => Promise<void>) => {
    void fn().catch((e) =>
      onToast(e instanceof Error ? e.message : String(e)),
    );
  };

  const openAdminer = () =>
    runOpen(async () => {
      const url = await client.mintPhpmyadminSignonUrl(site.id);
      await openInBrowser(url);
    });

  const openWpAdmin = () =>
    runOpen(async () => {
      if (site.wpAutoLogin !== false) {
        const url = await client.mintWpAutoLoginUrl(site.id);
        await openInBrowser(url);
        return;
      }
      const base = siteUrl.replace(/\/$/, "");
      await openInBrowser(`${base}/wp-admin`);
    });

  const phpOptions = phpInstalled.map((p) => runtimeValue(p));
  const nodeOptions = nodeInstalled.map((p) => runtimeValue(p));
  if (site.phpVersion && !phpOptions.includes(site.phpVersion)) {
    phpOptions.unshift(site.phpVersion);
  }
  if (site.nodeVersion && !nodeOptions.includes(site.nodeVersion)) {
    nodeOptions.unshift(site.nodeVersion);
  }

  const frameworkLabel =
    details.framework === "woocommerce"
      ? "WordPress + WooCommerce"
      : details.framework === "wordpress"
        ? "WordPress"
        : details.framework
          ? details.framework.charAt(0).toUpperCase() + details.framework.slice(1)
          : "Site";

  const tabs: { id: DetailTab; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "database", label: "Database" },
    { id: "tools", label: "Tools" },
    { id: "logs", label: "Logs" },
  ];

  return (
    <div className="site-detail" data-testid="site-detail">
      <div className="sd-head">
        <div>
          <div className="sd-title">
            {site.domain || site.name}
            <span className={`dot ${running ? "on" : ""}`} aria-hidden />
          </div>
          <div className="sd-sub">
            <b>{running ? "Running" : starting ? "Starting…" : "Stopped"}</b>
            <span className="sd-sep">·</span>
            {frameworkLabel}
            <span className="sd-sep">·</span>
            {webServer === "apache" ? "Apache" : "Nginx"}
            {site.phpVersion ? (
              <>
                <span className="sd-sep">·</span>
                PHP {site.phpVersion}
              </>
            ) : null}
          </div>
        </div>
        <div className="sd-actions">
          {!hostsOk ? (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={onFixHosts}
            >
              Fix hosts
            </button>
          ) : null}
          <button
            type="button"
            className="btn pri"
            onClick={() => onOpenInBrowser()}
          >
            <IconExternal />
            Open Site
          </button>
          {isWp ? (
            <button
              type="button"
              className="btn"
              data-testid="site-wp-admin"
              onClick={openWpAdmin}
            >
              WP Admin
            </button>
          ) : null}
          <button
            type="button"
            className="btn"
            disabled={stackBusy || busy}
            aria-busy={starting || undefined}
            onClick={onToggleStack}
          >
            {stackRunning ? <IconStop /> : <IconPlay />}
            {starting
              ? "Starting…"
              : stackRunning
                ? "Stop Site"
                : "Start Site"}
          </button>
        </div>
      </div>

      {details.reachability?.message &&
      (details.reachability.state === "error" ||
        details.reachability.state === "warning") ? (
        <div
          className="error-banner"
          role="status"
          data-testid="site-detail-reachability"
          style={{ marginTop: 12 }}
        >
          {details.reachability.message}
        </div>
      ) : null}

      <div className="sd-tabs" role="tablist" aria-label="Site sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`sd-tab ${tab === t.id ? "on" : ""}`}
            data-testid={`site-tab-${t.id}`}
            onClick={() => onTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "overview" ? (
        <>
          <div className="kv">
            <div className="kv-row">
              <div className="kv-k">Site Domain</div>
              <div className="kv-v">
                <span>{site.domain}</span>
                {site.https ? (
                  <span className="badge-https">
                    <IconLock />
                    HTTPS Enabled
                  </span>
                ) : (
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busy}
                    onClick={() => onPatch({ https: true })}
                  >
                    Enable HTTPS
                  </button>
                )}
              </div>
              <div className="kv-r" />
            </div>
            <div className="kv-row">
              <div className="kv-k">Site Folder</div>
              <div className="kv-v mono">
                {displayPath(details.absolutePath)}
              </div>
              <div className="kv-r">
                <button
                  type="button"
                  className="btn sm"
                  onClick={() =>
                    runOpen(() => openInFileManager(details.absolutePath))
                  }
                >
                  <IconFolder />
                  Folder
                </button>
                <button
                  type="button"
                  className="btn sm"
                  onClick={onTerminal}
                >
                  <IconTerminal />
                  Terminal
                </button>
              </div>
            </div>
            <div className="kv-row">
              <div className="kv-k">Web Server</div>
              <div className="kv-v">
                <select
                  className="native"
                  value={webServer === "apache" ? "apache" : "nginx"}
                  disabled={busy}
                  aria-busy={patching || undefined}
                  onChange={(e) => onPatch({ webServer: e.target.value })}
                >
                  <option value="apache">Apache 2.4</option>
                  <option value="nginx">Nginx</option>
                </select>
                {patching ? (
                  <span className="hint btn-busy-label">
                    <span className="btn-spinner" aria-hidden />
                    Applying…
                  </span>
                ) : null}
              </div>
              <div className="kv-r" />
            </div>
            <div className="kv-row" data-testid="site-php-row">
              <div className="kv-k">PHP Version</div>
              <div className="kv-v">
                {phpInstalled.length === 0 ? (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      window.location.hash = "#/settings/php";
                    }}
                  >
                    Install PHP
                  </button>
                ) : (
                  <select
                    className="native"
                    value={site.phpVersion ?? ""}
                    disabled={busy}
                    onChange={(e) =>
                      onPatch({ phpVersion: e.target.value || null })
                    }
                  >
                    <option value="">System</option>
                    {phpOptions.map((v) => (
                      <option key={v} value={v}>
                        PHP {v}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div className="kv-r" />
            </div>
            <div className="kv-row">
              <div className="kv-k">Database</div>
              <div className="kv-v">
                {site.databaseEngine
                  ? site.databaseEngine === "mysql"
                    ? "MySQL"
                    : "MariaDB 11"
                  : details.databaseName
                    ? "Database"
                    : "—"}
                {details.databaseName ? (
                  <span className="muted" style={{ fontSize: 12 }}>
                    {details.databaseName}
                  </span>
                ) : null}
              </div>
              <div className="kv-r">
                {details.phpmyadminUrl || details.databaseName ? (
                  <button
                    type="button"
                    className="link"
                    style={{
                      border: 0,
                      background: "none",
                      cursor: "pointer",
                      padding: 0,
                    }}
                    disabled={busy}
                    onClick={openAdminer}
                  >
                    Open Adminer
                  </button>
                ) : null}
              </div>
            </div>
            <div className="kv-row">
              <div className="kv-k">Isolation</div>
              <div className="kv-v">
                <span className="iso-pill">
                  <IconShield />
                  Port {httpPort} · Isolated from MAMP/WAMP
                </span>
              </div>
              <div className="kv-r" />
            </div>
          </div>

          <div className="quick-label">Quick access</div>
          <div className="quick-cards">
            <button
              type="button"
              className="quick-card"
              onClick={() => {
                window.location.hash = "#/mail";
              }}
            >
              <span className="ic">
                <IconMail />
              </span>
              <span>
                <div className="t">Mailpit</div>
                <div className="d">Local email inbox</div>
              </span>
            </button>
            <button
              type="button"
              className="quick-card"
              onClick={() => onTab("database")}
            >
              <span className="ic">
                <IconBackup />
              </span>
              <span>
                <div className="t">Backups</div>
                <div className="d">
                  {lastBackup ? `Last: ${lastBackup}` : "Database & site backups"}
                </div>
              </span>
            </button>
            <button
              type="button"
              className="quick-card"
              onClick={() => onTab("logs")}
            >
              <span className="ic">
                <IconLogs />
              </span>
              <div>
                <div className="t">Logs</div>
                <div className="d">PHP, web server, Laravel</div>
              </div>
            </button>
          </div>
        </>
      ) : null}

      {tab === "database" ? (
        <div className="panel-card settings-list" style={{ marginTop: 16 }}>
          <div className="settings-row" style={{ background: "#fafafa" }}>
            <label>Database</label>
            {(details.phpmyadminUrl || details.databaseName) && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={openAdminer}
              >
                <IconDb size={15} />
                Open Adminer
              </button>
            )}
          </div>
          <div className="settings-row">
            <label>
              Database backup
              <span className="hint">
                {lastBackup
                  ? `Last: ${lastBackup}`
                  : "mysqldump piped through gzip/zstd"}
              </span>
            </label>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !details.databaseName}
              onClick={onBackup}
            >
              Backup database
            </button>
          </div>
          <div className="settings-row">
            <label>
              Download database
              <span className="hint">Save a streamed dump to any path</span>
            </label>
            <button
              type="button"
              className="btn btn-install"
              disabled={busy || !details.databaseName}
              onClick={() => {
                const dest = window.prompt(
                  "Save dump as (.sql.gz):",
                  `~/Downloads/${site.id}.sql.gz`,
                );
                if (!dest?.trim()) return;
                void (async () => {
                  try {
                    const r = await client.downloadSiteDatabase(
                      site.id,
                      dest.trim(),
                    );
                    window.alert(`Saved ${formatBytes(r.bytes)} → ${r.path}`);
                  } catch (e) {
                    window.alert(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            >
              Download…
            </button>
          </div>
          <div className="settings-row">
            <label>
              Import database
              <span className="hint">
                .sql / .sql.gz / .zst / .zip — WordPress auto search-replace
              </span>
            </label>
            <div className="restore-row">
              <input
                value={importPath}
                placeholder="/path/to/dump.sql.gz"
                onChange={(e) => setImportPath(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !importPath.trim() || !details.databaseName}
                onClick={() => {
                  void (async () => {
                    try {
                      await client.importSiteDatabaseFile(
                        site.id,
                        importPath.trim(),
                        srFrom.trim() || null,
                        srTo.trim() || null,
                      );
                      window.alert(
                        "Import complete (URL rewrite applied when WP)",
                      );
                    } catch (e) {
                      window.alert(e instanceof Error ? e.message : String(e));
                    }
                  })();
                }}
              >
                Import
              </button>
            </div>
          </div>
          {details.framework !== "wordpress" &&
          details.framework !== "woocommerce" ? (
            <div className="settings-row">
              <label>
                Optional search → replace
                <span className="hint">Non-WordPress URL rewrite</span>
              </label>
              <div className="restore-row">
                <input
                  value={srFrom}
                  placeholder="old URL"
                  onChange={(e) => setSrFrom(e.target.value)}
                />
                <input
                  value={srTo}
                  placeholder="new URL"
                  onChange={(e) => setSrTo(e.target.value)}
                />
              </div>
            </div>
          ) : null}
          <div className="settings-row">
            <label>
              Restore
              <span className="hint">
                .sql / .sql.gz / .sql.zst
                {backupsDir ? ` · ${backupsDir}` : ""}
              </span>
            </label>
            <div className="restore-row">
              <input
                value={restorePath}
                placeholder="/path/to/backup.sql.gz"
                onChange={(e) => setRestorePath(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-install"
                disabled={busy || !backupsDir}
                onClick={() => {
                  if (!backupsDir) return;
                  runOpen(() => openInFileManager(backupsDir));
                }}
              >
                Open folder
              </button>
              <button
                type="button"
                className="btn btn-install"
                disabled={busy}
                onClick={() => {
                  void browseDatabaseDump({
                    defaultPath: backupsDir ?? undefined,
                  })
                    .then((picked) => {
                      if (picked) setRestorePath(picked);
                    })
                    .catch((e) =>
                      onToast(e instanceof Error ? e.message : String(e)),
                    );
                }}
              >
                Browse
              </button>
              <button
                type="button"
                className="btn btn-install"
                disabled={busy || !restorePath.trim() || !details.databaseName}
                onClick={() => onRestore(restorePath.trim())}
              >
                Restore
              </button>
            </div>
          </div>
          <SiteBackupsPanel siteId={site.id} />
        </div>
      ) : null}

      {tab === "tools" ? (
        <>
          <div className="panel-card settings-list" style={{ marginTop: 16 }}>
            <div className="settings-row" style={{ background: "#fafafa" }}>
              <label>Tools</label>
            </div>
            <div className="settings-row">
              <label>
                Node
                {nodeInstalled.length === 0 ? (
                  <span className="hint">No versions installed yet</span>
                ) : null}
              </label>
              {nodeInstalled.length === 0 ? (
                <button
                  type="button"
                  className="btn btn-install"
                  onClick={() => {
                    window.location.hash = "#/settings/javascript";
                  }}
                >
                  Install Node
                </button>
              ) : (
                <select
                  className="native"
                  value={site.nodeVersion ?? ""}
                  disabled={busy}
                  onChange={(e) =>
                    onPatch({ nodeVersion: e.target.value || null })
                  }
                >
                  <option value="">System</option>
                  {nodeOptions.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {isWp ? (
              <>
                <div
                  className="settings-row"
                  data-testid="site-wp-auto-login-row"
                >
                  <label>
                    Auto-login as admin
                    <span className="hint">
                      WP Admin opens logged in (local-only, one-time token)
                    </span>
                  </label>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={site.wpAutoLogin !== false}
                    className={`toggle ${site.wpAutoLogin !== false ? "on" : ""}`}
                    disabled={busy}
                    data-testid="site-wp-auto-login-toggle"
                    onClick={() => {
                      const next = !(site.wpAutoLogin !== false);
                      void client
                        .setSiteWpAutoLogin(
                          site.id,
                          next,
                          site.wpAutoLoginUser ?? null,
                        )
                        .then(() => onRefresh())
                        .catch((e) =>
                          onToast(
                            e instanceof Error ? e.message : String(e),
                          ),
                        );
                    }}
                  />
                </div>
                {site.wpAutoLogin !== false && wpAdmins.length > 1 ? (
                  <div className="settings-row">
                    <label>
                      Admin user
                      <span className="hint">Who WP Admin signs in as</span>
                    </label>
                    <select
                      className="native"
                      data-testid="site-wp-auto-login-user"
                      value={site.wpAutoLoginUser ?? wpAdmins[0]?.userLogin ?? ""}
                      disabled={busy}
                      onChange={(e) => {
                        void client
                          .setSiteWpAutoLogin(site.id, true, e.target.value)
                          .then(() => onRefresh())
                          .catch((err) =>
                            onToast(
                              err instanceof Error ? err.message : String(err),
                            ),
                          );
                      }}
                    >
                      {wpAdmins.map((u) => (
                        <option key={u.id} value={u.userLogin}>
                          {u.displayName || u.userLogin} ({u.userLogin})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
              </>
            ) : null}
            <div className="settings-row" data-testid="site-xdebug-row">
              <label>
                Xdebug
                <span className="hint">
                  Step debugging for this site (port 9003)
                </span>
              </label>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(site.xdebug)}
                className={`toggle ${site.xdebug ? "on" : ""}`}
                disabled={busy}
                onClick={() => onXdebug(!site.xdebug)}
              />
            </div>
            {site.xdebug ? (
              <div className="settings-row settings-row-block">
                <XdebugHints siteId={site.id} enabled={Boolean(site.xdebug)} />
              </div>
            ) : null}
            <div className="settings-row">
              <label>
                Editor
                <span className="hint">Open path with the default app</span>
              </label>
              <button
                type="button"
                className="btn btn-install"
                onClick={() =>
                  runOpen(() => openInEditor(details.absolutePath))
                }
              >
                Open in editor
              </button>
            </div>
            <div className="settings-row">
              <label>
                Terminal
                <span className="hint">
                  Shell with this site&apos;s PHP, Composer and Node on PATH
                </span>
              </label>
              <button
                type="button"
                className="btn btn-install"
                onClick={onTerminal}
              >
                Open terminal
              </button>
            </div>
            {details.hasWpConfig ? (
              <div className="settings-row">
                <label>
                  Site URL
                  <span className="hint">
                    Sync WordPress siteurl/home to {siteUrl}
                  </span>
                </label>
                <button
                  type="button"
                  className="btn btn-install"
                  disabled={busy}
                  data-testid="repair-site-url"
                  onClick={() =>
                    runOpen(async () => {
                      const msg = await client.repairSiteUrl(site.id);
                      onToast(msg);
                    })
                  }
                >
                  Repair site URL
                </button>
              </div>
            ) : null}
            <div className="settings-row">
              <label>
                Starter template &amp; clone
                <span className="hint">
                  Snapshot files + streaming DB dump
                </span>
              </label>
              <div className="row-actions">
                <button
                  type="button"
                  className="btn btn-install"
                  disabled={busy}
                  onClick={onMarkTemplate}
                >
                  Mark as template
                </button>
                <button
                  type="button"
                  className="btn btn-install"
                  disabled={busy}
                  onClick={onDuplicate}
                >
                  Clone / Duplicate…
                </button>
              </div>
            </div>
            <div className="settings-row">
              <label>
                Mobile preview
                <span className="hint">
                  Open this site on a phone over Wi-Fi (QR code)
                </span>
              </label>
              <button
                type="button"
                className="btn btn-install"
                disabled={busy}
                onClick={onMobilePreview}
              >
                Preview on phone
              </button>
            </div>
            <div className="settings-row">
              <label>
                Sharing / Hosting
                <span className="hint">Global tools live under Settings</span>
              </label>
              <div className="row-actions">
                <button
                  type="button"
                  className="btn btn-install"
                  onClick={() => {
                    window.location.hash = "#/settings/sharing";
                  }}
                >
                  Sharing
                </button>
                <button
                  type="button"
                  className="btn btn-install"
                  onClick={() => {
                    window.location.hash = "#/settings/hosting";
                  }}
                >
                  Hosting sync
                </button>
              </div>
            </div>
          </div>
          <SiteDomainPanel site={site} onChanged={onRefresh} />
          <SitePhpIniPanel siteId={site.id} />
          <div className="danger-zone" style={{ marginTop: 16 }}>
            <button
              type="button"
              className="danger-btn"
              disabled={busy}
              data-testid="delete-application"
              onClick={() => setShowDelete(true)}
            >
              Delete Application
            </button>
          </div>
        </>
      ) : null}

      {tab === "logs" ? (
        <div style={{ marginTop: 16 }}>
          <SiteLogsPanel siteId={site.id} />
        </div>
      ) : null}

      {showDelete ? (
        <DeleteSiteModal
          siteId={site.id}
          siteName={site.name}
          absolutePath={details.absolutePath}
          parked={Boolean(site.parked)}
          databaseName={dbName}
          databaseUser={details.databaseUser ?? site.databaseUser ?? dbName}
          canDeleteFolder={details.canDeleteFolder}
          onClose={() => setShowDelete(false)}
          onDeleted={(warnings) => {
            setShowDelete(false);
            onDeleted(warnings);
          }}
        />
      ) : null}
    </div>
  );
}
