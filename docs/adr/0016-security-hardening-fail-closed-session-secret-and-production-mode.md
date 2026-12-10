# ADR 0016: Security Hardening — Fail-Closed Session Secret and Production Mode

## Status
Accepted

## Date
2026-12-09

## Context
The piolium lite agentic audit (2026-12-09, run against commit `6512582`) identified two pre-authentication issues in the container deployment that the earlier "0 findings" verdicts had missed:

1. **Better Auth default-secret session forgery (C1, Critical).** `server.js` initializes `betterAuth()` (better-auth ^1.7.29) without a `secret`. The library falls back to its public constant `DEFAULT_SECRET = "better-auth-secret-12345678901234567890"` and only throws when `NODE_ENV === "production"`. Because `NODE_ENV` was unset in every deployment artifact (`Dockerfile`, `run-docker.sh`, `build-docker.sh`), the guard never fired and the default secret was used. With `session.cookieCache.enabled` true, the HMAC-signed cookie cache is trusted for session resolution **without a DB lookup**, permitting pre-auth session forgery. A PoC was executed against a live server.

2. **Error-handler disclosure via missing `NODE_ENV` (M1-node-env, Medium).** The global error handler sanitizes stack traces only when `process.env.NODE_ENV === "production"`. With `NODE_ENV` unset in the shipped container, every unhandled error returned the raw `err.message` and full `err.stack` (absolute filesystem paths, SQL fragments, dependency versions) to anonymous callers. A PoC was executed.

## Decision
1. **Fail closed on a missing session secret.** `server.js` now requires `BETTER_AUTH_SECRET` (≥32 characters) at runtime and throws a descriptive error otherwise. Build-time migrations (`MIGRATION=1`) are exempt because they sign nothing. The secret is passed explicitly to `betterAuth()` so the library fallback can never engage.

2. **Set production mode in the image.** The Dockerfile runner stage now sets `ENV NODE_ENV=production`, which enables error-response sanitization and Better Auth's production-mode behavior (rate limiting, default-secret guard). The builder stage is left unset so `MIGRATION=1` schema generation still runs.

3. **Inject the secret at runtime; never bake it into the image.** `run-docker.sh` generates a random per-run secret (`openssl rand -hex 32`) unless `BETTER_AUTH_SECRET` is already set, and passes it to the container via `docker run -e BETTER_AUTH_SECRET=...`. This keeps the secret out of image layers, build history, and git.

## Consequences
- **Positive**: Closes C1 (pre-auth session forgery) and M1-node-env (error disclosure). The public default secret can no longer engage, and the shipped container sanitizes error responses.
- **Positive**: No secret is stored in the image or repository; runtime injection allows secret rotation without a rebuild.
- **Negative**: Local development must now set `BETTER_AUTH_SECRET` before `node server.js` (previously it started with the default secret). This is an intentional fail-closed trade-off.
- **Negative**: `run-docker.sh` generates a fresh random secret per run, so sessions do not persist across runs — acceptable for a demo; set `BETTER_AUTH_SECRET` to pin a secret.
- **Follow-up**: M2-signup user enumeration remains open. Re-run the agentic audit after these fixes to confirm closure.

## Verification
- `node --check server.js`: pass.
- `node --test tests/server.test.js`: 6/6 pass (the suite sets `MIGRATION=1`, exempting the secret check).
- Fail-closed verified: importing `server.js` with no `BETTER_AUTH_SECRET` and no `MIGRATION` throws `BETTER_AUTH_SECRET must be set to a random string of at least 32 characters...`.
- Valid-secret path verified: with a 64-character secret the module passes the gate and proceeds to server startup.
- `ENV NODE_ENV=production` confirmed present in the Dockerfile runner stage only.