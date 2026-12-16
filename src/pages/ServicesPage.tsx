import { useEffect, useState, type ReactNode } from "react";
import { VersionTable } from "../components/VersionTable";
import { PortConflictDialog } from "../components/PortConflictDialog";
import { ServicesHubSkeleton } from "../components/Skeleton";
import {
  IconCheck,
  IconDb,
  IconFolder,
  IconMail,
  IconServices,
  IconShield,
  IconBolt,
} from "../components/icons";
import { usePackageVersions } from "../hooks/usePackageVersions";
import * as client from "../client";
import type {
  ManagedServiceStatus,
  PackageInfo,
  PortCheckResult,
  SiteRecord,
} from "../types";
import { openInBrowser, openInFileManager } from "../open";
import { humanizeError, parsePortBusy } from "../portBusy";
import {
  isolatedPortPills,
  primaryServiceAction,
  readServicesSnapshot,
  runtimeInstalledSummary,
  runtimeVersionChips,
  serviceIconTone,
  serviceMetaLabel,
  serviceRoleLabel,
  serviceStatusLabel,
  writeServicesSnapshot,
} from "./servicesHub";

const SERVICE_IDS = [
  "nginx",
  "apache",
  "phpmyadmin",
  "mysql",
  "mariadb",
  "mongodb",
  "postgresql",
  "redis",
  "mailpit",
  "memcached",
  "meilisearch",
  "typesense",
  "minio",
] as const;

export {
  SERVICES_SNAPSHOT_KEY,
  readServicesSnapshot,
  writeServicesSnapshot,
  isolatedPortPills,
  runtimeVersionChips,
  serviceStatusLabel,
  serviceMetaLabel,
  primaryServiceAction,
} from "./servicesHub";

export function ServicesPage() {
  const snap = typeof window !== "undefined" ? readServicesSnapshot() : null;
  const [packages, setPackages] = useState<PackageInfo[]>(
    () => snap?.packages ?? [],
  );
  const [services, setServices] = useState<ManagedServiceStatus[]>(
    () => snap?.services ?? [],
  );
  const [loading, setLoading] = useState(() => !snap?.services?.length);
  const [fromSnapshot, setFromSnapshot] = useState(
    () => !!snap?.services?.length,
  );
  const [logId, setLogId] = useState<string | null>(null);
  const [logText, setLogText] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [optimisticRunning, setOptimisticRunning] = useState<
    Record<string, boolean>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [portConflict, setPortConflict] = useState<PortCheckResult | null>(
    null,
  );
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [folderBusy, setFolderBusy] = useState(false);

  const refresh = async (opts?: { background?: boolean }) => {
    if (!opts?.background && services.length === 0) {
      setLoading(true);
    }
    const results = await Promise.allSettled([
      client.listPackages(),
      client.listManagedServices(),
    ]);
    if (results[0].status === "fulfilled") {
      setPackages(results[0].value);
    } else if (!opts?.background) {
      setError(
        results[0].reason instanceof Error
          ? results[0].reason.message
          : String(results[0].reason),
      );
    }
    if (results[1].status === "fulfilled") {
      setServices(results[1].value);
      setFromSnapshot(false);
      setOptimisticRunning({});
      const pkgs =
        results[0].status === "fulfilled" ? results[0].value : packages;
      writeServicesSnapshot(results[1].value, pkgs);
    } else if (results[0].status === "fulfilled" && !opts?.background) {
      setError(
        results[1].reason instanceof Error
          ? results[1].reason.message
          : String(results[1].reason),
      );
    }
    setLoading(false);
  };

  useEffect(() => {
    void refresh({ background: fromSnapshot || services.length > 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount hydrate once
  }, []);

  const openDevStackFolder = async () => {
    setFolderBusy(true);
    setError(null);
    try {
      const info = await client.getAppInfo();
      const dir = info.dataDir;
      if (!dir) throw new Error("DevStack data directory is unknown");
      await openInFileManager(dir);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setFolderBusy(false);
    }
  };

  const toggle = async (svc: ManagedServiceStatus) => {
    const running = optimisticRunning[svc.id] ?? svc.running;
    setBusyId(svc.id);
    setError(null);
    setPortConflict(null);
    setOptimisticRunning((prev) => ({ ...prev, [svc.id]: !running }));
    try {
      if (running) {
        await client.stopManagedService(svc.id);
      } else {
        const check = await client.checkServicePorts(svc.id);
        if (!check.ok) {
          setOptimisticRunning((prev) => {
            const next = { ...prev };
            delete next[svc.id];
            return next;
          });
          setPortConflict(check);
          setError(check.message ?? `Port(s) for ${svc.name} are in use`);
          return;
        }
        await client.startManagedService(svc.id);
      }
      await refresh({ background: true });
    } catch (e) {
      setOptimisticRunning((prev) => {
        const next = { ...prev };
        delete next[svc.id];
        return next;
      });
      const msg = e instanceof Error ? e.message : String(e);
      const busy = parsePortBusy(msg);
      if (busy) {
        setPortConflict(busy);
        setError(busy.message ?? humanizeError(msg));
      } else {
        setError(humanizeError(msg));
      }
    } finally {
      setBusyId(null);
    }
  };

  const useNextFreePort = async () => {
    if (!portConflict?.serviceId) return;
    setBusyId(portConflict.serviceId);
    setError(null);
    try {
      await client.applyNextFreePorts(portConflict.serviceId);
      setPortConflict(null);
      setOptimisticRunning((prev) => ({
        ...prev,
        [portConflict.serviceId!]: true,
      }));
      await client.startManagedService(portConflict.serviceId);
      await refresh({ background: true });
    } catch (e) {
      setOptimisticRunning((prev) => {
        const next = { ...prev };
        if (portConflict.serviceId) delete next[portConflict.serviceId];
        return next;
      });
      const msg = e instanceof Error ? e.message : String(e);
      const busy = parsePortBusy(msg);
      if (busy) {
        setPortConflict(busy);
        setError(busy.message ?? humanizeError(msg));
      } else {
        setError(humanizeError(msg));
      }
    } finally {
      setBusyId(null);
    }
  };

  const useCoexistence = async () => {
    if (!portConflict?.serviceId) return;
    setBusyId(portConflict.serviceId);
    setError(null);
    try {
      await client.setCoexistenceMode(true);
      setPortConflict(null);
      setOptimisticRunning((prev) => ({
        ...prev,
        [portConflict.serviceId!]: true,
      }));
      await client.startManagedService(portConflict.serviceId);
      await refresh({ background: true });
    } catch (e) {
      setOptimisticRunning((prev) => {
        const next = { ...prev };
        if (portConflict.serviceId) delete next[portConflict.serviceId];
        return next;
      });
      const msg = e instanceof Error ? e.message : String(e);
      const busy = parsePortBusy(msg);
      if (busy) {
        setPortConflict(busy);
        setError(busy.message ?? humanizeError(msg));
      } else {
        setError(humanizeError(msg));
      }
    } finally {
      setBusyId(null);
    }
  };

  const showLog = async (id: string) => {
    setLogId(id);
    try {
      setLogText(await client.getServiceLog(id, 120));
    } catch (e) {
      setLogText(e instanceof Error ? e.message : String(e));
    }
  };

  const showSkeleton = loading && services.length === 0;
  const pills = isolatedPortPills(services);
  const managedIds = new Set(services.map((s) => s.id));

  return (
    <div className="svc-hub" data-testid="services-hub">
      <div className="svc-hub-head">
        <div>
          <h1 className="svc-hub-title">Services &amp; Runtimes</h1>
          <p className="svc-hub-sub">
            All runtimes live inside DevStack and never touch MAMP PRO or WAMP.
          </p>
        </div>
        <button
          type="button"
          className="btn svc-hub-folder-btn"
          data-testid="open-devstack-folder"
          disabled={folderBusy}
          onClick={() => void openDevStackFolder()}
        >
          <IconFolder />
          Open DevStack folder
        </button>
      </div>

      {error ? <div className="error-banner">{error}</div> : null}
      {services
        .filter((svc) => svc.available === false)
        .map((svc) => (
          <div
            key={`unavail-${svc.id}`}
            className="port-notice-banner"
            role="status"
          >
            {svc.name}: {svc.notes ?? "Not available on this platform."}
          </div>
        ))}
      {portConflict && !portConflict.ok ? (
        <PortConflictDialog
          conflict={portConflict}
          busy={!!busyId}
          onCancel={() => setPortConflict(null)}
          onUseSuggested={() => void useNextFreePort()}
          onCoexistence={() => void useCoexistence()}
        />
      ) : null}

      {showSkeleton ? (
        <div className="svc-hub-list">
          <ServicesHubSkeleton rows={7} />
        </div>
      ) : (
        <div className="svc-hub-list" data-testid="services-list">
          <RuntimeRow
            packageId="php"
            meta={packages.find((p) => p.id === "php")}
            expanded={expandedId === "php"}
            onToggleExpand={() =>
              setExpandedId((id) => (id === "php" ? null : "php"))
            }
          />
          <RuntimeRow
            packageId="node"
            meta={packages.find((p) => p.id === "node")}
            expanded={expandedId === "node"}
            onToggleExpand={() =>
              setExpandedId((id) => (id === "node" ? null : "node"))
            }
          />
          {services.map((svc) => (
            <ServiceRow
              key={svc.id}
              svc={svc}
              meta={packages.find((p) => p.id === svc.id)}
              busy={busyId === svc.id}
              optimisticRunning={optimisticRunning[svc.id]}
              expanded={expandedId === svc.id}
              onToggleExpand={() =>
                setExpandedId((id) => (id === svc.id ? null : svc.id))
              }
              onPrimary={() => {
                if (!svc.installed) {
                  setExpandedId(svc.id);
                  return;
                }
                void toggle(svc);
              }}
              onLogs={() => void showLog(svc.id)}
              onOpenUi={
                svc.uiUrl
                  ? () => {
                      void openInBrowser(svc.uiUrl!).catch((e) =>
                        setError(
                          e instanceof Error ? e.message : String(e),
                        ),
                      );
                    }
                  : undefined
              }
              onRefresh={() => void refresh({ background: true })}
            />
          ))}
          {/* Install catalogs for packages not yet reflected in managed status */}
          {SERVICE_IDS.filter((id) => !managedIds.has(id)).map((id) => (
            <ServiceInstallOnlyRow
              key={`pkg-${id}`}
              id={id}
              meta={packages.find((p) => p.id === id)}
              expanded={expandedId === id}
              onToggleExpand={() =>
                setExpandedId((cur) => (cur === id ? null : id))
              }
            />
          ))}
        </div>
      )}

      {fromSnapshot && !showSkeleton ? (
        <div className="loading" style={{ marginTop: 8 }}>
          Refreshing services…
        </div>
      ) : null}

      {logId ? (
        <div className="panel-card svc-hub-log" style={{ marginTop: 18 }}>
          <div className="settings-row" style={{ background: "#fafafa" }}>
            <label>Logs · {logId}</label>
            <button
              type="button"
              className="btn btn-install"
              onClick={() => setLogId(null)}
            >
              Close
            </button>
          </div>
          <pre className="svc-log">{logText || "(empty)"}</pre>
        </div>
      ) : null}

      <div className="svc-hub-ports" data-testid="isolated-ports">
        <div className="svc-hub-ports-ic" aria-hidden>
          <IconShield size={19} />
        </div>
        <div className="svc-hub-ports-copy">
          <div className="svc-hub-ports-t">Isolated ports</div>
          <div className="svc-hub-ports-d">
            DevStack uses its own ports and moves them automatically if one is
            busy. Ports 80 and 443 are never taken.
          </div>
        </div>
        <div className="svc-hub-ptags">
          {pills.length === 0 ? (
            <span className="svc-hub-ptag muted">No service ports yet</span>
          ) : (
            pills.map((p) => (
              <span key={p.id} className="svc-hub-ptag">
                {p.label}
              </span>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function ServiceIcon({ id }: { id: string }) {
  const tone = serviceIconTone(id);
  if (id === "php") {
    return <div className={`svc-hub-ic tone-${tone}`}>PHP</div>;
  }
  if (id === "node") {
    return <div className={`svc-hub-ic tone-${tone}`}>JS</div>;
  }
  let glyph: ReactNode = <IconServices size={20} />;
  if (tone === "db" || tone === "redis") glyph = <IconDb size={20} />;
  else if (tone === "mail") glyph = <IconMail size={20} />;
  else if (tone === "bolt") glyph = <IconBolt size={20} />;
  return <div className={`svc-hub-ic tone-${tone}`}>{glyph}</div>;
}

function RuntimeRow({
  packageId,
  meta,
  expanded,
  onToggleExpand,
}: {
  packageId: "php" | "node";
  meta?: PackageInfo;
  expanded: boolean;
  onToggleExpand: () => void;
}) {
  const pkg = usePackageVersions(packageId);
  const [localError, setLocalError] = useState<string | null>(null);
  const chips = runtimeVersionChips(packageId, pkg.installed, pkg.versions);
  const title = packageId === "php" ? "PHP" : "Node.js";
  const summary = runtimeInstalledSummary(
    pkg.installed.length,
    pkg.versions.length,
  );

  return (
    <div
      className={`svc-hub-row ${expanded ? "expanded" : ""}`}
      data-testid={`runtime-row-${packageId}`}
    >
      <div className="svc-hub-row-main is-runtime">
        <div className="svc-hub-nm">
          <ServiceIcon id={packageId} />
          <div>
            <div className="svc-hub-nm-t">{meta?.name ?? title}</div>
            <div className="svc-hub-nm-d">{summary}</div>
          </div>
        </div>
        <div className="svc-hub-runtime-body">
          <div className="svc-hub-chips">
            {chips.map((c) => (
              <span
                key={c.key}
                className={`svc-hub-chip ${c.installed ? "" : "off"}`}
              >
                {c.installed ? `${c.label} · Installed` : c.label}
                {c.installed ? <IconCheck /> : null}
              </span>
            ))}
          </div>
        </div>
        <div className="svc-hub-act">
          <button
            type="button"
            className="btn svc-hub-btn-inst"
            data-testid={`runtime-install-${packageId}`}
            onClick={onToggleExpand}
          >
            Install
          </button>
        </div>
      </div>
      {(pkg.error || localError) && expanded ? (
        <div className="error-banner" style={{ margin: "0 20px 12px" }}>
          {pkg.error ?? localError}
        </div>
      ) : null}
      {expanded ? (
        <div className="svc-hub-detail">
          {pkg.loading && pkg.versions.length === 0 ? (
            <div className="loading">Loading versions…</div>
          ) : (
            <>
              {pkg.refreshing ? (
                <div className="loading">Refreshing version list…</div>
              ) : null}
              <VersionTable
                versions={pkg.versions}
                installed={pkg.installed}
                busyKey={pkg.busyKey}
                progress={pkg.progress}
                installReady={meta?.installReady ?? true}
                onInstall={(version) => {
                  setLocalError(null);
                  void pkg.install(version);
                }}
                onUninstall={pkg.uninstall}
                onUnavailable={(message) => setLocalError(message)}
              />
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function ServiceRow({
  svc,
  meta,
  busy,
  optimisticRunning,
  expanded,
  onToggleExpand,
  onPrimary,
  onLogs,
  onOpenUi,
  onRefresh,
}: {
  svc: ManagedServiceStatus;
  meta?: PackageInfo;
  busy: boolean;
  optimisticRunning?: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onPrimary: () => void;
  onLogs: () => void;
  onOpenUi?: () => void;
  onRefresh: () => void;
}) {
  const action = primaryServiceAction(svc, {
    optimisticRunning,
    busy,
  });
  const running = optimisticRunning ?? svc.running;
  const status = serviceStatusLabel(svc, optimisticRunning);
  const metaLabel = serviceMetaLabel(svc);
  const statusClass =
    svc.available === false
      ? "m"
      : !svc.installed
        ? "m"
        : running
          ? "g"
          : "";

  return (
    <div
      className={`svc-hub-row ${expanded ? "expanded" : ""}`}
      data-testid={`service-row-${svc.id}`}
    >
      <div className="svc-hub-row-main">
        <div className="svc-hub-nm">
          <ServiceIcon id={svc.id} />
          <div>
            <div className="svc-hub-nm-t">
              {svc.name}
              {svc.version ? (
                <span className="svc-hub-ver"> {svc.version}</span>
              ) : null}
            </div>
            <div className="svc-hub-nm-d">
              {serviceRoleLabel(svc.id, meta)}
            </div>
          </div>
        </div>
        <div className={`svc-hub-st ${statusClass}`}>
          <span className={`dot ${running && svc.installed ? "on" : "off"}`} />
          {status}
        </div>
        <div className="svc-hub-sz">{metaLabel}</div>
        <div className="svc-hub-act">
          {onOpenUi ? (
            <button
              type="button"
              className="btn btn-install"
              onClick={onOpenUi}
            >
              Open
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-install"
            onClick={onLogs}
          >
            Logs
          </button>
          {!svc.installed ? (
            <button
              type="button"
              className="btn btn-primary svc-hub-btn-pri"
              disabled={svc.available === false}
              title={
                svc.available === false
                  ? (svc.notes ?? "Not available on this platform")
                  : undefined
              }
              onClick={onPrimary}
            >
              Install
            </button>
          ) : (
            <button
              type="button"
              className={`btn ${
                action === "Active"
                  ? "svc-hub-btn-on"
                  : action === "Start"
                    ? ""
                    : "btn-install"
              }`}
              disabled={busy || svc.available === false}
              title={
                svc.available === false
                  ? (svc.notes ?? "Not available on this platform")
                  : action === "Active"
                    ? "Stop service"
                    : undefined
              }
              onClick={onPrimary}
            >
              {busy ? (running ? "Stopping…" : "Starting…") : action}
            </button>
          )}
          <button
            type="button"
            className="btn btn-install svc-hub-expand"
            aria-expanded={expanded}
            aria-label={expanded ? "Hide versions" : "Show versions"}
            onClick={onToggleExpand}
          >
            {expanded ? "▴" : "▾"}
          </button>
        </div>
      </div>
      {svc.id === "reverb" ? (
        <div className="svc-hub-reverb">
          <ReverbSitePicker onChanged={onRefresh} />
        </div>
      ) : null}
      {svc.notes && svc.available !== false && expanded ? (
        <div className="muted svc-hub-notes">{svc.notes}</div>
      ) : null}
      {expanded ? (
        <div className="svc-hub-detail">
          <ServiceBlock id={svc.id} meta={meta} />
        </div>
      ) : null}
    </div>
  );
}

function ServiceInstallOnlyRow({
  id,
  meta,
  expanded,
  onToggleExpand,
}: {
  id: string;
  meta?: PackageInfo;
  expanded: boolean;
  onToggleExpand: () => void;
}) {
  return (
    <div
      className={`svc-hub-row ${expanded ? "expanded" : ""}`}
      data-testid={`service-row-${id}`}
    >
      <div className="svc-hub-row-main">
        <div className="svc-hub-nm">
          <ServiceIcon id={id} />
          <div>
            <div className="svc-hub-nm-t">{meta?.name ?? id}</div>
            <div className="svc-hub-nm-d">
              {serviceRoleLabel(id, meta)}
            </div>
          </div>
        </div>
        <div className="svc-hub-st m">
          <span className="dot off" />
          Not installed
        </div>
        <div className="svc-hub-sz" />
        <div className="svc-hub-act">
          <button
            type="button"
            className="btn btn-primary svc-hub-btn-pri"
            onClick={onToggleExpand}
          >
            Install
          </button>
        </div>
      </div>
      {expanded ? (
        <div className="svc-hub-detail">
          <ServiceBlock id={id} meta={meta} />
        </div>
      ) : null}
    </div>
  );
}

function ReverbSitePicker({ onChanged }: { onChanged: () => void }) {
  const [sites, setSites] = useState<SiteRecord[]>([]);
  const [value, setValue] = useState("");
  useEffect(() => {
    void client
      .getSites()
      .then(setSites)
      .catch(() => {});
  }, []);
  const laravel = sites.filter(
    (s) =>
      (s.framework ?? "") === "laravel" || (s.framework ?? "") === "statamic",
  );
  return (
    <label className="field" style={{ marginTop: 4 }}>
      <span className="muted" style={{ fontSize: 12 }}>
        Laravel site (needs <code>laravel/reverb</code>)
      </span>
      <select
        className="native"
        aria-label="Reverb site"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          void client.setReverbSite(e.target.value || null).then(onChanged);
        }}
      >
        <option value="">Auto-detect</option>
        {laravel.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function ServiceBlock({ id, meta }: { id: string; meta?: PackageInfo }) {
  const pkg = usePackageVersions(id);
  const [localError, setLocalError] = useState<string | null>(null);
  const installReady = meta?.installReady ?? true;
  return (
    <div>
      {meta && !meta.installReady ? (
        <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
          Version list only — install not enabled for this package yet.
        </div>
      ) : null}
      {pkg.error || localError ? (
        <div className="error-banner">{pkg.error ?? localError}</div>
      ) : null}
      {pkg.loading && pkg.versions.length === 0 ? (
        <div className="loading">Loading versions…</div>
      ) : pkg.error && pkg.versions.length === 0 ? null : (
        <>
          {pkg.refreshing ? (
            <div className="loading">Refreshing version list…</div>
          ) : null}
          <VersionTable
            versions={pkg.versions}
            installed={pkg.installed}
            busyKey={pkg.busyKey}
            progress={pkg.progress}
            installReady={installReady}
            onInstall={(version) => {
              setLocalError(null);
              void pkg.install(version);
            }}
            onUninstall={pkg.uninstall}
            onUnavailable={(message) => setLocalError(message)}
          />
        </>
      )}
    </div>
  );
}
