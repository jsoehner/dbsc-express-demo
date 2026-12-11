# Security & Functional Acceptance Test Plan

**Project:** `dbsc-express-demo`
**Created:** 2026-12-11
**Test Runner:** Node.js native test runner (`node --test tests/*.test.js` via `npm test`)
**Total Automated Acceptance Cases:** 39 (up from 6 baseline smoke tests)

---

## 1. Executive Summary

This acceptance test plan expands coverage from 6 basic smoke checks to **39 automated positive (secure outcome) and negative (insecure/abuse case) acceptance tests** across three isolated suites:

1. **`tests/server.test.js` (11 tests)** — Defense-in-depth HTTP headers, CSP/DOM XSS regression, CORS enforcement, payload DoS limits, error sanitization, and static path traversal.
2. **`tests/auth-dbsc.test.js` (20 tests)** — End-to-end authentication lifecycle and real ECDSA P-256 cryptographic Device Bound Session Credentials (DBSC) registration, proof-of-possession, refresh, stolen-cookie attacks, key substitution, method/path/body tampering, replay, cross-session hijacking, SQLi, and CSRF.
3. **`tests/crypto-audit-and-hardening.test.js` (8 tests)** — NIST FIPS 204 ML-DSA-65 audit log signature verification & tamper detection, fail-closed `BETTER_AUTH_SECRET` startup, TLS certificate path-traversal guards, `check.js` production guard, ADR gatekeeper argument-injection guard, and rate-limiting burst enforcement.

### Production Defects Discovered & Fixed During Acceptance Testing

Expanding into real positive + negative cryptographic acceptance tests surfaced **two silent security/functional defects** in `server.js` that the original 6 tests missed:

1. **Silent ML-DSA-65 Audit Logging Failure (`server.js` `databaseHooks`)**: Better Auth invokes `databaseHooks.<model>.<op>.after`, not direct functions on `create`/`delete`. As a result, zero ML-DSA-65 signed `user_registered`, `session_created`, and `session_deleted` audit events were reaching `logs/security.log`. Fixed by wrapping hooks in `{ after: ... }` and verified cryptographically with `ml_dsa65.verify()`.
2. **Broken DBSC-Guarded GDPR Account Deletion (`POST /api/auth/delete-account`)**: `express.json({ limit: '10kb' })` consumed the raw request body stream before `requireProof()` could hash the body bytes, causing valid device-bound `POST /api/auth/delete-account` calls to fail with `403 MALFORMED_PROOF`. Fixed by mounting `captureProofBody({ limit: 10 * 1024 })` prior to `express.json()`, enabling `user.deleteUser`, and passing `{ headers: req.headers, body: {} }` to `auth.api.deleteUser()`.

---

## 2. Test Scope & Strategy

- **Approach:** Black-box HTTP + real WebCrypto (`ECDSA P-256`, `SHA-256`, `ML-DSA-65`) + subprocess startup/CLI isolation.
- **Database Isolation:** Each test suite creates an isolated temporary SQLite database in `os.tmpdir()` and tears it down in `test.after()` (zero shared mutable DB state).
- **Entry Criteria:** Dependencies installed (`npm ci`), Node.js >= 22, Python 3 available for gatekeeper tests.
- **Exit Criteria:** 100% pass rate (39/39), 0 unhandled rejections, 0 leaked temp artifacts.

---

## 3. Acceptance Test Matrix & Traceability

### Suite 1: Core HTTP Security & Static Asset Controls (`tests/server.test.js`)

| ID | Polarity | Scenario | OWASP / ADR | Expected Outcome |
| :--- | :---: | :--- | :--- | :--- |
| TC-SEC-001 | **POS** | `GET /health` defense-in-depth headers | A05 / ADR-0001 | 200 OK; `nosniff`, `SAMEORIGIN`, CSP, HSTS, `Referrer-Policy`, `RateLimit-*`; no `X-Powered-By` or legacy `X-RateLimit-*` |
| TC-SEC-002 | **POS** | `GET /api/crypto/pqc-status` posture | A02 / ADR-0010 | Reports `ML-DSA-65`, `NIST FIPS 204`, valid 1952-byte public key, and hybrid PQC TLS status |
| TC-SEC-003 | **POS** | CSP-compliant HTML & external JS modules | A03 / ADR-0011 | No inline `<script>` or inline `on*=` handlers; `/js/app.js`, `/js/fetch-interceptor.js`, `/dbsc-client/index.js` served |
| TC-SEC-004 | **POS** | CORS allows configured `BASE_URL` origin | A05 / ADR-0001 | `Access-Control-Allow-Origin: https://localhost:3000` + `Access-Control-Allow-Credentials: true` |
| TC-SEC-005 | **POS** | DOM XSS regression in `fetch-interceptor.js` | A03 / ADR-0015 | No `innerHTML`/`outerHTML`/`insertAdjacentHTML`; uses `textContent` |
| TC-SEC-006 | **NEG** | CORS rejects untrusted cross-origin | A05 / ADR-0001 | Untrusted `Origin` is never reflected in `ACAO`, and `*` is never returned |
| TC-SEC-007 | **NEG** | CORS preflight from untrusted origin | A05 / ADR-0001 | Preflight does not grant access to untrusted origin |
| TC-SEC-008 | **NEG** | Oversized JSON body (>10kb DoS) | A05 / ADR-0001 | Rejected with `413 Payload Too Large` |
| TC-SEC-009 | **NEG** | Malformed JSON in production mode | A05 / ADR-0016 | `400`, sanitized `"Internal Server Error"`, `stack === undefined` |
| TC-SEC-010 | **NEG** | Static path traversal (`/../server.js`, `%2e%2e`) | A01 / ADR-0001 | Non-200; never leaks `server.js`, `package.json`, or `.env` |
| TC-SEC-011 | **NEG** | Unknown route 404 hygiene | A05 | `404` without leaking `node_modules` or filesystem paths |

### Suite 2: Authentication & Cryptographic DBSC Lifecycle (`tests/auth-dbsc.test.js`)

| ID | Polarity | Scenario | OWASP / ADR | Expected Outcome |
| :--- | :---: | :--- | :--- | :--- |
| TC-AUTH-001 | **POS** | Sign-up cookie attributes & response hygiene | A07 / ADR-0001 | 200; `HttpOnly`, `SameSite=Lax`; password omitted |
| TC-AUTH-002 | **POS** | Valid sign-in | A07 | 200 with authenticated user object |
| TC-AUTH-003 | **POS** | DBSC P-256 registration & bound `GET /me` | A07 / A02 | State `needs-registration` → `bound`; signed `/me` returns 200 with `tier: "bound"` |
| TC-AUTH-004 | **POS** | DBSC bound session refresh | A07 / A02 | 200 with fresh challenge + valid signature + current timestamp |
| TC-AUTH-005 | **POS** | Sign-out revokes session | A07 | Old cookie + newly signed proof rejected (401/403) on `/me` |
| TC-AUTH-006 | **POS** | GDPR `POST /api/auth/delete-account` with valid proof | A01 / A07 | 200; user deleted and subsequent sign-in rejected |
| TC-AUTH-007 | **NEG** | Unauthenticated `/me` & `delete-account` | A01 | Rejected (401/403) |
| TC-AUTH-008 | **NEG** | Stolen session cookie without DBSC proof | A07 | Rejected (401/403) on both `/me` and `delete-account` |
| TC-AUTH-009 | **NEG** | Stolen cookie + proof signed by attacker's key | A07 / A02 | Rejected (401/403) |
| TC-AUTH-010 | **NEG** | Cross-endpoint replay (`GET /me` proof on `POST delete-account`) | A07 / A02 | Rejected (401/403) — method/path binding enforced |
| TC-AUTH-011 | **NEG** | Tampered request body hash on `POST delete-account` | A08 / A02 | Rejected (401/403) — body hash binding enforced |
| TC-AUTH-012 | **NEG** | Expired / stale proof timestamp (>5 min) | A07 | Rejected (401/403) |
| TC-AUTH-013 | **NEG** | Malformed/fuzz `X-Dbsc-Bound-Proof` headers | A03 / A07 | Rejected cleanly (401/403, never 500) |
| TC-AUTH-014 | **NEG** | Duplicate device key registration on bound session | A07 | Rejected (400 `SESSION_ALREADY_REGISTERED`) |
| TC-AUTH-015 | **NEG** | Forged challenge JTI & non-P-256 symmetric JWK | A02 / A07 | Rejected (400 `CHALLENGE_NOT_FOUND` / `INVALID_JWK`) |
| TC-AUTH-016 | **NEG** | Failed refresh with wrong key + challenge replay | A07 | 401; challenge consumed; session tier downgraded (subsequent `/me` rejected) |
| TC-AUTH-017 | **NEG** | Cross-session binding hijack (User B uses User A's challenge) | A01 / A07 | Rejected (400 `JTI_MISMATCH`) |
| TC-AUTH-018 | **NEG** | Wrong password, weak password, & SQL injection payloads | A03 / A07 | Rejected (400/401) |
| TC-AUTH-019 | **NEG** | CSRF / untrusted `Origin` on auth mutation | A01 | Rejected (403) |
| TC-AUTH-020 | **NEG** | Native DBSC missing challenge cookie & unknown session oracle | A07 | 400 on registration; 401 with no challenge header on refresh |

### Suite 3: PQC Audit Integrity, Fail-Closed Startup & Hardening (`tests/crypto-audit-and-hardening.test.js`)

| ID | Polarity | Scenario | OWASP / ADR | Expected Outcome |
| :--- | :---: | :--- | :--- | :--- |
| TC-HARD-001 | **POS/NEG** | FIPS 204 ML-DSA-65 audit log verify & tamper detection | A09 / ADR-0010 | Genuine log verifies (`true`); tampered payload fails (`false`) |
| TC-HARD-002 | **NEG** | Missing `BETTER_AUTH_SECRET` fails closed | A02 / ADR-0016 | Process exits non-zero before binding listener |
| TC-HARD-003 | **NEG** | Short `BETTER_AUTH_SECRET` (<32 chars) fails closed | A02 / ADR-0016 | Process exits non-zero |
| TC-HARD-004 | **POS** | `MIGRATION=1` initializes SQLite schema cleanly | A05 / ADR-0011 | Exits 0; creates `user`, `session`, `dbscSession`, `dbscBoundKey` |
| TC-HARD-005 | **NEG** | TLS cert path traversal, bad extension, missing file | A01 / A05 | Process exits non-zero with explicit validation error |
| TC-HARD-006 | **NEG** | `check.js` refuses to dump secrets in `NODE_ENV=production` | A05 | Exits 1 with empty stdout |
| TC-HARD-007 | **NEG/POS** | `adr_security_gatekeeper.py` `--base` injection guard | A03 | Malicious `--base` exits 2; valid `--base=HEAD` exits 0 |
| TC-HARD-008 | **NEG** | `/api/auth` rate-limiter burst (>100 req / 5 min) | A04 / ADR-0011 | Enforces `429 Too Many Requests` |

---

## 4. Execution Commands

```bash
# Run the complete acceptance test suite
npm test

# Run with verbose spec reporter
node --test --test-reporter=spec tests/*.test.js
```
