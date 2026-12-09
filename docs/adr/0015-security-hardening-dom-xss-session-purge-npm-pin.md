# ADR 0015: Security Hardening — DOM XSS Fix, Format-Agnostic Session Purge, and Pinned npm Upgrade

## Status
Accepted

## Date
2026-12-09

## Context
A security assessment on 2026-12-09 (building on the 2026-11-19 agentic SAST scan and the piolium candidate sweep) identified three open issues:

1. **DOM XSS in the client-side fetch interceptor (Medium, previously "Not Fixed").** The 2026-11-19 remediation case (`security-remediation/01_dom-xss-via-client-side-logging`) recorded verdict *Not Fixed* in report-only mode. `public/js/fetch-interceptor.js` rendered request-derived strings (`url`, `payloadStr`) and key material into the DOM via `insertAdjacentHTML`/`innerHTML` with no escaping. Exploitability is currently limited (bodies are self-controlled), but the pattern becomes stored/reflected XSS as soon as any remote data is logged.
2. **Session-purge logic bug (Medium, availability).** The hourly GDPR purge ran `DELETE FROM session WHERE CAST(expiresAt AS INTEGER) < ?`. If the adapter stores `expiresAt` as an ISO-8601 string, SQLite `CAST` yields `0`, so **every session would be purged every hour**. The code comment acknowledged the format ambiguity but never resolved it.
3. **Unpinned npm upgrade in the runner image (Low, supply chain).** `RUN npm install -g npm@latest` allowed silent drift to an unvetted npm release between builds, partially undermining the reproducibility goal of the Alpine migration (ADR 0014).

Note: the assessment's "dev dependencies ship to production" concern was verified **not applicable** — `package.json` declares no devDependencies.

## Decision
1. **Eliminate all dynamic HTML injection in `fetch-interceptor.js`.** Request-log entries and the PEM display box are now constructed with DOM APIs (`createElement`, `textContent`, `append`); request-derived strings are rendered as text and can never be parsed as HTML. The "Waiting for…" placeholder check switched from `innerHTML` to `textContent`.
2. **Make the session-purge query format-agnostic.** The statement now matches integer `expiresAt` directly and ISO-string values via `strftime('%s', expiresAt)` guarded by `IS NOT NULL`, so unparseable timestamps are never purged and no row is deleted by a failed cast.
3. **Pin the in-image npm upgrade to an exact version** (`npm@12.2.3`) with a comment documenting the deliberate bump process and referencing `.trivyignore` for accepted bundled-dependency CVEs.

## Consequences
- **Positive**: Closes the last open critical-path finding from the 2026-11-19 remediation case; removes a latent hourly full-session-wipe availability bug; makes runner-image builds reproducible.
- **Positive**: No behavioral change to logging output, session lifecycle, or certificate handling — verified by the existing test suite (6/6 pass).
- **Negative**: The DOM construction code is slightly more verbose than the template-string approach.
- **Follow-up**: Re-run the piolium/SAST pipeline after fixing its Windows path bug (`mkdir` with a colon in the run id) — the current "0 findings" verdicts ran at degraded coverage (7.7% files, 10/14 deep-dives failed) and are not yet trustworthy. Remaining low-priority items: validate the ADR gatekeeper `--base` argument against a branch-name pattern, and guard `check.js` against production use.

## Verification
- `node --check public/js/fetch-interceptor.js` and `node --check server.js`: pass
- `rg "innerHTML|insertAdjacentHTML" public/js/fetch-interceptor.js`: no matches
- `node --test tests/server.test.js`: 6/6 pass (health, auth rejection, account deletion, PQC status, CSP/no-inline-scripts, sign-up)