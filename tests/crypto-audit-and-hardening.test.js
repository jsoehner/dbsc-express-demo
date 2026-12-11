import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbsc-hardening-test-"));
process.env.DATABASE_URL = path.join(tempDir, "test.sqlite");
process.env.MIGRATION = "1";
process.env.LOG_LEVEL = "silent";
process.env.BETTER_AUTH_SECRET = crypto.randomBytes(32).toString("hex");
process.env.BASE_URL = "https://localhost:3000";

const { app, db } = await import("../server.js");

let server;
let baseUrl;
const ORIGIN = "https://localhost:3000";
const REPO_ROOT = process.cwd();
const AUDIT_LOG_PATH = path.join(REPO_ROOT, "logs", "security.log");

test.before(async () => {
  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// POSITIVE & NEGATIVE: FIPS 204 ML-DSA-65 Audit Log Cryptographic Integrity
// ---------------------------------------------------------------------------

test("[POS/NEG] Security audit logs are signed with ML-DSA-65 (verify succeeds) and detect tampering (verify fails)", async () => {
  const startOffset = fs.existsSync(AUDIT_LOG_PATH) ? fs.statSync(AUDIT_LOG_PATH).size : 0;

  // Fetch the active server's ML-DSA-65 public key
  const pqcRes = await fetch(`${baseUrl}/api/crypto/pqc-status`);
  assert.equal(pqcRes.status, 200);
  const { auditPublicKey } = await pqcRes.json();
  const publicKeyBytes = new Uint8Array(Buffer.from(auditPublicKey, "base64"));

  // Trigger auth events (user_registered + session_created)
  const signUpRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({
      email: "pqc-audit-test@example.com",
      password: "StrongPassword123!",
      name: "PQC Auditor",
    }),
  });
  assert.equal(signUpRes.status, 200);
  const signUpBody = await signUpRes.json();
  const createdUserId = signUpBody.user?.id;
  assert.ok(createdUserId, "Sign-up response must include user.id");

  // Give pino's write stream a brief moment to flush
  await new Promise((r) => setTimeout(r, 150));

  const fd = fs.openSync(AUDIT_LOG_PATH, "r");
  const newSize = fs.statSync(AUDIT_LOG_PATH).size;
  assert.ok(newSize > startOffset, "New audit entries must be written to logs/security.log");
  const buf = Buffer.alloc(newSize - startOffset);
  fs.readSync(fd, buf, 0, buf.length, startOffset);
  fs.closeSync(fd);

  const lines = buf
    .toString("utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));

  // Filter by current process PID and created userId to avoid cross-talk with parallel test files
  const signedEntry = lines.find(
    (e) =>
      e.pid === process.pid &&
      e.userId === createdUserId &&
      (e.event === "user_registered" || e.event === "session_created")
  );
  assert.ok(signedEntry, "Expected user_registered or session_created audit entry for this process & user");
  assert.equal(signedEntry.pqcAlgorithm, "ML-DSA-65");
  assert.ok(signedEntry.pqcSignature, "Audit entry must contain pqcSignature");

  // Reconstruct the exact payload signed in server.js logAuthEvent()
  const { level, time, pid, hostname, pqcAlgorithm, pqcSignature, ...payload } = signedEntry;
  const sigBytes = new Uint8Array(Buffer.from(pqcSignature, "base64"));
  const msgBytes = new TextEncoder().encode(JSON.stringify(payload));

  // POSITIVE: genuine entry verifies
  assert.equal(
    ml_dsa65.verify(sigBytes, msgBytes, publicKeyBytes),
    true,
    "Valid ML-DSA-65 audit log signature must verify"
  );

  // NEGATIVE: tampered payload fails verification
  const tamperedPayload = { ...payload, userId: "attacker-forged-id" };
  const tamperedBytes = new TextEncoder().encode(JSON.stringify(tamperedPayload));
  assert.equal(
    ml_dsa65.verify(sigBytes, tamperedBytes, publicKeyBytes),
    false,
    "Tampered audit log payload must fail ML-DSA-65 verification"
  );
});

// ---------------------------------------------------------------------------
// NEGATIVE & POSITIVE: Fail-Closed Startup (C1 / ADR-0016) & TLS Path Guards
// ---------------------------------------------------------------------------

test("[NEG] Server fails closed at startup when BETTER_AUTH_SECRET is missing", () => {
  const env = { ...process.env };
  delete env.BETTER_AUTH_SECRET;
  delete env.MIGRATION;
  env.DATABASE_URL = path.join(tempDir, "no-secret.sqlite");

  const res = spawnSync(process.execPath, ["server.js"], {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.notEqual(res.status, 0, "Server must refuse to start without BETTER_AUTH_SECRET");
  assert.match(res.stderr, /BETTER_AUTH_SECRET must be set/i);
});

test("[NEG] Server fails closed at startup when BETTER_AUTH_SECRET is shorter than 32 characters", () => {
  const env = {
    ...process.env,
    BETTER_AUTH_SECRET: "short-weak-secret-12345",
    DATABASE_URL: path.join(tempDir, "short-secret.sqlite"),
  };
  delete env.MIGRATION;

  const res = spawnSync(process.execPath, ["server.js"], {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.notEqual(res.status, 0, "Server must refuse to start with a short BETTER_AUTH_SECRET");
  assert.match(res.stderr, /at least 32 characters/i);
});

test("[POS] Build-time migration mode (MIGRATION=1) initializes SQLite schema cleanly without starting HTTPS", () => {
  const migDbPath = path.join(tempDir, "migration-only.sqlite");
  const env = {
    ...process.env,
    MIGRATION: "1",
    DATABASE_URL: migDbPath,
    LOG_LEVEL: "silent",
  };
  delete env.BETTER_AUTH_SECRET;

  const res = spawnSync(process.execPath, ["server.js"], {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(res.status, 0, `Expected clean exit 0 in MIGRATION=1 mode, stderr: ${res.stderr}`);

  const migDb = new Database(migDbPath, { readonly: true });
  const tables = migDb
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map((r) => r.name);
  migDb.close();

  assert.ok(tables.includes("user"), "Migration must create 'user' table");
  assert.ok(tables.includes("session"), "Migration must create 'session' table");
  assert.ok(tables.includes("dbscSession"), "Migration must create 'dbscSession' table");
  assert.ok(tables.includes("dbscBoundKey"), "Migration must create 'dbscBoundKey' table");
});

test("[NEG] TLS startup rejects path traversal, invalid extensions, and missing cert files", () => {
  const baseEnv = {
    ...process.env,
    BETTER_AUTH_SECRET: crypto.randomBytes(32).toString("hex"),
    DATABASE_URL: path.join(tempDir, "tls-guard.sqlite"),
    LOG_LEVEL: "silent",
  };
  delete baseEnv.MIGRATION;

  const cases = [
    {
      label: "relative path traversal",
      env: { ...baseEnv, HTTPS_KEY_PATH: "../../etc/passwd" },
      pattern: /escapes application directory/i,
    },
    {
      label: "disallowed file extension",
      env: { ...baseEnv, HTTPS_KEY_PATH: "package.json" },
      pattern: /valid TLS extension/i,
    },
    {
      label: "non-existent cert file",
      env: { ...baseEnv, HTTPS_CERT_PATH: "certs/nonexistent-cert.pem" },
      pattern: /SSL Certificates not found/i,
    },
  ];

  for (const c of cases) {
    const res = spawnSync(process.execPath, ["server.js"], {
      cwd: REPO_ROOT,
      env: c.env,
      encoding: "utf8",
      timeout: 10000,
    });
    assert.notEqual(res.status, 0, `TLS guard (${c.label}) must reject startup`);
    assert.match(res.stderr, c.pattern, `Unexpected stderr for ${c.label}: ${res.stderr}`);
  }
});

// ---------------------------------------------------------------------------
// NEGATIVE & POSITIVE: Diagnostic & Governance Tooling Guards
// ---------------------------------------------------------------------------

test("[NEG] check.js refuses to dump session tokens when NODE_ENV=production", () => {
  const res = spawnSync(process.execPath, ["check.js"], {
    cwd: REPO_ROOT,
    env: { ...process.env, NODE_ENV: "production" },
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(res.status, 1, "check.js must exit 1 in production mode");
  assert.match(res.stderr, /refuses to run when NODE_ENV=production/i);
  assert.equal(res.stdout.trim(), "", "check.js must not print any DB records in production");
});

test("[NEG/POS] ADR Security Gatekeeper rejects --base argument injection (H1) and accepts valid refs", () => {
  const badArgs = ["--base=-evil", "--base=--upload-pack=sh", "--base=main..HEAD", "--base=foo;rm -rf /"];
  for (const arg of badArgs) {
    const res = spawnSync("python3", ["scripts/adr_security_gatekeeper.py", arg], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(res.status, 2, `Gatekeeper must exit 2 for malicious ${arg}, got ${res.status}`);
    assert.match(res.stderr, /Invalid --base value/i);
  }

  const goodRes = spawnSync("python3", ["scripts/adr_security_gatekeeper.py", "--base=HEAD"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(goodRes.status, 0, `Gatekeeper must accept valid git ref HEAD, stderr: ${goodRes.stderr}`);
});

// ---------------------------------------------------------------------------
// NEGATIVE: Rate Limiting Enforcement on /api/auth
// ---------------------------------------------------------------------------

test("[NEG] Auth rate limiter enforces 429 Too Many Requests after burst exceeds limit", async () => {
  let hit429 = false;
  let lastStatus = 0;
  let lastBody = null;

  // authLimiter allows 100 requests per 5 minutes per IP; we already sent 1 above
  for (let i = 0; i < 110; i++) {
    const res = await fetch(`${baseUrl}/api/auth/dbsc-bound/state`);
    lastStatus = res.status;
    if (res.status === 429) {
      hit429 = true;
      lastBody = await res.json();
      break;
    }
  }

  assert.equal(hit429, true, `Expected 429 Too Many Requests during burst, last status was ${lastStatus}`);
  assert.match(lastBody?.error || "", /Too many authentication requests/i);
});
