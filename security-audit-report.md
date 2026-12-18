# Security Audit Report

**Last updated:** 2026-12-18
**Verdict:** SUPERSEDED — the prior "0 findings" verdict is not trustworthy. See §2.

## 1. Executive Summary

`dbsc-express-demo` is a Node.js/Express demo integrating Better Auth with device-bound session credentials (DBSC) over SQLite. A healthy agentic re-audit (piolium lite, 2026-12-09) found **9 findings: 1 critical, 2 high, 6 medium**, including a **pre-auth session-forgery chain (C1)** that the previous "0 findings" verdict missed entirely.

After cross-referencing every finding against the current tree and applying the 2026-12-18 remediation pass, the live posture is:

- **0 open issues** — all valid findings from the 2026-12-09 and 2026-12-18 Piolium lite audits are resolved.
- **7 findings fixed** by hardening commits (ADR-gatekeeper argument injection, C1 default-secret, M1-node-env, M2-signup-user-enumeration, and the 2026-12-18 follow-up findings M1-run-docker-broken-secret-generation and M2-error-handler-disclosure-when-node-env-unset).
- **4 findings are false positives** against the current code (SSL cert path traversal — now guarded).

The highest-leverage remediation — requiring a real `BETTER_AUTH_SECRET` and setting `NODE_ENV=production` — is now implemented (commits `2774f68` and `ffb2490`): `server.js` fails closed without a secret and passes it explicitly to `betterAuth()`, the Dockerfile runner sets `NODE_ENV=production`, and `run-docker.sh` injects a random secret at runtime. This closes C1 and M1-node-env.

## 2. Verdict Refresh — Why the Prior "0 Findings" Verdict Was Wrong

The 2026-12-06 agentic SAST run (`security-scan/dbsc-express-demo_20261206T140827Z_report.md`) reported *"No findings survived adversarial verification."* That verdict was an artifact of a degraded run, not a clean bill of health:

- **Coverage 7.7%** — only 2 of 26 in-scope files were analyzed.
- **10 of 14 deep-dive chunks failed or timed out** — their findings are simply absent from the report.
- **23 of 26 in-scope files got no reviewer.**

A healthy re-run (piolium lite, 2026-12-09T22:08→22:27Z, 18m46s, all phases Q0–Q4 plus Q3:C1/M1/M2 green) produced **9 finding directories** under `piolium/findings/`. The audit ran against commit `6512582`; commits `e782c8d` (T4) and `68966b0` (T5) landed afterward and did **not** touch `server.js` or the `Dockerfile`, so the open findings below are unchanged from the audited state.

## 3. Finding Register (piolium lite, 2026-12-09)

| ID | Finding | Severity | PoC | Current status |
|----|---------|----------|-----|----------------|
| C1 | Better Auth default-secret session forgery | **Critical** | executed | **FIXED** (`2774f68`) |
| H1 | ADR gatekeeper `--base` argument injection | High | — | **FIXED** (`e782c8d`) |
| H2 | SSL cert path traversal | High | — | **FALSE POSITIVE** (guarded) |
| M1 | ADR gatekeeper `--base` argument injection | Medium | — | **FIXED** (`e782c8d`) |
| M1 | `NODE_ENV` missing → error-handler disclosure | Medium | executed | **FIXED** (`ffb2490`) |
| M2 | Arbitrary file read via cert env vars | Medium | — | **FALSE POSITIVE** (guarded) |
| M2 | Server startup path traversal | Medium | — | **FALSE POSITIVE** (guarded, admin-only) |
| M2 | Signup user enumeration | Medium | executed | **FIXED** (`autoSignIn: false`, `signUpLimiter`, client flow) |
| M3 | Server startup path traversal | Medium | — | **FALSE POSITIVE** (dup of M2) |
| M1 (2026-12-18) | `run-docker.sh` unterminated `AUTH_SECRET` expansion | Medium | executed | **FIXED** (closed quote in `run-docker.sh`) |
| M2 (2026-12-18) | Error-handler disclosure when `NODE_ENV` is unset | Medium | executed | **FIXED** (default-safe `NODE_ENV !== "development"` sanitization, stack omitted) |

**Deduplication notes**

- **H1 and M1** (adr-gatekeeper) are the same root issue: `scripts/adr_security_gatekeeper.py` passed the `--base` value verbatim into `git diff`, where a leading `-` is interpreted as a git option. Found against pre-T4 code; fixed by `e782c8d` (validate `--base` against a git-ref pattern, exit 2 on invalid input). Verified: `--base=-evil` now exits 2.
- **H2 / M2-arbitrary-file-read / M2-server-startup / M3-server-startup** are the same SSL-cert-path issue, drafted from an earlier pass against stale line numbers (`server.js:185-196`). The current `server.js` routes `HTTPS_KEY_PATH` / `HTTPS_CERT_PATH` through `resolveTlsFilePath()`, which enforces a NUL-byte check, app-root containment for relative paths, a `.key/.pem/.crt/.cert` extension allowlist, and `realpath` + `isFile` validation. The audit's own Q2 triage classified these as false positives. Residual risk is admin-only (an attacker must already control the process environment) and low.
- **C1, M1-node-env, M2-signup** each had a PoC executed against a live server (evidence under `piolium/findings/<id>/evidence/`).

## 4. Open Issues

None. All actionable findings from the 2026-12-09 and 2026-12-18 Piolium lite audits have been remediated:

- **M2 — Signup user enumeration (Medium, pre-auth, FIXED):** `server.js` now sets `emailAndPassword.autoSignIn: false` (so Better Auth returns a generic, timing-mitigated `200` with `token: null` for already-registered emails instead of `422`), enables Better Auth's built-in `rateLimit` outside `development`, and adds a per-email `signUpLimiter` (with `ipKeyGenerator` fallback). `public/js/app.js` removes the `"User already exists"` auto-sign-in fallback and performs an explicit sign-in after sign-up.
- **M1 (2026-12-18) — `run-docker.sh` broken secret generation (Medium, FIXED):** Closed the missing trailing quote on `AUTH_SECRET="${BETTER_AUTH_SECRET:-$(openssl rand -hex 32)}"` and normalized line endings to LF so `bash -n run-docker.sh` passes.
- **M2 (2026-12-18) — Error-handler disclosure when `NODE_ENV` is unset (Medium, pre-auth, FIXED):** `server.js` now defaults to production-safe error sanitization unless `NODE_ENV === "development"` (both in the global error handler and `/api/auth/delete-account`) and omits `stack` from HTTP error responses.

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
- **Default-secret session forgery (C1, Critical, pre-auth):** Better Auth fell back to its public `DEFAULT_SECRET` when no `secret` was configured and only threw under `NODE_ENV=production` — which the container never set, so the HMAC-signed session-cookie cache was forgeable pre-auth. `server.js` now fails closed without a ≥32-char `BETTER_AUTH_SECRET` (build-time `MIGRATION=1` exempt) and passes `secret` explicitly to `betterAuth()`; `run-docker.sh` injects a random per-run secret at runtime (commit `2774f68`). See ADR-0016.
- **Error-handler disclosure (M1-node-env, Medium, pre-auth):** the global error handler only sanitizes under `NODE_ENV=production`, which was unset in every deployment artifact, so raw `err.message`/`err.stack` reached anonymous callers. The Dockerfile runner now sets `NODE_ENV=production` (commit `ffb2490`); the handler remains defense-in-depth. See ADR-0016.

## 6. Compliance & Next Steps

- **Continuous monitoring:** `security-scan.yml` provides Semgrep SAST, Gitleaks secret scanning, and Trivy SCA/container scanning.
- **Production SSL:** local `openssl` generation is fine for the demo; terminate SSL at a load balancer / ingress with legitimately signed certificates in production.
- **Priority order:** All 2026-12-09 and 2026-12-18 Piolium findings (C1, M1-node-env, M2-signup, M1-run-docker, M2-error-handler) are now fixed and covered by `npm test`. Next: re-run the agentic audit to confirm closure.

---

*Evidence for each finding lives under `piolium/findings/<id>/` (drafts, PoCs, and executed logs). The degraded 2026-12-06 scan and its error log remain under `security-scan/` for audit trail.*