# ADR 0017: Security Hardening — Anti-Enumeration Sign-Up, Default-Safe Error Handling, and Docker Launch Fix

## Status
Accepted

## Date
2026-12-18

## Context
Follow-up Piolium lite audits (2026-12-09 and 2026-12-18) identified three remaining medium-severity defects:

1. **Pre-auth sign-up user enumeration (`M2-signup-user-enumeration`).** `POST /api/auth/sign-up/email` returned a distinguishable `422` (`User already exists`) for already-registered email addresses, and `public/js/app.js` explicitly branched on that message to fall back to `sign-in`. Only the generic `authLimiter` protected the route, and Better Auth's built-in rate limiter was disabled whenever `NODE_ENV` was not `"production"`.
2. **Error-handler disclosure when `NODE_ENV` is unset (`M2-error-handler-disclosure-when-node-env-unset`).** The global error handler and `/api/auth/delete-account` catch block in `server.js` only sanitized error responses when `NODE_ENV === "production"`, exposing raw `err.message` and `err.stack` to callers whenever `NODE_ENV` was unset outside Docker.
3. **Broken session-secret generation in `run-docker.sh` (`M1-run-docker-broken-secret-generation`).** Line 53 of `run-docker.sh` lacked a closing double quote on `AUTH_SECRET="${BETTER_AUTH_SECRET:-$(openssl rand -hex 32)}`, causing `bash` to fail with `unexpected EOF` before `docker run` executed.

## Decision
1. **Privacy-preserving sign-up & explicit client sign-in.**
   - In `server.js`, set `emailAndPassword.autoSignIn: false` in `betterAuth()` so duplicate email registrations return a generic, timing-mitigated `200` (`token: null`) instead of a `422` existence oracle.
   - Enable Better Auth's built-in `rateLimit` whenever `NODE_ENV !== "development"`, and mount a per-email `signUpLimiter` (10 req / 15 min, using `ipKeyGenerator(req.ip || "")` for IPv6-safe fallback) on `POST /api/auth/sign-up/email`.
   - In `public/js/app.js`, remove the `"User already exists"` auto-sign-in fallback and perform an explicit `POST /api/auth/sign-in/email` after sign-up when `data.token` is `null`, before calling `window.initDbsc()`.

```mermaid
sequenceDiagram
    participant U as Browser (app.js)
    participant L as signUpLimiter
    participant BA as Better Auth
    participant DBSC as DBSC Middleware

    U->>L: POST /api/auth/sign-up/email
    L->>BA: Forward (per-email + IPv6-safe limit)
    BA-->>U: 200 OK { token: null, user } (generic for new & existing)
    U->>BA: POST /api/auth/sign-in/email
    BA-->>U: 200 OK + session cookie (or generic error)
    U->>DBSC: window.initDbsc() -> bind key to session
    U->>DBSC: GET /me (boundFetch + proof)
    DBSC-->>U: 200 OK { dbsc }
```

2. **Default-safe error sanitization.**
   - Sanitize HTTP error responses by default in both the global error handler and `/api/auth/delete-account` unless `NODE_ENV === "development"`.
   - Omit `stack` from all HTTP responses (`stack: undefined`); stack traces remain in server-side `pino` logs only.

3. **Fix `run-docker.sh` launch script.**
   - Close the double quote on `AUTH_SECRET="${BETTER_AUTH_SECRET:-$(openssl rand -hex 32)}"` and normalize `run-docker.sh` to LF line endings.

## Consequences
- **Positive**: Closes all remaining findings from the 2026-12-09 and 2026-12-18 Piolium lite audits (`M2-signup-user-enumeration`, `M2-error-handler-disclosure-when-node-env-unset`, `M1-run-docker-broken-secret-generation`).
- **Positive**: Unset `NODE_ENV` deployments fail safe (sanitized errors, Better Auth rate limiting active).
- **Negative**: Sign-up followed by session creation now requires two client requests (`sign-up` then `sign-in`), handled transparently by `public/js/app.js`.

## Verification
- `npm test`: 9/9 tests passing (including regression tests for duplicate sign-up anti-enumeration, unset-`NODE_ENV` error sanitization, and `run-docker.sh` expansion syntax), with no `ERR_ERL_KEY_GEN_IPV6` warnings.
- `bash -n run-docker.sh`: exits `0`.
