/** Pure helpers for the Services & Runtimes hub (snapshot + row meta). */

import type {
  InstalledPackage,
  ManagedServiceStatus,
  PackageInfo,
  PackageVersion,
} from "../types";

export const SERVICES_SNAPSHOT_KEY = "devstack.servicesSnapshot.v1";

export type ServicesSnapshot = {
  v: 1;
  savedAt: number;
  services: ManagedServiceStatus[];
  packages: PackageInfo[];
};

function snapshotStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function writeServicesSnapshot(
  services: ManagedServiceStatus[],
  packages: PackageInfo[],
): void {
  const storage = snapshotStorage();
  if (!storage) return;
  try {
    const snap: ServicesSnapshot = {
      v: 1,
      savedAt: Date.now(),
      services,
      packages,
    };
    storage.setItem(SERVICES_SNAPSHOT_KEY, JSON.stringify(snap));
  } catch {
    // Quota / private mode — snapshot is purely an optimisation.
  }
}

export function readServicesSnapshot(): ServicesSnapshot | null {
  const storage = snapshotStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(SERVICES_SNAPSHOT_KEY);
    if (!raw) return null;
    const snap = JSON.parse(raw) as Partial<ServicesSnapshot>;
    if (snap.v !== 1 || !Array.isArray(snap.services)) return null;
    return {
      v: 1,
      savedAt: Number(snap.savedAt) || 0,
      services: snap.services,
      packages: Array.isArray(snap.packages) ? snap.packages : [],
    };
  } catch {
    return null;
  }
}

/** Short role line under the service name. */
export function serviceRoleLabel(
  id: string,
  meta?: PackageInfo | null,
): string {
  const roles: Record<string, string> = {
    php: "PHP runtime",
    node: "Runtime for React, Vite, Next.js",
    nginx: "Web server",
    apache: "Web server",
    mysql: "Database",
    mariadb: "Database",
    mongodb: "Database",
    postgresql: "Database",
    redis: "Cache",
    memcached: "Cache",
    mailpit: "Local email inbox",
    phpmyadmin: "Database UI",
    meilisearch: "Search",
    typesense: "Search",
    minio: "Object storage",
    reverb: "WebSockets",
  };
  if (roles[id]) return roles[id];
  return meta?.description?.split(".")[0] ?? "Service";
}

/** Status column text for a managed service row. */
export function serviceStatusLabel(
  svc: ManagedServiceStatus,
  optimisticRunning?: boolean | null,
): string {
  if (svc.available === false) {
    return svc.notes ?? "Unavailable on this platform";
  }
  const running = optimisticRunning ?? svc.running;
  if (!svc.installed) return "Not installed";
  if (running) {
    const port = displayPort(svc);
    return port != null ? `Installed · Port ${port}` : "Installed · Running";
  }
  return "Installed · Stopped";
}

/** Prefer UI / HTTP-ish ports for the status line (e.g. Mailpit 8025). */
function displayPort(svc: ManagedServiceStatus): number | null {
  const filtered = svc.ports.filter((p) => p !== 80 && p !== 443);
  if (filtered.length === 0) return null;
  if (svc.id === "mailpit" && filtered.length >= 2) return filtered[1]!;
  if (svc.id === "minio" && filtered.length >= 2) return filtered[1]!;
  return filtered[0] ?? null;
}

/**
 * Right-side meta: ports only. Never invent disk sizes — API has none today.
 */
export function serviceMetaLabel(
  svc: Pick<ManagedServiceStatus, "id" | "ports">,
  sizeBytes?: number | null,
): string {
  const ports = svc.ports.filter((p) => p !== 80 && p !== 443);
  const portPart =
    ports.length === 0
      ? ""
      : svc.id === "minio" && ports.length >= 2
        ? `API ${ports[0]} · console ${ports[1]}`
        : ports.length === 1
          ? `Port ${ports[0]}`
          : ports.map((p) => `Port ${p}`).join(" · ");
  if (sizeBytes != null && Number.isFinite(sizeBytes) && sizeBytes > 0) {
    const size = formatCompactBytes(sizeBytes);
    return portPart ? `${portPart} · ${size}` : size;
  }
  return portPart;
}

export function formatCompactBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export type PrimaryServiceAction = "Install" | "Start" | "Active" | "Stop" | "Unavailable";

export function primaryServiceAction(
  svc: ManagedServiceStatus,
  opts?: { optimisticRunning?: boolean | null; busy?: boolean },
): PrimaryServiceAction {
  if (svc.available === false) return "Unavailable";
  if (!svc.installed) return "Install";
  const running = opts?.optimisticRunning ?? svc.running;
  if (opts?.busy) return running ? "Stop" : "Start";
  return running ? "Active" : "Start";
}

export type IsolatedPortPill = { id: string; label: string; port: number };

/** Port pills for the Isolated ports panel — never claim 80/443. */
export function isolatedPortPills(
  services: ManagedServiceStatus[],
): IsolatedPortPill[] {
  const pills: IsolatedPortPill[] = [];
  for (const svc of services) {
    if (!svc.installed && !svc.running) continue;
    const ports = svc.ports.filter((p) => p !== 80 && p !== 443);
    for (const port of ports) {
      const name =
        svc.id === "minio" && port === ports[1]
          ? `${svc.name} console`
          : svc.name;
      pills.push({ id: `${svc.id}:${port}`, label: `${name} ${port}`, port });
    }
  }
  return pills;
}

export type RuntimeChip = {
  key: string;
  label: string;
  installed: boolean;
  version: string;
};

/**
 * Version chips for PHP / Node rows: installed first, then a few catalog
 * channels that are not yet installed (matching the mockup mix).
 */
export function runtimeVersionChips(
  packageId: "php" | "node",
  installed: InstalledPackage[],
  versions: PackageVersion[],
  limit = 4,
): RuntimeChip[] {
  const installedKeys = new Set(
    installed.flatMap((i) =>
      [i.channel, i.version].filter(Boolean).map(String),
    ),
  );
  const chips: RuntimeChip[] = [];

  for (const i of installed) {
    const channel = i.channel || i.version;
    const short = channel.includes(".")
      ? channel.split(".").slice(0, 2).join(".")
      : channel;
    const prefix = packageId === "php" ? "PHP" : "Node.js";
    chips.push({
      key: `inst:${i.version}`,
      label: `${prefix} ${short}`,
      installed: true,
      version: i.version,
    });
  }

  for (const v of versions) {
    if (chips.length >= limit) break;
    if (installedKeys.has(v.version) || installedKeys.has(v.channel)) continue;
    const prefix = packageId === "php" ? "PHP" : "Node.js";
    chips.push({
      key: `avail:${v.version}`,
      label: `${prefix} ${v.channel || v.version}`,
      installed: false,
      version: v.version,
    });
  }

  return chips.slice(0, limit);
}

export function runtimeInstalledSummary(
  installedCount: number,
  catalogCount: number,
): string {
  if (catalogCount <= 0) {
    return installedCount === 0
      ? "Not installed"
      : `${installedCount} version${installedCount === 1 ? "" : "s"} installed`;
  }
  return `${installedCount} of ${catalogCount} versions installed`;
}

/** Icon tone class for the hub row glyph. */
export function serviceIconTone(id: string): string {
  const map: Record<string, string> = {
    php: "php",
    node: "node",
    nginx: "nginx",
    apache: "apache",
    mysql: "db",
    mariadb: "db",
    mongodb: "db",
    postgresql: "db",
    redis: "redis",
    memcached: "redis",
    mailpit: "mail",
    phpmyadmin: "db",
    meilisearch: "search",
    typesense: "search",
    minio: "db",
    reverb: "bolt",
  };
  return map[id] ?? "default";
}
