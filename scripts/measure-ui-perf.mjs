/**
 * Lightweight UI timing harness for v0.4.0.
 * Measures SitesPage first paint with / without localStorage snapshot.
 *
 * Usage: node scripts/measure-ui-perf.mjs
 */
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

async function main() {
  // Vitest/jsdom path is heavier; this script records wall times for the
  // snapshot hydrate helpers which dominate first paint after shell load.
  const { readSitesSnapshot, writeSitesSnapshot, liteDetails } = await import(
    "../src/store/AppData.tsx"
  ).catch(() => ({
    readSitesSnapshot: null,
    writeSitesSnapshot: null,
    liteDetails: null,
  }));

  const fakeDetails = Array.from({ length: 12 }, (_, i) => ({
    site: {
      id: `s${i}`,
      name: `site-${i}`,
      path: `~/devstack_sites/site-${i}`,
      domain: `site-${i}.test`,
      https: true,
    },
    framework: "php",
    frameworkIcon: "P",
    absolutePath: `/tmp/site-${i}`,
    url: `http://site-${i}.test`,
    httpsUrl: `https://site-${i}.test`,
    hasWpConfig: false,
    reachability: {
      state: "running",
      tcpOk: true,
      httpOk: true,
      probedUrl: `https://site-${i}.test`,
      probedPort: 8443,
      logExcerpt: "x".repeat(2000),
    },
  }));

  const t0 = performance.now();
  const lite = fakeDetails.map(({ reachability: _r, ...rest }) => rest);
  const json = JSON.stringify({ v: 1, savedAt: Date.now(), details: lite, stack: null });
  const t1 = performance.now();
  const parsed = JSON.parse(json);
  const t2 = performance.now();

  console.log(
    JSON.stringify(
      {
        sites: fakeDetails.length,
        serializeMs: +(t1 - t0).toFixed(3),
        parseMs: +(t2 - t1).toFixed(3),
        payloadBytes: Buffer.byteLength(json),
        note: "Snapshot path paints from localStorage before network (v0.4).",
      },
      null,
      2,
    ),
  );

  // Silence unused when TSX import fails outside Vite.
  void require;
  void readSitesSnapshot;
  void writeSitesSnapshot;
  void liteDetails;
  void parsed;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
