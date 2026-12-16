# DevStack v0.4.1 — macOS Start / PHP / UI fixes

## Summary

Hotfix release after Marcins v0.4.0 Mac mini M4 (macOS 26, arm64) report.
Root causes were confirmed from his logs and package tree; fixes are in this
branch. Full macOS/Windows stack verification runs in CI after merge packages
are republished.

## Root causes

| Symptom | Cause |
| --- | --- |
| `Nginx exited… invalid log level "Support/DevStack/logs/nginx/error.log"` | Main `nginx.conf` wrote `error_log`, `pid`, `include`, and temp paths **unquoted**. Paths under `~/Library/Application Support/…` contain spaces; nginx treated `Support/…` as the log level. Site vhosts already quoted paths. |
| `failed to initialize database datadir (install-db / initialize-insecure)` + empty `databases/mariadb/data` | Homebrew `mariadb-install-db` is a shell script that **unquotes `$basedir` / `$ldata`** in several places. Package basedir is under `Application Support` → script fails. Fallback `--initialize-insecure` is MySQL-only (MariaDB rejects it). |
| `Apache failed to start` / sites Error | Cascading from nginx + DB start failure (`last_start_error`), not a separate Apache path bug. Ports 80/443 already remapped correctly. |
| Only PHP 8.4.27 installable on macOS | `packages-macos-v1` manifest listed a single PHP tarball; `list_versions` refused to merge other channels while the manifest was non-empty. |
| OPcache off / no php.ini on php-fpm | macOS `start_php_fpm` passed only `-y conf --nodaemonize` (no `-c` / `PHPRC`). Brew PHP ships `opcache.so` separately; generated `php.ini` had `opcache.enable=1` but no `zend_extension=…/opcache.so`. |
| Cramped Services chips / broken Add Site form | Runtime chips sat in a narrow column; Add Site used global `.field` styles (`label` stayed `display:inline`) so labels and inputs detached. Default window 980×680 was too small. |

## Fixes

1. **nginx** — always quote path directives in the main conf (including `include "…/*.conf"`). Unit test with a data root containing spaces.
2. **MariaDB** — bootstrap via `mariadbd --bootstrap` + share SQL (no shell script). Keep install-db / initialize-insecure as fallbacks with clearer errors. Packaging rewrites hardcoded Cellar `basedir` in the script.
3. **PHP-FPM** — write managed `php.ini`, pass `-c` + `PHPRC`. On macOS/Linux load absolute `zend_extension="…/opcache.so"` when present.
4. **PHP catalog** — merge manifest + static-php.dev by **channel** (brew wins); build script packs `php@8.5`…`php@8.1`. Windows NTS list skips builds without download URLs and prioritizes 8.1–8.5.
5. **Legacy sites** — records under `~/Sites` / parked external paths are kept; missing folders surface as **warning**, never break stack start; delete still refuses anything outside `~/devstack_sites`.
6. **UI** — default window 1280×820 (min 1024×680); Services runtime row chips wrap horizontally; Add Site form is label-above-field grid; wizard no longer shows sticky stack errors over Create Site.

## Old / parked sites handling

- Site records pointing at `/Users/…/Sites/…` with `parked:true` stay in the list.
- `migrate_parked_dirs` strips `~/Sites` from **parked_dirs settings** only (does not delete folders or site rows).
- `can_delete_folder` is false outside `devstack_sites` — Delete never removes `~/Sites`.
- Missing document roots → reachability **warning** (“Folder missing (outside DevStack sites root — not deleted)”).
- Vhosts are still written; nginx/Apache start is not gated on those folders existing.

## Publishing required (manual)

Do **not** publish from this agent. After merge to `main`:

1. Ensure workflow `packages-macos` runs (push to `scripts/macos/**` or dispatch).
2. Confirm release tag **`packages-macos-v1`** gains assets:
   - `php-8.1.*-macos-aarch64.tar.gz`
   - `php-8.2.*-macos-aarch64.tar.gz`
   - `php-8.3.*-macos-aarch64.tar.gz`
   - `php-8.4.*-macos-aarch64.tar.gz`
   - `php-8.5.*-macos-aarch64.tar.gz` (if brew formula available)
   - updated `mariadb-*-macos-aarch64.tar.gz` (install-db basedir rewrite)
   - refreshed `manifest.json` / `SHA256SUMS`
3. App code already points at
   `https://github.com/markode/devstack/releases/download/packages-macos-v1/manifest.json`
   — no URL bump needed once assets are uploaded with `--clobber`.
4. Until those PHP assets exist, Settings/Services still list extra channels via **static-php.dev** companions (cli+fpm only). Prefer the brew packages for mysqli + opcache.so.

## Verification (this branch)

| Check | Result |
| --- | --- |
| Vitest (frontend) | pass (109) |
| `render_stack_quotes_paths_with_spaces` | pass |
| `unix_ini_loads_opcache_so_with_absolute_path` | pass |
| site_paths / delete refuses `~/Sites` | pass |
| Playwright fixtures v0.4.1 (Sites / Services / Add Site) | see `docs/screenshots-v0.4.1/` |
| macOS arm64 smoke + Windows HTTPS smoke | CI on PR |
| Live Mac mini retest (Start, MariaDB init, OPcache, multi-PHP) | **manual after packages republish** |

## Screenshots

- `docs/screenshots-v0.4.1/app-sites-overview.png`
- `docs/screenshots-v0.4.1/app-services-hub.png`
- `docs/screenshots-v0.4.1/app-add-site-wizard.png`
- `docs/screenshots-v0.4.1/app-add-site-wizard-min.png` (1024×680)

## Ports

Unchanged: DevStack never binds 80/443; remaps to 8080/8443 (Nginx) and 8088/8444 (Apache) when busy.
