# Build & Functional Verification Report

- **Repository**: `jsoehner/dbsc-express-demo`
- **Verification Date**: `2026-12-11`
- **Verified By**: **Jeffs' Automated build and deploy agent**
- **Status**: `VERIFIED` (Build, Unit Tests, HTTPS APIs, Hybrid PQC Posture, and Guided Browser UI)
- **Runtime Tested**: Node.js `v22.23.5` / npm `10.9.2` (Linux)

## 1. Trusted OSS Split-Horizon Configuration

Configured via `setup_trusted_oss_repo.py` (`--mode virtual`):
- **GitHub Actions WAN Variables**:
  - `TRUSTED_OSS_CACHE_URL=https://jsigroup-oss.duckdns.org`
  - `TRUSTED_OSS_MODE=virtual`
  - `TRUSTED_OSS_GPG_EMAIL=oss-signing@the-techy.com`
- **GitHub Actions mTLS Secrets**: `OSS_MTLS_CLIENT_CERT` and `OSS_MTLS_CLIENT_KEY` configured.

## 2. Build & Run Commands

```bash
# Clean install from lockfile
npm ci

# Run automated unit & integration test suite
npm test

# Run isolated HTTPS verification server on a clean port & SQLite DB
npm start
```

### Build Results
- `npm ci`: Added `115` packages, audited `116` packages, **0 vulnerabilities**.
- Startup migrations: Automatically applied Better Auth & DBSC SQLite tables.
- TLS hybrid PQC key exchange (X25519MLKEM768) verified as **ENABLED**.

## 3. Functional Verification Results

### Automated Tests (`npm test`)
- Command: `node --test tests/server.test.js`
- Result: **6 / 6 passed** 

### Guided Browser Verification (`browser_verify.py` via CDP)
- **Target URL**: `https://localhost:3000/`
- **HTTP Status**: `200`
- **Page Title**: `DBSC Device Binding Demo`
- **Expected Text (`"Device Bound Sessions"`)**: Found (`true`)
- **Console Errors**: `0`
- **Uncaught Exceptions**: `0`

### API Verification (`api_verify.py` via `curl`)

| Method | Endpoint | HTTP Status | Verification Outcome |
| :--- | :--- | :---: | :--- |
| `GET` | `https://localhost:3000/` | `200` | Served HTML page |
