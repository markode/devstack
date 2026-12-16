import { useEffect, useId, useMemo, useRef, useState } from "react";
import * as client from "../client";
import {
  AsyncModal,
  BusyLabel,
  useAsyncJob,
} from "../components/AsyncModal";
import { AddSiteModal } from "../components/AddSiteModal";
import { DeleteAllSitesModal } from "../components/DeleteAllSitesModal";
import { Modal } from "../components/Modal";
import { defaultSitePathForSlug } from "../sitesPath";
import { PortConflictDialog } from "../components/PortConflictDialog";
import { MobilePreviewModal } from "../components/MobilePreviewModal";
import {
  TemplatePickerModal,
  TemplateResultModal,
} from "../components/TemplatePickerModal";
import { SiteDetailPanel, type DetailTab } from "../components/SiteDetailPanel";
import { siteState } from "../components/SiteTile";
import { SitesEmptyState } from "../components/SitesEmptyState";
import { SitesStatusBanner } from "../components/SitesStatusBanner";
import { SiteDetailSkeleton, SitesListSkeleton } from "../components/Skeleton";
import { IconPlus, IconSearch } from "../components/icons";
import {
  openInBrowser,
  openInFileManager,
  siteOpenUrl,
} from "../open";
import { humanizeError, parsePortBusy } from "../portBusy";
import { stackSslPorts } from "../siteUrl";
import { useAppData } from "../store/AppData";
import type {
  CreateFromTemplateResult,
  CreateWordPressResult,
  InstalledPackage,
  JobProgress,
  PortCheckResult,
  SiteRecord,
} from "../types";

export function SitesPage({
  initialSiteId,
  active = true,
}: {
  initialSiteId?: string | null;
  /** False while the keep-alive pane is hidden. */
  active?: boolean;
}) {
  const {
    sites: sitesCache,
    loadSites,
    ensureSites,
    setSitesDetails,
    setStack,
    patchSitesCache,
  } = useAppData();
  const details = sitesCache.details;
  const templates = sitesCache.templates;
  const phpInstalled = sitesCache.phpInstalled;
  const nodeInstalled = sitesCache.nodeInstalled;
  const stack = sitesCache.stack;
  const hosts = sitesCache.hosts;
  const sitesLoaded = sitesCache.loaded;
  const sitesRefreshing = sitesCache.refreshing || sitesCache.probing;

  const setDetails = setSitesDetails;
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSiteId ?? null,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<JobProgress | null>(null);
  const [showNewWp, setShowNewWp] = useState(false);
  const [showAddSite, setShowAddSite] = useState(false);
  const [showDuplicate, setShowDuplicate] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [showDeleteAll, setShowDeleteAll] = useState(false);
  const [siteSearch, setSiteSearch] = useState("");
  const [detailTab, setDetailTab] = useState<DetailTab>("overview");
  const [managedSitesRoot, setManagedSitesRoot] = useState<string | null>(null);
  const [templateResult, setTemplateResult] =
    useState<CreateFromTemplateResult | null>(null);
  const [mobileSite, setMobileSite] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [portConflict, setPortConflict] = useState<PortCheckResult | null>(
    null,
  );
  const [credentials, setCredentials] =
    useState<CreateWordPressResult | null>(null);
  const [lastBackup, setLastBackup] = useState<string | null>(null);
  const [patching, setPatching] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startPhases, setStartPhases] = useState<JobProgress[]>([]);
  const startingRef = useRef(false);
  const wasActive = useRef(active);
  /** Sync guard — `busy` state alone can race before the next render. */
  const stackOpInflight = useRef(false);

  useEffect(() => {
    void client.getDefaultSitesRoot().then(setManagedSitesRoot).catch(() => {});
  }, []);

  const refresh = async () => {
    try {
      await loadSites({ force: true, probe: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const repairHosts = async () => {
    setBusy(true);
    setError(null);
    try {
      const h = await client.repairHosts();
      patchSitesCache({ hosts: h });
      if (!h.ok) {
        setError(h.message ?? "Hosts repair incomplete");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** Open an arbitrary URL (credentials modal, install.php, …). */
  const openWithHostsCheck = async (url: string) => {
    const sslPorts = stackSslPorts(stack);
    let h = await client.getHostsStatus();
    patchSitesCache({ hosts: h });
    if (!h.ok) {
      try {
        h = await client.repairHosts();
        patchSitesCache({ hosts: h });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
      if (!h.ok) {
        setError(
          h.message ??
            "Hosts file is missing DevStack entries. Click Fix hosts, then try again.",
        );
        return;
      }
    }
    // Scheme rewrite only for known SSL ports — never remaps :8088 → :8444.
    await openInBrowser(url, { sslPorts });
  };

  /** Single Open path for tile + detail — always `formatSiteUrl(site, stack)`. */
  const openSiteWithHostsCheck = async (site: SiteRecord) => {
    await openWithHostsCheck(siteOpenUrl(site, stack));
  };

  useEffect(() => {
    // AppData already boots the cache; only (re)load here when nothing real is cached.
    void ensureSites().catch((e) =>
      setError(e instanceof Error ? e.message : String(e)),
    );
    let unlisten: (() => void) | undefined;
    void client
      .onJobProgress((ev) => {
        setProgress(ev);
        if (startingRef.current) {
          setStartPhases((prev) => {
            const i = prev.findIndex((p) => p.phase === ev.phase);
            if (i === -1) return [...prev, ev];
            const next = [...prev];
            next[i] = ev;
            return next;
          });
        }
      })
      .then((u) => {
        unlisten = u;
      });
    return () => {
      unlisten?.();
    };
  }, [ensureSites]);

  // Soft background refresh when returning to Sites — cached tiles stay visible.
  useEffect(() => {
    if (active && !wasActive.current && sitesLoaded) {
      void loadSites({ force: true, probe: true });
    }
    wasActive.current = active;
  }, [active, loadSites, sitesLoaded]);

  useEffect(() => {
    if (initialSiteId) setSelectedId(initialSiteId);
  }, [initialSiteId]);

  const filteredDetails = useMemo(() => {
    const q = siteSearch.trim().toLowerCase();
    if (!q) return details;
    return details.filter(
      (d) =>
        d.site.name.toLowerCase().includes(q) ||
        d.site.domain.toLowerCase().includes(q) ||
        (d.framework ?? "").toLowerCase().includes(q),
    );
  }, [details, siteSearch]);

  // Auto-select first site when list loads and nothing valid is selected.
  useEffect(() => {
    if (!sitesLoaded || details.length === 0) return;
    if (selectedId && details.some((d) => d.site.id === selectedId)) return;
    if (initialSiteId && details.some((d) => d.site.id === initialSiteId)) {
      setSelectedId(initialSiteId);
      return;
    }
    setSelectedId(details[0]!.site.id);
  }, [sitesLoaded, details, selectedId, initialSiteId]);

  const selected = details.find((d) => d.site.id === selectedId) ?? null;

  const openSite = (id: string) => {
    setSelectedId(id);
    setDetailTab("overview");
    window.location.hash = `#/sites/${id}`;
  };

  /** Clear selection hash only — list stays visible (master-detail). */
  const clearSelection = () => {
    setSelectedId(null);
    window.location.hash = `#/sites`;
  };

  const patch = async (
    siteId: string,
    update: {
      phpVersion?: string | null;
      nodeVersion?: string | null;
      https?: boolean;
      webServer?: string | null;
    },
  ) => {
    setError(null);
    setPatching(true);
    const current = details.find((d) => d.site.id === siteId)?.site;
    // Backend always assigns php/node (null = System). Always send the full
    // intended values so HTTPS/web-server toggles do not clear PHP.
    const payload = {
      phpVersion:
        update.phpVersion !== undefined
          ? update.phpVersion
          : (current?.phpVersion ?? null),
      nodeVersion:
        update.nodeVersion !== undefined
          ? update.nodeVersion
          : (current?.nodeVersion ?? null),
      https: update.https,
      webServer: update.webServer,
    };
    // Optimistic UI — reflect the toggle/select immediately while backend reloads.
    setDetails(
      details.map((d) => {
        if (d.site.id !== siteId) return d;
        const site = { ...d.site };
        if (update.phpVersion !== undefined) site.phpVersion = update.phpVersion;
        if (update.nodeVersion !== undefined)
          site.nodeVersion = update.nodeVersion;
        if (update.https !== undefined) site.https = update.https;
        if (update.webServer !== undefined) site.webServer = update.webServer;
        return { ...d, site };
      }),
    );
    try {
      await client.updateSiteEnvironment(siteId, payload);
      await refresh();
    } catch (e) {
      setError(humanizeError(e instanceof Error ? e.message : String(e)));
      await refresh();
    } finally {
      setPatching(false);
    }
  };

  const stackRunning = Boolean(stack?.nginx || stack?.apache);

  const toggleStack = async () => {
    if (stackOpInflight.current) return;
    stackOpInflight.current = true;
    setBusy(true);
    setError(null);
    setPortConflict(null);
    const willStart = !stackRunning;
    if (willStart) {
      startingRef.current = true;
      setStartPhases([]);
      setStarting(true);
    }
    try {
      if (!willStart) {
        setStack(await client.stopDevStack());
      } else {
        // Auto-separates busy ports — do not block on a preflight modal, and
        // never open a browser from Start stack. client.startDevStack coalesces
        // concurrent invokes onto one shared promise.
        setStack(await client.startDevStack());
      }
      await refresh();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const busyPorts = parsePortBusy(msg);
      if (busyPorts) {
        setPortConflict(busyPorts);
        setError(busyPorts.message ?? humanizeError(msg));
      } else {
        setError(humanizeError(msg));
      }
      await refresh();
    } finally {
      stackOpInflight.current = false;
      startingRef.current = false;
      setStarting(false);
      setStartPhases([]);
      setProgress(null);
      setBusy(false);
    }
  };

  const tileTerminal = async (siteId: string, path: string) => {
    try {
      await client.openSiteTerminal(siteId);
    } catch (e) {
      try {
        await openInFileManager(path);
      } catch {
        setError(humanizeError(e instanceof Error ? e.message : String(e)));
      }
    }
  };

  const toggleXdebug = async (siteId: string, enabled: boolean) => {
    setError(null);
    setDetails(
      details.map((d) =>
        d.site.id === siteId
          ? { ...d, site: { ...d.site, xdebug: enabled } }
          : d,
      ),
    );
    try {
      await client.setSiteXdebug(siteId, enabled);
      await refresh();
    } catch (e) {
      setError(humanizeError(e instanceof Error ? e.message : String(e)));
      await refresh();
    }
  };

  const resolvePortConflict = async (mode: "suggested" | "coexistence") => {
    if (!portConflict || stackOpInflight.current) return;
    stackOpInflight.current = true;
    setBusy(true);
    setError(null);
    startingRef.current = true;
    setStartPhases([]);
    setStarting(true);
    try {
      if (mode === "coexistence") {
        await client.setCoexistenceMode(true);
      } else if (portConflict.serviceId) {
        await client.applyNextFreePorts(portConflict.serviceId);
      }
      setPortConflict(null);
      setStack(await client.startDevStack());
      await refresh();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const busyPorts = parsePortBusy(msg);
      if (busyPorts) {
        setPortConflict(busyPorts);
        setError(busyPorts.message ?? humanizeError(msg));
      } else {
        setError(humanizeError(msg));
      }
    } finally {
      stackOpInflight.current = false;
      startingRef.current = false;
      setStarting(false);
      setStartPhases([]);
      setBusy(false);
    }
  };

  const runJob = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setProgress({
      jobId: "job",
      phase: "start",
      message: "Starting…",
      bytes: 0,
      total: null,
      percent: null,
    });
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(humanizeError(e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const sharedModals = (
    <>
      {portConflict && !portConflict.ok ? (
        <PortConflictDialog
          conflict={portConflict}
          busy={busy}
          error={error}
          busyLabel="Updating ports…"
          onCancel={() => {
            setPortConflict(null);
            setError(null);
          }}
          onUseSuggested={() => void resolvePortConflict("suggested")}
          onCoexistence={() => void resolvePortConflict("coexistence")}
        />
      ) : null}

      {showNewWp ? (
        <NewWordpressModal
          phpInstalled={phpInstalled}
          onClose={() => setShowNewWp(false)}
          onSubmit={async (req) => {
            const result = await client.createWordpress(req);
            setShowNewWp(false);
            await refresh();
            setCredentials(result);
          }}
        />
      ) : null}

      {showDuplicate ? (
        <DuplicateModal
          sources={[
            ...templates.map((t) => ({
              id: t.id,
              label: `Template · ${t.name} (${t.sourceDomain})`,
            })),
            ...details.map((d) => ({
              id: d.site.id,
              label: `Site · ${d.site.name} (${d.site.domain})`,
            })),
          ]}
          defaultSource={selected?.site.id}
          phpInstalled={phpInstalled}
          onClose={() => setShowDuplicate(false)}
          onSubmit={async (req) => {
            const r = await client.cloneSite(req);
            setShowDuplicate(false);
            await refresh();
            openSite(r.site.id);
          }}
        />
      ) : null}

      {showTemplates ? (
        <TemplatePickerModal
          phpOptions={phpInstalled.map((p) => runtimeValue(p))}
          onClose={() => setShowTemplates(false)}
          onCreated={async (result) => {
            setShowTemplates(false);
            await refresh();
            setTemplateResult(result);
          }}
        />
      ) : null}

      {templateResult ? (
        <TemplateResultModal
          result={templateResult}
          onClose={() => {
            const id = templateResult.site.id;
            setTemplateResult(null);
            openSite(id);
          }}
        />
      ) : null}

      {mobileSite ? (
        <MobilePreviewModal
          siteId={mobileSite.id}
          siteName={mobileSite.name}
          onClose={() => setMobileSite(null)}
        />
      ) : null}

      {credentials ? (
        <CredentialsModal
          result={credentials}
          onOpenBrowser={(url) => void openWithHostsCheck(url)}
          onClose={() => {
            const id = credentials.site.id;
            setCredentials(null);
            openSite(id);
          }}
        />
      ) : null}

      {showDeleteAll ? (
        <DeleteAllSitesModal
          sites={details}
          managedSitesRoot={managedSitesRoot}
          onClose={() => setShowDeleteAll(false)}
          onDeleted={(warnings) => {
            setShowDeleteAll(false);
            if (warnings.length) setError(warnings.join(" · "));
            void refresh();
          }}
        />
      ) : null}
    </>
  );

  if (showAddSite) {
    return (
      <div
        className="sites-workspace sites-workspace-wizard"
        data-testid="sites-workspace"
      >
        <AddSiteModal
          variant="page"
          phpInstalled={phpInstalled}
          nodeInstalled={nodeInstalled}
          savedTemplates={templates}
          onClose={() => setShowAddSite(false)}
          onCreatedSite={async (siteId) => {
            setShowAddSite(false);
            await refresh();
            openSite(siteId);
          }}
          onCreatedFromTemplate={async (result) => {
            setShowAddSite(false);
            await refresh();
            setTemplateResult(result);
          }}
        />
        {progress ? <ProgressToast progress={progress} /> : null}
        {/* Stack/start errors stay on the Sites list view — never cover the wizard. */}
        {sharedModals}
      </div>
    );
  }

  return (
    <div
      className="sites-workspace"
      data-testid="sites-workspace"
      style={{ flexDirection: "column", height: "100%" }}
    >
      {stack || starting ? (
        <div style={{ flexShrink: 0, padding: "10px 16px 0" }}>
          <SitesStatusBanner
            running={stackRunning}
            starting={starting}
            phases={startPhases}
            stack={stack}
            busy={busy || starting || stackOpInflight.current}
            onStart={() => void toggleStack()}
            onStop={() => void toggleStack()}
          />
        </div>
      ) : null}
      {hosts && !hosts.ok ? (
        <div
          className="error-banner"
          style={{ display: "flex", gap: 12, alignItems: "center", margin: "8px 16px 0" }}
        >
          <span style={{ flex: 1 }}>
            {hosts.message ??
              "Hosts file is missing DevStack entries for .test domains."}
          </span>
          <button
            type="button"
            className="btn btn-install"
            disabled={busy}
            onClick={() => void repairHosts()}
          >
            Fix hosts
          </button>
        </div>
      ) : null}
      {stack?.portNotice && stack.portNotice.length > 0 ? (
        <div className="port-notice-banner" role="status" style={{ margin: "8px 16px 0" }}>
          {stack.portNotice.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      ) : null}
      {error ? <div className="error-banner" style={{ margin: "8px 16px 0" }}>{error}</div> : null}
      {progress && !starting ? <ProgressToast progress={progress} /> : null}

      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <aside className="sites-side">
          <h2>Sites</h2>
          <div className="sites-search">
            <IconSearch />
            <input
              placeholder="Search sites"
              value={siteSearch}
              data-testid="sites-search"
              onChange={(e) => setSiteSearch(e.target.value)}
            />
          </div>
          <div className="sites-list" data-testid="sites-list">
            {!sitesLoaded ? (
              <SitesListSkeleton />
            ) : filteredDetails.length === 0 && details.length > 0 ? (
              <p className="muted" style={{ padding: "8px 6px", fontSize: 13 }}>
                No sites match “{siteSearch.trim()}”.
              </p>
            ) : (
              filteredDetails.map((d) => {
                const state = siteState(d);
                const running = state === "running";
                const label =
                  state === "running"
                    ? "Running"
                    : state === "error"
                      ? "Error"
                      : state === "warning"
                        ? "Warning"
                        : "Stopped";
                return (
                  <button
                    key={d.site.id}
                    type="button"
                    className={`site-row ${selectedId === d.site.id ? "sel" : ""}`}
                    data-testid={`site-row-${d.site.id}`}
                    onClick={() => openSite(d.site.id)}
                  >
                    <span className={`dot ${running ? "on" : ""}`} aria-hidden />
                    <span className="site-row-name">{d.site.domain || d.site.name}</span>
                    <span className="site-row-st">{label}</span>
                  </button>
                );
              })
            )}
          </div>
          <div className="sites-side-foot">
            <button
              type="button"
              className="sites-plus"
              aria-label="Add site"
              data-testid="add-site"
              disabled={busy}
              onClick={() => setShowAddSite(true)}
            >
              <IconPlus />
            </button>
            <div className="sites-side-foot-meta">
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowAddSite(true)}
              >
                Add site
              </button>
              <button
                type="button"
                disabled={busy}
                title="Clone (duplicate) a site or template into a new site"
                onClick={() => setShowDuplicate(true)}
              >
                Clone
              </button>
              <button
                type="button"
                disabled={busy}
                data-testid="new-from-template"
                title="Laravel, Symfony, Statamic, Drupal, Joomla, WooCommerce"
                onClick={() => setShowTemplates(true)}
              >
                From template
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowNewWp(true)}
              >
                New WordPress
              </button>
              {details.length > 0 ? (
                <button
                  type="button"
                  disabled={busy}
                  data-testid="delete-all-sites"
                  title="Remove every site from DevStack (disk delete is opt-in and gated)"
                  onClick={() => setShowDeleteAll(true)}
                >
                  Delete all
                </button>
              ) : null}
            </div>
          </div>
        </aside>

        <div className="sites-main">
          {!sitesLoaded ? (
            <SiteDetailSkeleton />
          ) : details.length === 0 ? (
            <SitesEmptyState
              busy={busy}
              onAddFolder={() => setShowAddSite(true)}
              onCreateWordPress={() => setShowNewWp(true)}
              onTemplates={() => setShowTemplates(true)}
              onImport={() => {
                if (templates.length > 0) setShowDuplicate(true);
                else window.location.hash = "#/settings/backups";
              }}
            />
          ) : selected ? (
            <SiteDetailPanel
              details={selected}
              stack={stack}
              phpInstalled={phpInstalled}
              nodeInstalled={nodeInstalled}
              busy={busy || patching}
              patching={patching}
              lastBackup={lastBackup}
              hostsOk={hosts?.ok !== false}
              tab={detailTab}
              onTab={setDetailTab}
              stackRunning={stackRunning}
              starting={starting}
              stackBusy={busy || starting || stackOpInflight.current}
              onToggleStack={() => void toggleStack()}
              onPatch={(u) => void patch(selected.site.id, u)}
              onMarkTemplate={() =>
                void runJob(async () => {
                  await client.markTemplate(selected.site.id);
                })
              }
              onDuplicate={() => setShowDuplicate(true)}
              onBackup={() =>
                void runJob(async () => {
                  const r = await client.backupSiteDatabase(selected.site.id);
                  setLastBackup(`${r.path} (${formatBytes(r.bytes)})`);
                })
              }
              onRestore={(path) =>
                void runJob(async () => {
                  await client.restoreSiteDatabase(selected.site.id, path);
                })
              }
              onOpenInBrowser={() => void openSiteWithHostsCheck(selected.site)}
              onFixHosts={() => void repairHosts()}
              onToast={setError}
              onXdebug={(on) => void toggleXdebug(selected.site.id, on)}
              onTerminal={() =>
                void tileTerminal(selected.site.id, selected.absolutePath)
              }
              onRefresh={() => void refresh()}
              onMobilePreview={() =>
                setMobileSite({ id: selected.site.id, name: selected.site.name })
              }
              onDeleted={(warnings) => {
                if (warnings.length) {
                  setError(warnings.join(" · "));
                }
                clearSelection();
                void refresh();
              }}
            />
          ) : (
            <div className="sites-main-empty">Select a site</div>
          )}
          {sitesRefreshing ? (
            <span
              className="muted"
              style={{ position: "absolute", top: 12, right: 16, fontSize: 11 }}
              data-testid="sites-updating"
            >
              Updating…
            </span>
          ) : null}
        </div>
      </div>

      {sharedModals}
    </div>
  );
}

function ProgressToast({ progress }: { progress: JobProgress }) {
  const pct =
    progress.percent ??
    (progress.total && progress.total > 0
      ? Math.min(100, (progress.bytes / progress.total) * 100)
      : null);
  return (
    <div className="job-progress" role="status">
      <div className="job-progress-head">
        <strong>{progress.phase}</strong>
        <span className="muted">{progress.message}</span>
      </div>
      <div className="job-progress-bar">
        <div
          className="job-progress-fill"
          style={{ width: pct != null ? `${pct}%` : "40%" }}
        />
      </div>
    </div>
  );
}

function runtimeValue(pkg: InstalledPackage): string {
  return pkg.channel || pkg.version;
}

function NewWordpressModal({
  phpInstalled,
  onClose,
  onSubmit,
}: {
  phpInstalled: InstalledPackage[];
  onClose: () => void;
  onSubmit: (req: {
    name: string;
    domain?: string;
    path?: string;
    phpVersion?: string;
    databaseEngine?: string;
    locale?: string;
  }) => Promise<void>;
}) {
  const job = useAsyncJob();
  const [name, setName] = useState("my-site");
  const [domain, setDomain] = useState("my-site.test");
  const [path, setPath] = useState(defaultSitePathForSlug("my-site"));
  const [php, setPhp] = useState(
    phpInstalled[0] ? runtimeValue(phpInstalled[0]) : "",
  );
  const [engine, setEngine] = useState("mariadb");
  const [locale, setLocale] = useState("en_US");

  useEffect(() => {
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    setDomain(`${slug || "site"}.test`);
    setPath(defaultSitePathForSlug(slug || "site"));
  }, [name]);

  return (
    <AsyncModal
      title="New WordPress"
      description="Downloads latest WordPress + WP-CLI, creates a database, installs over HTTPS on a .test domain."
      busy={job.busy}
      progress={job.progress}
      error={job.error}
      onClose={() => {
        if (!job.busy) onClose();
      }}
      actions={
        <>
          <button
            type="button"
            className="btn btn-install"
            disabled={job.busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={job.busy || !name.trim() || !php}
            onClick={() =>
              void job.run(async () => {
                await onSubmit({
                  name: name.trim(),
                  domain,
                  path,
                  phpVersion: php,
                  databaseEngine: engine,
                  locale,
                });
              })
            }
          >
            <BusyLabel
              busy={job.busy}
              idle="Create site"
              busyText="Installing WordPress…"
              progress={job.progress}
            />
          </button>
        </>
      }
    >
      <label className="field">
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        Domain
        <input value={domain} onChange={(e) => setDomain(e.target.value)} />
      </label>
      <label className="field">
        Directory
        <input value={path} onChange={(e) => setPath(e.target.value)} />
      </label>
      <div className="field-row">
        <label className="field">
          PHP
          {phpInstalled.length === 0 ? (
            <span className="hint">
              No PHP installed —{" "}
              <a href="#/php" onClick={onClose}>
                install one
              </a>
            </span>
          ) : (
            <select
              className="native"
              value={php}
              onChange={(e) => setPhp(e.target.value)}
            >
              {phpInstalled.map((v) => (
                <option key={v.version} value={runtimeValue(v)}>
                  {runtimeValue(v)}
                </option>
              ))}
            </select>
          )}
        </label>
        <label className="field">
          Database
          <select
            className="native"
            value={engine}
            onChange={(e) => setEngine(e.target.value)}
          >
            <option value="mariadb">MariaDB</option>
            <option value="mysql">MySQL</option>
          </select>
        </label>
        <label className="field">
          Locale
          <select
            className="native"
            value={locale}
            onChange={(e) => setLocale(e.target.value)}
          >
            <option value="en_US">en_US</option>
            <option value="pl_PL">pl_PL</option>
          </select>
        </label>
      </div>
    </AsyncModal>
  );
}

function DuplicateModal({
  sources,
  defaultSource,
  phpInstalled,
  onClose,
  onSubmit,
}: {
  sources: { id: string; label: string }[];
  defaultSource?: string;
  phpInstalled: InstalledPackage[];
  onClose: () => void;
  onSubmit: (req: {
    sourceId: string;
    name: string;
    domain?: string;
    path: string;
    phpVersion?: string;
    databaseEngine?: string;
  }) => Promise<void>;
}) {
  const job = useAsyncJob();
  const [sourceId, setSourceId] = useState(
    defaultSource || sources[0]?.id || "",
  );
  const [name, setName] = useState("copy-site");
  const [domain, setDomain] = useState("copy-site.test");
  const [path, setPath] = useState(defaultSitePathForSlug("copy-site"));
  const [php, setPhp] = useState(
    phpInstalled[0] ? runtimeValue(phpInstalled[0]) : "",
  );
  const [engine, setEngine] = useState("mariadb");

  useEffect(() => {
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    setDomain(`${slug || "site"}.test`);
    setPath(defaultSitePathForSlug(slug || "site"));
  }, [name]);

  return (
    <AsyncModal
      title="Clone / duplicate site"
      description={
        <>
          Copies files, streams the database import, then runs serialized-safe{" "}
          <code>wp search-replace</code>.
        </>
      }
      busy={job.busy}
      progress={job.progress}
      error={job.error}
      onClose={() => {
        if (!job.busy) onClose();
      }}
      actions={
        <>
          <button
            type="button"
            className="btn btn-install"
            disabled={job.busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={
              job.busy || !sourceId || !name.trim() || !path.trim() || !php
            }
            onClick={() =>
              void job.run(async () => {
                await onSubmit({
                  sourceId,
                  name: name.trim(),
                  domain,
                  path,
                  phpVersion: php,
                  databaseEngine: engine,
                });
              })
            }
          >
            <BusyLabel
              busy={job.busy}
              idle="Clone"
              busyText="Cloning…"
              progress={job.progress}
            />
          </button>
        </>
      }
    >
      <label className="field">
        Source template or site
        <select
          className="native"
          value={sourceId}
          onChange={(e) => setSourceId(e.target.value)}
        >
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        New name
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        New domain
        <input value={domain} onChange={(e) => setDomain(e.target.value)} />
      </label>
      <label className="field">
        Target directory
        <input value={path} onChange={(e) => setPath(e.target.value)} />
      </label>
      <div className="field-row">
        <label className="field">
          PHP
          {phpInstalled.length === 0 ? (
            <span className="hint">
              No PHP installed —{" "}
              <a href="#/php" onClick={onClose}>
                install one
              </a>
            </span>
          ) : (
            <select
              className="native"
              value={php}
              onChange={(e) => setPhp(e.target.value)}
            >
              {phpInstalled.map((v) => (
                <option key={v.version} value={runtimeValue(v)}>
                  {runtimeValue(v)}
                </option>
              ))}
            </select>
          )}
        </label>
        <label className="field">
          Database
          <select
            className="native"
            value={engine}
            onChange={(e) => setEngine(e.target.value)}
          >
            <option value="mariadb">MariaDB</option>
            <option value="mysql">MySQL</option>
          </select>
        </label>
      </div>
    </AsyncModal>
  );
}

function CredentialsModal({
  result,
  onClose,
  onOpenBrowser,
}: {
  result: CreateWordPressResult;
  onClose: () => void;
  onOpenBrowser: (url: string) => void;
}) {
  const titleId = useId();
  return (
    <Modal
      onClose={onClose}
      labelledBy={titleId}
      initialFocus="[data-autofocus]"
    >
      <h3 id={titleId}>WordPress ready</h3>
      <p>
        Admin credentials are shown <strong>once</strong> — copy them now.
      </p>
      <div className="cred-box">
        <div>
          <span className="muted">URL</span>
          <div>{result.url}</div>
        </div>
        <div>
          <span className="muted">User</span>
          <div>
            <code>{result.adminUser}</code>
          </div>
        </div>
        <div>
          <span className="muted">Password</span>
          <div>
            <code>{result.adminPassword}</code>
          </div>
        </div>
        <div>
          <span className="muted">Email</span>
          <div>{result.adminEmail}</div>
        </div>
      </div>
      <div className="modal-actions">
        <button
          type="button"
          className="btn btn-install"
          onClick={() => onOpenBrowser(result.url)}
        >
          Open in browser
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-autofocus
          onClick={onClose}
        >
          Done
        </button>
      </div>
    </Modal>
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
