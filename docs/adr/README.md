# Architectural Decision Records (ADRs)

This directory contains the Architectural Decision Records (ADRs) for the project, maintained in accordance with our ADR governance policy (see [ADR 0000](0000-record-architecture-decisions.md)).

## Decision Log

| ID | Title | Date | Status | Description |
| :--- | :--- | :--- | :--- | :--- |
| 0000 | [Record Architecture Decisions](0000-record-architecture-decisions.md) | 2024-05-23 | Accepted | Mandate ADRs stored in `docs/adr/` for significant architectural and security choices. |
| 0001 | [Security Baseline & Governance](0001-security-baseline.md) | 2024-05-22 | Accepted | Adopt Security by Design with SAST, secret scanning, and automated governance. |
| 0002 | [Fix ReferenceError for MemoryReplayCache in server.js](0002-fix-memory-replay-cache-import.md) | 2026-09-14 | Accepted | Add explicit import for `MemoryReplayCache` to prevent migration runtime failures. |
| 0003 | [Switch to Debian-based Node.js images in Docker](0003-switch-to-debian-based-node-images.md) | 2026-09-14 | Superseded by [0014](0014-migrate-docker-base-images-to-alpine.md) | Switch from Alpine to Debian images to support native `better-sqlite3` build. |
| 0004 | [Standardize Data Directory within Application Workdir](0004-standardize-data-directory-in-docker.md) | 2026-09-15 | Accepted | Standardize persistence paths to `./data/` relative to `/app` in container. |
| 0005 | [Security Testing Workflow Hardening and Reporting-Mode Trivy](0005-security-testing-workflow-hardening.md) | 2026-09-19 | Accepted | Configure Trivy scanning in reporting mode to provide continuous visibility without blocking CI on demo assets. |
| 0006 | [Security Pipeline Audit Results](0006-security-pipeline-audit-results.md) | 2026-09-19 | Accepted | Validate defense-in-depth posture, DBSC hardware-backed session security, and zero CVE baseline. |
| 0007 | [Consolidate Security Governance, Pin Action SHAs, and Retire Redundant Testing Workflow](0007-consolidate-security-governance-and-pin-workflow-shas.md) | 2026-09-25 | Accepted | Retire duplicate testing workflow, pin GitHub Actions to full commit SHAs, and prevent script injection. |
| 0008 | [Dual-Engine BOM Governance, Action Pinning, and Workflow Standardization](0008-dual-engine-bom-governance-and-workflow-standardization.md) | 2026-09-27 | Accepted | Standardize dual-engine BOM suite, pin actions to commit SHAs, and configure commitlint rules. |
| 0009 | [Automated SBOM & CBOM Supply Chain Governance](0009-automated-sbom-cbom-supply-chain-governance.md) | 2026-10-11 | Accepted | Integrate automated dual-engine SBOM (Syft), CBOM (cbomkit), AST crypto scanning, and CI test harness. |
| 0010 | [Hybrid Post-Quantum Cryptography (PQC) TLS & Audit Signing Migration](0010-hybrid-pqc-tls-and-audit-migration.md) | 2026-11-17 | Accepted | Enable `X25519MLKEM768` hybrid TLS 1.3 key exchange and `ML-DSA-65` (FIPS 204) security audit signing via `@noble/post-quantum`. |
| 0011 | [Strict CSP External JS Modules, Startup DB Migrations, and DBSC Rate-Limit Hardening](0011-csp-external-scripts-startup-migrations-and-rate-limiting.md) | 2026-11-17 | Accepted | Externalize UI scripts for strict `script-src 'self'` CSP, run `getMigrations()` on startup, and return JSON rate-limit responses. |
| 0012 | [Adopt `jsi-build-verify` Reusable Workflow for Automated Functional Verification](0012-adopt-jsi-build-verify-functional-verification.md) | 2026-11-21 | Accepted | Automate build and functional verification gates via the reusable jsi-build-verify workflow. |
| 0013 | [Adopt jsi-depend-manager GitHub Action](0013-adopt-jsi-depend-manager-governance.md) | 2026-12-05 | Accepted | Standardize Dependabot governance via the jsi-depend-manager action. |
| 0014 | [Migrate Docker Base Images to Alpine](0014-migrate-docker-base-images-to-alpine.md) | 2026-12-09 | Accepted | Eliminate 235 OS CVEs by migrating to `node:26-alpine` with a musl-compatible native build; supersedes 0003. |
| 0015 | [Security Hardening: DOM XSS Fix, Format-Agnostic Session Purge, and Pinned npm Upgrade](0015-security-hardening-dom-xss-session-purge-npm-pin.md) | 2026-12-09 | Accepted | Close the open DOM-XSS finding from the 2026-11-19 remediation case, fix the hourly session-purge availability bug, and pin the in-image npm upgrade. |
| 0016 | [Security Hardening: Fail-Closed Session Secret and Production Mode](0016-security-hardening-fail-closed-session-secret-and-production-mode.md) | 2026-12-09 | Accepted | Close the C1 default-secret session-forgery and M1-node-env error-disclosure findings by requiring a runtime `BETTER_AUTH_SECRET`, setting `NODE_ENV=production` in the runner image, and injecting the secret at runtime. |
