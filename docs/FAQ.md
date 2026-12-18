# Frequently Asked Questions (FAQ)

## DBSC & Browser Behavior

### Q: Why does my session start as `tier=dbsc` but immediately downgrade to `tier=bound` when I make an API request?
**A:** This is the expected fallback behavior when Native DBSC network interception is disabled or failing (commonly due to `localhost`, self-signed TLS certificates, or Chromium flag configurations).

1. **Registration**: When you first initialize DBSC, the polyfill uses WebAuthn (Passkeys/TPM) to prove hardware possession to the server, achieving `tier=dbsc`.
2. **The Challenge**: When you make an API request (e.g., `fetch('/me')`), the server responds with `403 Forbidden` and a DBSC challenge.
3. **The Fallback**: If the browser's native network stack is active for the origin, it intercepts the `403` invisibly, signs the challenge, and retries. On `localhost`, the native stack typically ignores it and `dbsc-toolkit`'s `boundFetch` catches the `403` instead.
4. **The Downgrade**: Because WebAuthn requires a user interaction prompt for every signature, the polyfill generates a software Web Crypto key, registers it, and signs the request. The server updates your active session to `tier=bound`.

### Q: Can I bypass the polyfill and use the native `fetch` API?
**A:** If you are developing locally on `localhost` or without fully trusted TLS certificates, **no**. Bypassing `boundFetch` means `403 Forbidden` challenges bubble directly up to your application. The polyfill is required to handle challenges until your application is deployed where Native DBSC network interception is supported.

### Q: How should I represent DBSC state in the UI?
**A:** Track both the **hardware capability** (`phase`) discovered during registration and the **active session security** (`tier`). If the session downgrades to `tier=bound` during a fetch, reflect that active requests are software-bound, but do not uncheck the "TPM / Secure Enclave Available" indicator while hardware capability remains intact.

---

## Authentication, Security & Operations

### Q: Why does `POST /api/auth/sign-up/email` return `200` with `token: null` instead of `422` or signing me in automatically?
**A:** To prevent pre-auth account enumeration (`M2-signup-user-enumeration`, see [ADR-0017](adr/0017-anti-enumeration-signup-default-safe-errors-and-docker-script-hardening.md)).
- `server.js` sets `emailAndPassword.autoSignIn: false` in Better Auth so both new and already-registered email addresses receive a generic, timing-mitigated `200 OK` response (`token: null`).
- `POST /api/auth/sign-up/email` is also protected by a per-email `signUpLimiter` (10 requests per 15 minutes with IPv6-safe `ipKeyGenerator` fallback).
- In the browser UI (`public/js/app.js`), after sign-up completes with `token: null`, the client performs an explicit `POST /api/auth/sign-in/email` to establish the session cookie before running `window.initDbsc()`.

### Q: Why do error responses return `"Internal Server Error"` without a stack trace even when `NODE_ENV` is unset?
**A:** Error sanitization is **fail-safe by default** (`M2-error-handler-disclosure-when-node-env-unset`, see [ADR-0017](adr/0017-anti-enumeration-signup-default-safe-errors-and-docker-script-hardening.md)).
- Both the global error handler and `/api/auth/delete-account` in `server.js` sanitize error messages unless `NODE_ENV=development` is explicitly set, and HTTP responses never include `stack`.
- Full error details and stack traces are always logged server-side via `pino`. For local debugging, start the server with `NODE_ENV=development`.

### Q: Why does `node server.js` fail to start without `BETTER_AUTH_SECRET`, and how does `./run-docker.sh` handle it?
**A:** Better Auth falls back to a public default signing secret if no `secret` is provided, which would allow session cookie forgery (`C1`, see [ADR-0016](adr/0016-security-hardening-fail-closed-session-secret-and-production-mode.md)).
- `server.js` fails closed at startup unless `BETTER_AUTH_SECRET` is set to at least 32 characters (build-time `MIGRATION=1` runs are exempt).
- `./run-docker.sh` automatically generates a random 64-hex-character `BETTER_AUTH_SECRET` per container run via `openssl rand -hex 32` unless you provide `BETTER_AUTH_SECRET` in your environment.
