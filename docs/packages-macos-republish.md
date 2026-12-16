# Republishing `packages-macos-v1` (required for v0.4.1 PHP)

After merging the v0.4.1 branch to `main`, publish updated macOS package
assets. The app reads:

`https://github.com/markode/devstack/releases/download/packages-macos-v1/manifest.json`

No code URL change is required — upload with `--clobber` onto the same tag.

## Trigger

- Automatic: push to `main` touching `scripts/macos/**` or
  `.github/workflows/packages-macos.yml`
- Manual: Actions → **packages-macos** → Run workflow

## Expected assets (arm64)

At minimum:

| Asset | Notes |
| --- | --- |
| `php-8.1.*-macos-aarch64.tar.gz` | brew `php@8.1`, mysqli + php-fpm + `lib/php/*/opcache.so` |
| `php-8.2.*-macos-aarch64.tar.gz` | brew `php@8.2` |
| `php-8.3.*-macos-aarch64.tar.gz` | brew `php@8.3` |
| `php-8.4.*-macos-aarch64.tar.gz` | brew `php@8.4` |
| `php-8.5.*-macos-aarch64.tar.gz` | brew `php@8.5` when the formula exists on the runner |
| `mariadb-*-macos-aarch64.tar.gz` | install-db script basedir cleared for relocate |
| `httpd-*`, `nginx-*`, `memcached-*`, `redis-*` | unchanged layout OK |
| `manifest.json` | lists every package row |
| `SHA256SUMS` | matching digests |

`PHP_FORMULAS` defaults to `php@8.5 php@8.4 php@8.3 php@8.2 php@8.1` in
`scripts/macos/build-packages.sh` and the workflow.

## Verify after upload

```bash
curl -fsSL https://github.com/markode/devstack/releases/download/packages-macos-v1/manifest.json \
  | python3 -c 'import json,sys; m=json.load(sys.stdin); print(sorted({(p["id"], p["channel"], p["arch"]) for p in m["packages"]}))'
```

Expect multiple `("php", "8.x", "aarch64")` rows.
