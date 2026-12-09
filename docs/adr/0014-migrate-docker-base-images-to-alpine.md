# ADR 0014: Migrate Docker Base Images to Alpine

## Status
Accepted

## Date
2026-12-09

## Supersedes
[ADR 0003: Switch to Debian-based Node.js images in Docker](0003-switch-to-debian-based-node-images.md)

## Context
ADR 0003 (2026-09-14) switched the Dockerfile from Alpine to Debian because `better-sqlite3` native compilation failed on `node:26-alpine` (musl). A Trivy scan on 2026-12-09 showed the Debian-based image (`node:26-slim`, Debian 13.8) carries **235 OS-level CVEs** (53 HIGH, 82 MEDIUM, 83 LOW, 17 unknown), while `node:26-alpine` carries **0 OS CVEs**. `node:24-slim` was also evaluated (255 OS CVEs) and rejected.

The original build failure was caused by the missing native toolchain on Alpine, not a fundamental musl incompatibility: `better-sqlite3` compiles cleanly on Alpine when `python3`, `make`, and `g++` are present in the builder stage.

Additionally, the Debian image bundles npm 11.21.3 whose own dependencies (`tar@7.5.22`, `glob@13.0.6`, `minimatch@10.2.5`) account for 28 Node.js CVEs. Upgrading npm inside the image (`npm@latest` → 12.2.3) does not resolve them, because npm still declares `tar: ^7.5.22` even though tar 8.x exists. These are build-time-only tooling inside the image and are never invoked at app runtime.

## Decision
Migrate both Dockerfile stages to `node:26-alpine`:

- **Builder**: `node:26-alpine` + `apk add --no-cache python3 make g++` (node-gyp toolchain for `better-sqlite3`)
- **Runner**: `node:26-alpine` + `apk add --no-cache openssl` (replaces the apt-get line; used for runtime TLS certificate generation) + `npm install -g npm@latest`
- Non-root `node` user, HEALTHCHECK, and the runtime cert-generation CMD are unchanged (busybox `sh` is compatible with the existing `sh -c` entry)

## Consequences
- **Positive**: 0 OS CVEs (down from 235); image shrinks from 451 MB to 402 MB; reduced attack surface (no apt/dpkg, musl instead of glibc)
- **Positive**: Verified — all 6 tests pass in the Alpine image; runtime TLS cert generation works; PQC hybrid TLS (`X25519MLKEM768`) remains ENABLED
- **Negative**: 28 npm-bundled CVEs remain (`tar@7.5.22` ×23, `glob@13.0.6` ×3, `minimatch@10.2.5` ×2). These are unfixable upstream (npm has not migrated to tar ≥ 8.0.0) and are build-time-only tooling. Documented in `.trivyignore` with justification.
- **Follow-up**: Revisit `.trivyignore` when npm releases a version bundling `tar` ≥ 8.0.0

## Verification
- Trivy image scan: 0 OS CVEs, 0 secrets, 0 misconfigurations
- `node --test tests/server.test.js` inside the container: 6/6 pass
- `GET /health` → 200 `{"status":"ok","db":"connected"}` (musl-compiled `better-sqlite3` functional)
- `GET /api/crypto/pqc-status` → `X25519MLKEM768` hybrid key exchange ENABLED