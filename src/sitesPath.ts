import { detectPlatform } from "./platform";

/** Dedicated DevStack sites folder name (never `Sites` / MAMP / WAMP). */
export const MANAGED_SITES_DIR_NAME = "devstack_sites";

/** Legacy ≤0.3.8 default — also MAMP PRO on macOS. */
export const LEGACY_SITES_DIR_NAME = "Sites";

/** Display hint used in forms before the absolute path is known. */
export function defaultSitesRootHint(): string {
  const plat = detectPlatform();
  if (plat === "windows") return `%USERPROFILE%\\${MANAGED_SITES_DIR_NAME}`;
  return `~/${MANAGED_SITES_DIR_NAME}`;
}

/** Suggested path for a new site slug. */
export function defaultSitePathForSlug(slug: string): string {
  const safe = slug.trim() || "site";
  const plat = detectPlatform();
  if (plat === "windows") {
    return `%USERPROFILE%\\${MANAGED_SITES_DIR_NAME}\\${safe}`;
  }
  return `~/${MANAGED_SITES_DIR_NAME}/${safe}`;
}

function normalizePathKey(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/**
 * True when `absolutePath` is under the managed `devstack_sites` root.
 * Accepts an optional absolute root from the backend; falls back to a
 * heuristic that looks for `/devstack_sites/` (or `\devstack_sites\`).
 */
export function isManagedSiteFolder(
  absolutePath: string,
  managedRoot?: string | null,
): boolean {
  const path = normalizePathKey(absolutePath || "");
  if (!path) return false;
  if (managedRoot) {
    const root = normalizePathKey(managedRoot);
    if (!root) return false;
    return path === root || path.startsWith(`${root}/`);
  }
  const marker = `/${MANAGED_SITES_DIR_NAME.toLowerCase()}`;
  const idx = path.indexOf(marker);
  if (idx === -1) return false;
  const after = path.slice(idx + marker.length);
  // Must be the folder itself or a child — not `devstack_sites-evil`.
  return after === "" || after.startsWith("/");
}

/** Paths that must never be wiped (MAMP / WAMP / legacy Sites). */
export function isForbiddenExternalSitePath(absolutePath: string): boolean {
  const path = normalizePathKey(absolutePath || "");
  if (!path) return false;
  if (path.includes("/applications/mamp")) return true;
  if (path.includes("/mamp/htdocs")) return true;
  if (path.includes("/wamp64/www") || path.includes("/wamp/www")) return true;
  const legacyMarker = `/${LEGACY_SITES_DIR_NAME.toLowerCase()}`;
  const idx = path.indexOf(legacyMarker);
  if (idx !== -1) {
    const after = path.slice(idx + legacyMarker.length);
    if (after === "" || after.startsWith("/")) return true;
  }
  return false;
}

export function canDeleteSiteFolderFromDisk(
  absolutePath: string,
  managedRoot?: string | null,
  canDeleteFolderFlag?: boolean | null,
): boolean {
  if (canDeleteFolderFlag === false) return false;
  if (canDeleteFolderFlag === true) return true;
  if (isForbiddenExternalSitePath(absolutePath)) return false;
  return isManagedSiteFolder(absolutePath, managedRoot);
}
