# Security Audit Report

**Last updated:** 2026-12-09
**Verdict:** SUPERSEDED — the prior "0 findings" verdict is not trustworthy. See §2.

## 1. Executive Summary

`dbsc-express-demo` is a Node.js/Express demo integrating Better Auth with device-bound session credentials (DBSC) over SQLite. A healthy agentic re-audit (piolium lite, 2026-12-09) found **9 findings: 1 critical, 2 high, 6 medium**, including a **pre-auth session-forgery chain (C1)** that the previous "0 findings" verdict missed entirely.

After cross-referencing every finding against the current tree, the live posture is:

- **3 open issues** (1 critical, 2 medium) — detailed in §4.
- **2 findings fixed** by recent hardening commits (ADR-gatekeeper argument injection).
- **4 findings are false positives** against the current code (SSL cert path traversal — now guarded).

The single highest-leverage remediation is setting `NODE_ENV=production` and `BETTER_AUTH_SECRET` in the Dockerfile runner stage: that one change sanitizes the error handler (fixes M1-node-env) **and** arms Better Auth's default-secret guard, forcing a real secret (closes C1).

## 2. Verdict Refresh — Why the Prior "0 Findings" Verdict Was Wrong

The 2026-12-06 agentic SAST run (`security-scan/dbsc-express-demo_20261206T140827Z_report.md`) reported *"No findings survived adversarial verification."* That verdict was an artifact of a degraded run, not a clean bill of health:

- **Coverage 7.7%** — only 2 of 26 in-scope files were analyzed.
- **10 of 14 deep-dive chunks failed or timed out** — their findings are simply absent from the report.
- **23 of 26 in-scope files got no reviewer.**

A healthy re-run (piolium lite, 2026-12-09T22:08→22:27Z, 18m46s, all phases Q0–Q4 plus Q3:C1/M1/M2 green) produced **9 finding directories** under `piolium/findings/`. The audit ran against commit `6512582`; commits `e782c8d` (T4) and `68966b0` (T5) landed afterward and did **not** touch `server.js` or the `Dockerfile`, so the open findings below are unchanged from the audited state.

## 3. Finding Register (piolium lite, 2026-12-09)

| ID | Finding | Severity | PoC | Current status |
|----|---------|----------|-----|----------------|
| C1 | Better Auth default-secret session forgery | **Critical** | executed | **OPEN** |
| H1 | ADR gatekeeper `--base` argument injection | High | — | **FIXED** (`e782c8d`) |
| H2 | SSL cert path traversal | High | — | **FALSE POSITIVE** (guarded) |
| M1 | ADR gatekeeper `--base` argument injection | Medium | — | **FIXED** (`e782c8d`) |
| M1 | `NODE_ENV` missing → error-handler disclosure | Medium | executed | **OPEN** |
| M2 | Arbitrary file read via cert env vars | Medium | — | **FALSE POSITIVE** (guarded) |
| M2 | Server startup path traversal | Medium | — | **FALSE POSITIVE** (guarded, admin-only) |
| M2 | Signup user enumeration | Medium | executed | **OPEN** |
| M3 | Server startup path traversal | Medium | — | **FALSE POSITIVE** (dup of M2) |

**Deduplication notes**

- **H1 and M1** (adr-gatekeeper) are the same root issue: `scripts/adr_security_gatekeeper.py` passed the `--base` value verbatim into `git diff`, where a leading `-` is interpreted as a git option. Found against pre-T4 code; fixed by `e782c8d` (validate `--base` against a git-ref pattern, exit 2 on invalid input). Verified: `--base=-evil` now exits 2.
- **H2 / M2-arbitrary-file-read / M2-server-startup / M3-server-startup** are the same SSL-cert-path issue, drafted from an earlier pass against stale line numbers (`server.js:185-196`). The current `server.js` routes `HTTPS_KEY_PATH` / `HTTPS_CERT_PATH` through `resolveTlsFilePath()`, which enforces a NUL-byte check, app-root containment for relative paths, a `.key/.pem/.crt/.cert` extension allowlist, and `realpath` + `isFile` validation. The audit's own Q2 triage classified these as false positives. Residual risk is admin-only (an attacker must already control the process environment) and low.
- **C1, M1-node-env, M2-signup** each had a PoC executed against a live server (evidence under `piolium/findings/<id>/evidence/`).

## 4. Open Issues

### 4.1 C1 — Better Auth default-secret session forgery (Critical, pre-auth)

`server.js` initializes `betterAuth()` (better-auth ^1.7.29) without a `secret`, and neither `BETTER_AUTH_SECRET`/`AUTH_SECRET` nor `NODE_ENV` is set in any deployment artifact (verified: no matches in `Dockerfile`, `run-docker.sh`, `build-docker.sh`). The library falls back to its public constant `DEFAULT_SECRET = "better-auth-secret-12345678901234567890"` (`node_modules/better-auth/dist/utils/constants.mjs`) and only throws when `NODE_ENV === "production"` — which never happens in the shipped container. Because `session.cookieCache.enabled` is true, the cache cookie is HMAC-signed with that same secret and trusted for session resolution **without a DB lookup**.

**Impact:** Full authentication bypass / session forgery against any deployed instance. Pre-auth: no credentials, no session, no device binding required. PoC executed — forged cookie pair resolves as an arbitrary user.

**Remediation (high leverage — also fixes M1-node-env):**
- Set `ENV BETTER_AUTH_SECRET=<≥32 random bytes>` and `ENV NODE_ENV=production` in the Dockerfile runner stage (or inject at runtime).
- Pass `secret` explicitly to `betterAuth()` so the fallback can never engage.
- Rotate any sessions issued while the default secret was in use.

### 4.2 M1 — `NODE_ENV` missing → error-handler disclosure (Medium, pre-auth)

The global error handler sanitizes only when `process.env.NODE_ENV === "production"`. `NODE_ENV` is unset in every deployment artifact, so in the shipped container every unhandled error returns the raw `err.message` and full `err.stack` (absolute filesystem paths, SQL fragments, dependency versions) to anonymous callers. PoC executed against the live server; the production control run confirmed the handler sanitizes when the env var is set.

**Remediation:** `ENV NODE_ENV=production` in the Dockerfile runner stage. Keep the handler as defense-in-depth, not the only sanitization layer.

### 4.3 M2 — Signup user enumeration (Medium, pre-auth)

`POST /api/auth/sign-up/email` returns a distinct `422` / "User already exists" for registered emails, and `public/js/app.js` branches on that message to auto-sign-in. An anonymous attacker can enumerate account existence one address at a time; the only guard is the generic `authLimiter` (100 req / 5 min / IP), and Better Auth's built-in rate limiting is disabled because it defaults to `isProduction` (false here). PoC re-verified: 200 on first registration, 422 on re-registration.

**Remediation:** Return a generic sign-up response (or use Better Auth's privacy-preserving / `requireVerificationToken` flow) so success and failure are indistinguishable; remove the auto-sign-in-on-exists fallback; add CAPTCHA or per-destination rate limiting.

## 5. Completed Hardening (historical, still valid)

- **Dependency vulnerabilities:** addressed an `npm audit` finding in `qs` (DoS / array-limit bypass).
- **Hardcoded secrets:** removed a tracked private key (`certs/server.key`); `.gitignore` excludes local PKI.
- **Supply chain:** pinned GitHub Action dependencies to explicit SHAs; pinned the Dockerfile npm upgrade to `npm@12.2.3` (reproducible builds; see `.trivyignore` for accepted bundled-dep CVEs).
- **HTTP security headers:** `helmet` (CSP, HSTS, X-Frame-Options, X-Content-Type-Options).
- **Rate limiting & DoS:** `express-rate-limit` plus a 10kb JSON body limit.
- **CORS:** explicit origins rather than open defaults.
- **Deterministic builds:** builder stage now uses `npm ci` (corrects an earlier report that said `npm install`).
- **Signal handling:** runner `CMD` now execs `node server.js` via `sh -c` (corrects an earlier report that said `CMD ["npm","start"]`).
- **ADR-gatekeeper argument injection:** `--base` validated against a git-ref pattern (commit `e782c8d`).
- **check.js production guard:** refuses to run when `NODE_ENV=production` (commit `68966b0`).

## 6. Compliance & Next Steps

- **Continuous monitoring:** `security-scan.yml` provides Semgrep SAST, Gitleaks secret scanning, and Trivy SCA/container scanning.
- **Production SSL:** local `openssl` generation is fine for the demo; terminate SSL at a load balancer / ingress with legitimately signed certificates in production.
- **Priority order:** (1) C1 + M1-node-env via the Dockerfile `NODE_ENV`/`BETTER_AUTH_SECRET` change; (2) M2-signup enumeration hardening; (3) re-run the agentic audit to confirm closure.

---

*Evidence for each finding lives under `piolium/findings/<id>/` (drafts, PoCs, and executed logs). The degraded 2026-12-06 scan and its error log remain under `security-scan/` for audit trail.*