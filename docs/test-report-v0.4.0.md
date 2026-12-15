# DevStack v0.4.0 — UI redesign + WP Admin auto-login

Date: 2026-12-15  
Feature PR: https://github.com/markode/devstack/pull/35 (squash-merged as `95e2240`)  
Release branch: `cursor/release-v040-b197`

## Goal

Ship a clearer desktop shell (Sites / Services / Mailpit / Settings) matching the
approved mockups, plus secure one-click WordPress admin auto-login for local
WP/Woo sites — without leaving a permanent backdoor or syncing the helper plugin
to hosting.

## UI (v0.4 shell)

| Area | Change |
|------|--------|
| Nav rail | Four destinations: Sites, Services, Mailpit, Settings |
| Sites | Master-detail list + Overview / Database / Tools / Logs |
| Add Site | Two-step wizard (Starter → Setup) |
| Services | Services & Runtimes hub with snapshot hydrate + skeletons |
| Settings | Legacy sidebar destinations under `#/settings/…` |
| Speed | Sites/Services paint from local snapshots; optimistic Start/Stop |

### Snapshot timing (local, 12 sites lite)

| Metric | Result |
|--------|--------|
| Serialize | ~0.06 ms |
| Parse | ~0.03 ms |
| Payload | ~3.1 KB |

Measured with `node scripts/measure-ui-perf.mjs`.

## WP Admin auto-login

| Requirement | Implementation |
|-------------|----------------|
| Per-site toggle | Tools tab · **Auto-login as admin** (default on for new WP sites) |
| Admin picker | Shown when WP-CLI lists more than one administrator |
| Header WP Admin | Mints URL via `mint_wp_auto_login_url` when enabled |
| Security | Data-dir tokens (60s, single-use) + loopback-only mu-plugin |
| Cleanup | Toggle off deletes `devstack-auto-login.php` |
| Sync safety | Excluded from hosting sync/SFTP, tar archives (backup/clone/template) |
| Ports / TLS | Uses `canonical_site_url` (HTTP/HTTPS + remapped ports) |

### Auto-login test results

| Suite | Result | Notes |
|-------|--------|-------|
| Rust `wp_auto_login` (3) | **PASS** | Plugin source, mint without password, exclude patterns |
| Vitest SiteDetailPanel | **PASS** | WP Admin mints token URL; Tools toggle visible |
| Playwright `e2e/wp-auto-login.spec.ts` | **PASS** | Create WP → WP Admin → lands on wp-admin logged in |
| WordPress smoke (CI) | _(see CI table)_ | Mint + curl follow to `/wp-admin` with auth cookie |

## Screenshots (real app shell fixtures)

App shell captures (Playwright fixtures + production CSS):

- `docs/screenshots-v0.4.0/app-sites-overview.png`
- `docs/screenshots-v0.4.0/app-add-site-wizard.png`
- `docs/screenshots-v0.4.0/app-services-hub.png`
- `docs/screenshots-v0.4.0/app-site-tab-database.png`
- `docs/screenshots-v0.4.0/app-site-tab-tools.png`
- `docs/screenshots-v0.4.0/app-site-tab-logs.png`

Approved mockups: `docs/screenshots-v0.4.0/mockups/`.

## Local automated coverage

| Suite | Result |
|-------|--------|
| `cargo test --lib` | **201 passed** (includes `wp_auto_login`) |
| `vitest run` | **109 passed** |
| Playwright nav + auto-login | **3 passed** |

## CI results

### Feature squash (`95e2240` on `main`)

| Check | Result | Notes |
|-------|--------|-------|
| macOS / Windows | failed then fixed in #36 | Frontend `tsc` mock typing + auto-login smoke assert false-positive (`"logged in"`) |

### Release PR #36 @ `6e7289c` (arm64 `macos-latest` + Windows)

| Check | Result | Run |
|-------|--------|-----|
| macOS smoke (arm64) | **PASS** (38m57s) | [49607323766](https://github.com/markode/devstack/actions/runs/49607323766) |
| Windows HTTPS smoke | **PASS** (44m54s) | [49607323440](https://github.com/markode/devstack/actions/runs/49607323440) |

WordPress smoke on both platforms logged `WP auto-login OK (logged into wp-admin)`.

PR #35 was squash-merged with subject
`feat(ui): v0.4 Sites, Services, Mailpit, Settings + WP auto-login`
(no branch-name residue in main history).

## Release assets

| Asset | Notes |
|-------|-------|
| `DevStack_0.4.0_aarch64.dmg` | macOS arm64 |
| `DevStack_0.4.0_x64.dmg` | macOS x64 |
| `DevStack_0.4.0_x64-setup.exe` | Windows NSIS |
| `DevStack_0.4.0_x64_en-US.msi` | Windows MSI |
