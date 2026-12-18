import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbsc-core-test-"));
process.env.DATABASE_URL = path.join(tempDir, "test.sqlite");
process.env.MIGRATION = "1";
process.env.LOG_LEVEL = "silent";
process.env.BETTER_AUTH_SECRET = crypto.randomBytes(32).toString("hex");
process.env.BASE_URL = "https://localhost:3000";

const { app, db } = await import("../server.js");

let server;
let baseUrl;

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
// POSITIVE: Security Headers, Health, PQC Posture, CORS, CSP & Static Assets
// ---------------------------------------------------------------------------

test("[POS] GET /health returns 200 and full defense-in-depth security headers", async () => {
  const res = await fetch(`${baseUrl}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, { status: "ok", db: "connected" });

  // Helmet headers
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.ok(res.headers.get("content-security-policy"), "CSP header must be present");
  assert.ok(res.headers.get("strict-transport-security"), "HSTS header must be present");
  assert.ok(res.headers.get("referrer-policy"), "Referrer-Policy must be present");
  assert.equal(res.headers.get("x-powered-by"), null, "X-Powered-By must be stripped");

  // Standard RateLimit headers (RFC draft), legacy headers disabled
  assert.ok(res.headers.get("ratelimit-limit"), "RateLimit-Limit header must be present");
  assert.ok(res.headers.get("ratelimit-remaining"), "RateLimit-Remaining header must be present");
  assert.equal(res.headers.get("x-ratelimit-limit"), null, "Legacy X-RateLimit headers must be disabled");
});

test("[POS] GET /api/crypto/pqc-status reports valid ML-DSA-65 public key and hybrid PQC TLS posture", async () => {
  const res = await fetch(`${baseUrl}/api/crypto/pqc-status`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.auditSignatureAlgorithm, "ML-DSA-65");
  assert.equal(body.auditSignatureStandard, "NIST FIPS 204");
  assert.equal(typeof body.tlsHybridPqcSupported, "boolean");
  assert.ok(
    body.tlsKeyExchange === "X25519MLKEM768" || body.tlsKeyExchange === "X25519",
    `Unexpected tlsKeyExchange: ${body.tlsKeyExchange}`
  );
  // FIPS 204 ML-DSA-65 public key is strictly 1952 bytes
  const pubKeyBytes = Buffer.from(body.auditPublicKey, "base64");
  assert.equal(pubKeyBytes.length, 1952, "ML-DSA-65 public key must be 1952 bytes");
});

test("[POS] GET / serves CSP-compliant HTML without inline scripts or inline event handlers", async () => {
  const htmlRes = await fetch(`${baseUrl}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.ok(
    !/<script(?![^>]*\bsrc=)/i.test(html),
    "index.html must not contain inline <script> blocks blocked by CSP"
  );
  assert.ok(
    !/\son(click|load|error|submit|mouseover|focus)\s*=/i.test(html),
    "index.html must not contain inline DOM event handlers"
  );

  const interceptorRes = await fetch(`${baseUrl}/js/fetch-interceptor.js`);
  assert.equal(interceptorRes.status, 200);
  const appRes = await fetch(`${baseUrl}/js/app.js`);
  assert.equal(appRes.status, 200);
  const sdkRes = await fetch(`${baseUrl}/dbsc-client/index.js`);
  assert.equal(sdkRes.status, 200);
});

test("[POS] CORS allows configured BASE_URL origin with credentials", async () => {
  const res = await fetch(`${baseUrl}/health`, {
    headers: { Origin: "https://localhost:3000" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "https://localhost:3000");
  assert.equal(res.headers.get("access-control-allow-credentials"), "true");
});

test("[POS] fetch-interceptor.js uses safe DOM APIs instead of innerHTML (DOM XSS regression - ADR-0015)", async () => {
  const res = await fetch(`${baseUrl}/js/fetch-interceptor.js`);
  assert.equal(res.status, 200);
  const src = await res.text();
  assert.ok(!/\.innerHTML\s*[+=]/i.test(src), "fetch-interceptor.js must not assign innerHTML");
  assert.ok(!/\.outerHTML\s*[+=]/i.test(src), "fetch-interceptor.js must not assign outerHTML");
  assert.ok(!/insertAdjacentHTML/i.test(src), "fetch-interceptor.js must not call insertAdjacentHTML");
  assert.ok(src.includes("textContent"), "fetch-interceptor.js should render untrusted data via textContent");
});

// ---------------------------------------------------------------------------
// NEGATIVE (Abuse Cases): CORS Bypass, DoS Body Limit, Malformed JSON,
// Path Traversal, & Error Disclosure
// ---------------------------------------------------------------------------

test("[NEG] CORS does not reflect untrusted cross-origin requests or return wildcard '*'", async () => {
  const res = await fetch(`${baseUrl}/health`, {
    headers: { Origin: "https://evil.attacker.example" },
  });
  assert.equal(res.status, 200);
  const acao = res.headers.get("access-control-allow-origin");
  assert.notEqual(acao, "https://evil.attacker.example", "Untrusted origin must never be reflected in ACAO");
  assert.notEqual(acao, "*", "ACAO must never be wildcard '*' when credentials are enabled");
});

test("[NEG] CORS preflight from untrusted origin does not grant access to that origin", async () => {
  const res = await fetch(`${baseUrl}/me`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://evil.attacker.example",
      "Access-Control-Request-Method": "GET",
    },
  });
  const acao = res.headers.get("access-control-allow-origin");
  assert.notEqual(acao, "https://evil.attacker.example");
  assert.notEqual(acao, "*");
});

test("[NEG] Oversized JSON payload (>10kb) is rejected with 413 Payload Too Large", async () => {
  const oversized = JSON.stringify({ data: "A".repeat(15 * 1024) });
  const res = await fetch(`${baseUrl}/me`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: oversized,
  });
  assert.equal(res.status, 413, `Expected 413 for >10kb JSON body, got ${res.status}`);
});

test("[NEG] Malformed JSON payload returns 400 and hides stack trace in production mode", async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const res = await fetch(`${baseUrl}/me`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{ invalid json !!!",
    });
    assert.equal(res.status, 400, `Expected 400 for malformed JSON, got ${res.status}`);
    const body = await res.json();
    assert.equal(body.error, "Internal Server Error", "Production error handler must sanitize error message");
    assert.equal(body.stack, undefined, "Production error handler must never leak stack traces");
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  }
});

test("[NEG] Path traversal attempts against static file handlers cannot read server files or secrets", async () => {
  const traversalPaths = [
    "/../server.js",
    "/../../package.json",
    "/%2e%2e/server.js",
    "/%2e%2e/%2e%2e/.env",
    "/dbsc-client/../../../../package.json",
    "/js/../../server.js",
  ];

  for (const p of traversalPaths) {
    const res = await fetch(`${baseUrl}${p}`);
    assert.notEqual(res.status, 200, `Path traversal payload ${p} must not return 200`);
    const text = await res.text();
    assert.ok(!text.includes("BETTER_AUTH_SECRET"), `Response for ${p} leaked server source`);
    assert.ok(!text.includes("better-sqlite3"), `Response for ${p} leaked package.json`);
  }
});

test("[NEG] Unknown routes return 404 without leaking Express internals or stack traces", async () => {
  const res = await fetch(`${baseUrl}/nonexistent-sensitive-path-probe`);
  assert.equal(res.status, 404);
  const text = await res.text();
  assert.ok(!text.includes("node_modules"), "404 response must not leak filesystem paths");
});

test("POST /api/auth/sign-up/email does not leak account existence on duplicate email", async () => {
  const res = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://localhost:3000",
    },
    body: JSON.stringify({
      email: "signup-test@example.com",
      password: "DifferentPassword123!",
      name: "Duplicate User",
    }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.token, null);
  assert.equal(body.user?.email, "signup-test@example.com");
});

test("Global error handler sanitizes errors and omits stack when NODE_ENV is unset", async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  delete process.env.NODE_ENV;
  try {
    const res = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://localhost:3000",
      },
      body: "{",
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "Internal Server Error");
    assert.equal(body.stack, undefined);
  } finally {
    if (prevNodeEnv !== undefined) {
      process.env.NODE_ENV = prevNodeEnv;
    }
  }
});

test("run-docker.sh closes AUTH_SECRET parameter expansion cleanly", () => {
  const script = fs.readFileSync(path.join(process.cwd(), "run-docker.sh"), "utf8");
  assert.ok(
    script.includes('AUTH_SECRET="${BETTER_AUTH_SECRET:-$(openssl rand -hex 32)}"'),
    "run-docker.sh must properly close AUTH_SECRET quotes and braces"
  );
});
