# Build & Functional Verification Report

- **Repository**: `jsoehner/dbsc-express-demo`
- **Verification Date**: `2026-12-16`
- **Verified By**: **Jeffs' Automated build and deploy agent** (running via Pi Agent in GitHub Actions)
- **Status**: `VERIFIED` (Build, Unit Tests, HTTPS APIs, Hybrid PQC Posture, and Guided Browser UI)
- **Runtime Tested**: Node.js `v22.23.5` (Alpine Docker Runner)

## 1. Local Architecture Verification

- Automatically built Docker container for local host architecture via `./build-docker.sh`.
- Local verification leverages ephemeral `openssl` self-signed certificates and a fresh random `BETTER_AUTH_SECRET` generated during runtime.

## 2. Build & Run Commands

```bash
# Clean install and automated native tests
npm ci
npm test

# Build and run Docker container locally
npm run docker:build
./run-docker.sh local &
```

### Build Results
- `npm test`: **39 / 39 native tests passed**, including bound session refresh, timestamp proof validation, and CSRF tests.
- Docker build completed successfully using the `node:26-alpine` multi-stage build strategy.
- TLS hybrid PQC key exchange (`X25519MLKEM768`) and audit signature public key verified as **ENABLED**.

## 3. Functional Verification Results

### Guided Browser Verification (`browser_verify.py` via CDP)
- **Target URL**: `https://localhost:3000/`
- **HTTP Status**: `200`
- **Page Title**: `DBSC Device Binding Demo`
- **Console Errors**: `0`
- **Uncaught Exceptions**: `0`
- Captured initial load and structural integrity.

### API Verification (`api_verify.py` via `curl`)

| Method | Endpoint | Expected HTTP Status | Observed HTTP Status | Verification Outcome |
| :--- | :--- | :---: | :---: | :--- |
| `GET` | `https://localhost:3000/health` | `200` | `200` | JSON health check passed. |
| `GET` | `https://localhost:3000/me` | `403` | `403` | Device binding properly enforced. |
| `GET` | `https://localhost:3000/api/crypto/pqc-status` | `200` | `200` | Post-quantum cryptography posture confirmed. |
