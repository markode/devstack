# DevStack v0.3.9 — isolate sites from MAMP PRO / WAMP

Date: 2026-12-11  
Branch: `cursor/isolate-devstack-sites-b3cd`  
PR: https://github.com/markode/devstack/pull/34

## Goal

Stop DevStack from defaulting to / auto-parking / deleting folders under
`~/Sites` (MAMP PRO on macOS) or WAMP `www`. Give DevStack its own dedicated
sites root and hard backend guardrails on disk deletion.

## Root cause (v0.3.8 and earlier)

1. `default_sites_root()` returned `~/Sites` — the same folder MAMP PRO uses.
2. `SitesSettings::default()` auto-parked that path with watch enabled, so
   launch scanned and imported every MAMP site as a DevStack site.
3. `delete_site_with_options` honored `deleteFolder` with **no path checks**,
   so “Delete site folder from disk” / bulk delete could wipe MAMP PRO projects.

## Fixes in 0.3.9

| Area | Change |
|------|--------|
| Default sites root | `~/devstack_sites` (macOS/Linux) · `%USERPROFILE%\devstack_sites` (Windows) |
| Parked dirs | Empty by default — never auto-park `~/Sites`, MAMP htdocs, or WAMP `www` |
| Migration | On load, strip legacy `~/Sites` / MAMP / WAMP from `parked_dirs` without touching disk |
| Single delete | Disk delete opt-in (unchecked); UI disables it for external paths; backend refuses outside `devstack_sites` |
| Delete all sites | New centered modal; lists exact paths when disk delete enabled; backend same gates |
| Symlink / escape | Refuse folder deletes whose resolved target leaves `devstack_sites` |
| Windows path compare | `path_is_within` uses forward-slash keys (fixes false “external” on Windows) |

## CI results (PR #34 @ `fc82ace`)

| Check | Result | Run |
|-------|--------|-----|
| macOS smoke | **PASS** (29m41s) | [48801697087](https://github.com/markode/devstack/actions/runs/48801697087) |
| Windows HTTPS smoke | **PASS** (31m34s) | [48801697063](https://github.com/markode/devstack/actions/runs/48801697063) |

Prior head `5879f92` failed Windows cargo tests on path-separator mix (`/` vs `\`);
fixed in `fc82ace` before merge.

## Automated coverage

- Rust: `default_sites_root` name, managed vs `~/Sites` / MAMP / WAMP, symlink
  escape, migrate parked dirs, single + delete-all refuse external folders
- Frontend: `sitesPath` helpers, DeleteSiteModal disables external disk delete,
  DeleteAllSitesModal opt-in + path lists, centered portal

## Release assets

| Asset | Notes |
|-------|-------|
| `DevStack_0.3.9_aarch64.dmg` | macOS arm64 |
| `DevStack_0.3.9_x64.dmg` | macOS x64 |
| `DevStack_0.3.9_x64-setup.exe` | Windows NSIS |
| `DevStack_0.3.9_x64_en-US.msi` | Windows MSI |
