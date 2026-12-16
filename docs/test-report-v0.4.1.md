# DevStack v0.4.1 — macOS Start / PHP / UI fixes

## Summary

Hotfix after the v0.4.0 Mac mini M4 report. Verified on Linux with a data root
containing a space, in the real Tauri window, and in CI on macOS arm64 and
Windows with a data root named `Application Support`.

## Root causes

| Symptom | Cause |
| --- | --- |
| nginx `invalid log level "Support/…"` | Main `nginx.conf` wrote path directives unquoted. A space in `Application Support` split the `error_log` argument. |
| MariaDB datadir empty | Homebrew `mariadb-install-db` unquotes `$basedir` / `$ldata`. `--initialize-insecure` is MySQL-only. |
| Apache / site Error banners | Cascaded from nginx + DB start failure. |
| Only PHP 8.4 installable | `packages-macos-v1` listed one PHP tarball, and the catalog refused to merge other channels while that manifest was non-empty. |
| static-php `common` fallback | Those builds ship `mysqlnd` / `pdo_mysql` but **not mysqli**. DevStack now uses static-php **bulk** (mysqli + OPcache) and refuses an install that lacks either. |
| php-fpm ignored php.ini / OPcache | FPM started without `-c` / `PHPRC`. Brew PHP loads `opcache.so` only via `zend_extension`. |
| Apache `Primary script unknown` on a spaced docroot | `proxy_fcgi` truncated `SCRIPT_FILENAME` at the space. Unix FPM also used a socket path containing that space, which Apache cannot parse. |
| Linux MariaDB picked a plugin tarball | `mariadb-plugin-*-linux-systemd-*.tar.gz` scored as a server archive. |
| Second PHP never installed in smoke | `pick_version()` returns the already-installed build, so the “second version” path installed nothing. |
| Cramped Services / Add Site / small window | Grid CSS collapsed the runtime row; Add Site labels used inline `.field`; default window was 980×680. |

## Fixes

1. Quote nginx main-conf paths, including `fastcgi_pass` when the value contains a space.
2. Bootstrap MariaDB with `mariadbd --bootstrap` and the share SQL files. Keep install-db as a fallback. Rewrite the packaged install-db `basedir`.
3. Start php-fpm with `-c` and `PHPRC`. Write absolute `zend_extension` for `opcache.so` when the module is a shared library.
4. Merge the PHP catalog by channel. Prefer packages-macos brew trees; fill missing channels from static-php **bulk** (cli+fpm). After extract, require mysqli, OPcache, and php-fpm.
5. When the data root contains a space, listen for php-fpm on `127.0.0.1` instead of a unix socket. Rebuild Apache `SCRIPT_FILENAME` from `DOCUMENT_ROOT` + `SCRIPT_NAME`.
6. Ignore MariaDB plugin/connector archives when choosing a Linux server tarball.
7. Smoke installs a second PHP channel from the catalog, not from `pick_version()`.
8. Window 1280×820 (min 1024×680). Services chips wrap in the wide column. Add Site labels sit above fields. The wizard footer stays outside the scroll area.
9. Legacy `~/Sites` records stay listed. A missing folder is a warning. Delete still refuses anything outside `~/devstack_sites`.

## Old / parked sites

- Records under `~/Sites` with `parked: true` stay in the list. Folders are not moved or deleted.
- `migrate_parked_dirs` only drops `~/Sites` from parked-dir settings.
- `can_delete_folder` is false outside `devstack_sites`.
- A missing document root is reachability **warning**, and does not fail stack start.

## Linux verification (this VM, data root with a space)

| Check | Result |
| --- | --- |
| MariaDB init | `databases/mariadb/data` populated (`ibdata1`, `mysql` via bootstrap). `mariadbd` ready on 3308. |
| nginx | Quoted `error_log` / `pid` / `include`. `SMOKE PASS` HTTP 200 and HTTPS 200 for `smoke.test` (`DevStack OK 8.5.8`). |
| Apache + WordPress | After the SCRIPT_FILENAME fix, `https://demo.test:8444/` and `/wp-login.php` returned 200. |
| PHP 8.4.23 and 8.5.8 | Both installed from static-php bulk. `php -m`: mysqli + Zend OPcache. |
| wp-admin (OPcache on, Linux, not macOS) | Authenticated `/wp-admin/` HTTP 200. Cold **192 ms**, warm **43–49 ms**. |
| Real app window | Tauri window **1280×820**. Sites, Services, Settings → PHP, Add Site captured. |
| Settings → PHP | Lists 8.5.8, 8.4.23, 8.3.32, 8.2.32, 8.1.34 (and 8.0.30). |
| Add Site | Labels above fields. At 1280×820 the form fits. At 1024×680 the form scrolls; the footer stays below the fields and does not cover them. |
| Ports | 80/443 busy on this desktop; UI showed DevStack using 8080/8443 and 8088/8444. |

macOS OPcache wp-admin timing was **not** measured here (no Mac). First macOS CI run on this branch did load `zend opcache` for the then-published PHP 8.4.27 package, with a data dir that had **no** space.

## CI (PR #37)

### Commit `ce7dddf` (path-with-space smoke)

| Check | Result |
| --- | --- |
| macOS smoke, arm64 | success — https://github.com/markode/devstack/actions/runs/49851947000 |
| Windows HTTPS smoke | success — https://github.com/markode/devstack/actions/runs/49851946996 |
| packages-macos build | cancelled before any step: hosted macOS runner was not acquired. Publish skipped on the PR. |

### Commit `d35b3ab` (pre-merge gate)

| Check | Result |
| --- | --- |
| macOS smoke, arm64 | success — https://github.com/markode/devstack/actions/runs/49862537449 |
| Windows HTTPS smoke | success — https://github.com/markode/devstack/actions/runs/49862537650 |

macOS smoke data root: `/Users/runner/work/_temp/Application Support/devstack-e2e`.
Windows smoke data root: `D:\a\_temp/Application Support/devstack-e2e`.

Merged as `6709d45b136aec65f93189815d739b74a907bc93` (PR #37 → `main`).

## Tag `v0.4.1` CI + Release

| Check | Result |
| --- | --- |
| Release | success — https://github.com/markode/devstack/actions/runs/49878318679 |
| macOS smoke (tag) | success — https://github.com/markode/devstack/actions/runs/49878318613 |
| Windows HTTPS smoke (tag) | success — https://github.com/markode/devstack/actions/runs/49878318644 |

Release: https://github.com/markode/devstack/releases/tag/v0.4.1

Assets:

- `DevStack_0.4.1_aarch64.dmg`
- `DevStack_0.4.1_x64.dmg`
- `DevStack_0.4.1_x64-setup.exe`
- `DevStack_0.4.1_x64_en-US.msi`

(First tag push missed the aarch64 DMG when the macOS runner was held by `packages-macos`; tag was re-pushed after that job finished.)

## `packages-macos-v1` (post-merge)

Publish run: success — https://github.com/markode/devstack/actions/runs/49870217872

Release: https://github.com/markode/devstack/releases/tag/packages-macos-v1

PHP rows in `manifest.json` (macos / aarch64):

| Channel | Version |
| --- | --- |
| 8.1 | 8.1.34 |
| 8.2 | 8.2.36 |
| 8.3 | 8.3.37 |
| 8.4 | 8.4.28 |
| 8.5 | 8.5.13 |

Also refreshed: `mariadb-13.1.2`, `httpd-2.4.72`, `nginx-1.28.0`, `memcached-1.6.47`, `redis-8.12.2`, plus `manifest.json` and `SHA256SUMS`.

Fallback unchanged: if a brew channel is missing, Settings can still install 8.1–8.5 from static-php **bulk** (mysqli + OPcache + php-fpm).

Details: `docs/packages-macos-republish.md`.

## Screenshots

Real app (Linux):

- `docs/screenshots-v0.4.1/app-sites-real.png`
- `docs/screenshots-v0.4.1/app-services-real.png`
- `docs/screenshots-v0.4.1/app-settings-php-real.png`
- `docs/screenshots-v0.4.1/app-add-site-real.png`
- `docs/screenshots-v0.4.1/app-add-site-min-real.png`

Fixture captures from the first commit remain in the same folder.

## Still manual

- Retest Start on the Mac mini after this build, with `~/Library/Application Support/DevStack`.
- Measure wp-admin on macOS with OPcache (CI confirmed Zend OPcache loaded; Windows smoke reached wp-admin).
