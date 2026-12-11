import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbsc-auth-test-"));
process.env.DATABASE_URL = path.join(tempDir, "test.sqlite");
process.env.MIGRATION = "1";
process.env.LOG_LEVEL = "silent";
process.env.BETTER_AUTH_SECRET = crypto.randomBytes(32).toString("hex");
process.env.BASE_URL = "https://localhost:3000";

const { app, db } = await import("../server.js");

let server;
let baseUrl;

const ORIGIN = "https://localhost:3000";

// ---------------------------------------------------------------------------
// Test Harness Helpers: Cookie Jar & Real ECDSA P-256 DBSC Crypto Client
// ---------------------------------------------------------------------------

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  ingest(res) {
    const setCookies = typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [];
    for (const raw of setCookies) {
      const [pair, ...attrs] = raw.split(";").map((s) => s.trim());
      const eqIdx = pair.indexOf("=");
      if (eqIdx === -1) continue;
      const name = pair.slice(0, eqIdx);
      const value = pair.slice(eqIdx + 1);
      const lowerAttrs = attrs.map((a) => a.toLowerCase());
      const isCleared =
        value === "" ||
        lowerAttrs.some((a) => a === "max-age=0" || a.startsWith("expires=thu, 01 jan 1970"));
      if (isCleared) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  clone() {
    const copy = new CookieJar();
    for (const [k, v] of this.cookies.entries()) copy.cookies.set(k, v);
    return copy;
  }
}

function b64url(bytes) {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

async function generateP256KeyPair() {
  const keyPair = await crypto.webcrypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  const publicJwk = await crypto.webcrypto.subtle.exportKey("jwk", keyPair.publicKey);
  return { keyPair, publicJwk };
}

async function signEcdsa(privateKey, message) {
  const sig = await crypto.webcrypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    new TextEncoder().encode(message)
  );
  return b64url(new Uint8Array(sig));
}

async function sha256B64Url(bodyString = "") {
  const bytes = new TextEncoder().encode(bodyString);
  const digest = await crypto.webcrypto.subtle.digest("SHA-256", bytes);
  return b64url(new Uint8Array(digest));
}

async function buildBoundProofHeader({
  sessionId,
  privateKey,
  method,
  targetPath,
  body = "",
  timestamp = Date.now(),
  tamperBodyHash = null,
}) {
  const bh = tamperBodyHash ?? (await sha256B64Url(body));
  const message = `${sessionId}.${method.toUpperCase()}.${targetPath}.${timestamp}.${bh}`;
  const sig = await signEcdsa(privateKey, message);
  return `ts=${timestamp};sig=${sig};bh=${bh}`;
}

async function signUpAndBindUser(email, password = "StrongPassword123!", name = "Test User") {
  const jar = new CookieJar();
  const signUpRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password, name }),
  });
  jar.ingest(signUpRes);
  assert.equal(signUpRes.status, 200, `Sign-up failed for ${email}`);
  const signUpBody = await signUpRes.json();

  // Discover state & challenge
  const stateRes = await fetch(`${baseUrl}/api/auth/dbsc-bound/state`, {
    headers: { cookie: jar.header(), origin: ORIGIN },
  });
  jar.ingest(stateRes);
  assert.equal(stateRes.status, 200);
  const state = await stateRes.json();
  assert.equal(state.phase, "needs-registration");
  assert.ok(state.sessionId && state.challenge);

  // Generate device key and register
  const { keyPair, publicJwk } = await generateP256KeyPair();
  const regSig = await signEcdsa(keyPair.privateKey, state.challenge);
  const regRes = await fetch(`${baseUrl}/api/auth/dbsc-bound/registration`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: jar.header(),
      origin: ORIGIN,
    },
    body: JSON.stringify({
      publicKey: publicJwk,
      signature: regSig,
      challenge: state.challenge,
    }),
  });
  jar.ingest(regRes);
  assert.equal(regRes.status, 200, "DBSC bound registration must succeed");
  const regBody = await regRes.json();

  return {
    jar,
    keyPair,
    publicJwk,
    sessionId: state.sessionId,
    user: signUpBody.user,
    regBody,
  };
}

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
// POSITIVE ACCEPTANCE TESTS: Secure Auth & Cryptographic DBSC Lifecycle
// ---------------------------------------------------------------------------

test("[POS] Sign-up creates user, sets HttpOnly/SameSite cookies, and omits password from response", async () => {
  const res = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({
      email: "cookie-attrs@example.com",
      password: "StrongPassword123!",
      name: "Cookie Tester",
    }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.user?.email, "cookie-attrs@example.com");
  assert.equal(body.user?.password, undefined, "Password must never be returned in sign-up response");

  const setCookies = res.headers.getSetCookie();
  assert.ok(setCookies.length > 0, "Sign-up must issue session cookies");
  const sessionCookie = setCookies.find((c) => c.toLowerCase().includes("session_token"));
  assert.ok(sessionCookie, "Session token cookie must be present");
  assert.match(sessionCookie, /httponly/i, "Session cookie must be HttpOnly");
  assert.match(sessionCookie, /samesite=lax/i, "Session cookie must set SameSite=Lax");
});

test("[POS] Sign-in authenticates existing user with valid credentials", async () => {
  const res = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({
      email: "cookie-attrs@example.com",
      password: "StrongPassword123!",
    }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.user?.email, "cookie-attrs@example.com");
});

test("[POS] Full DBSC bound registration transitions state to 'bound' and grants access to GET /me with valid proof", async () => {
  const { jar, keyPair, sessionId, regBody } = await signUpAndBindUser("bound-ok@example.com");
  assert.equal(regBody.tier, "bound");

  // State should now report 'bound'
  const stateRes = await fetch(`${baseUrl}/api/auth/dbsc-bound/state`, {
    headers: { cookie: jar.header(), origin: ORIGIN },
  });
  assert.equal(stateRes.status, 200);
  const state = await stateRes.json();
  assert.equal(state.phase, "bound");
  assert.equal(state.tier, "bound");

  // Signed GET /me must succeed
  const proof = await buildBoundProofHeader({
    sessionId,
    privateKey: keyPair.privateKey,
    method: "GET",
    targetPath: "/me",
  });
  const meRes = await fetch(`${baseUrl}/me`, {
    headers: {
      cookie: jar.header(),
      "X-Dbsc-Bound-Proof": proof,
    },
  });
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.message, "Protected route accessed");
  assert.equal(meBody.dbsc?.tier, "bound");
});

test("[POS] DBSC bound session refresh succeeds with fresh challenge and valid signature", async () => {
  const { jar, keyPair } = await signUpAndBindUser("refresh-ok@example.com");

  const chalRes = await fetch(`${baseUrl}/api/auth/dbsc-bound/challenge`, {
    headers: { cookie: jar.header(), origin: ORIGIN },
  });
  assert.equal(chalRes.status, 200);
  const { challenge } = await chalRes.json();
  assert.ok(challenge);

  const timestamp = Date.now();
  const signature = await signEcdsa(keyPair.privateKey, `${challenge}.${timestamp}`);
  const refRes = await fetch(`${baseUrl}/api/auth/dbsc-bound/refresh`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: jar.header(),
      origin: ORIGIN,
    },
    body: JSON.stringify({ challenge, signature, timestamp }),
  });
  assert.equal(refRes.status, 200);
  const refBody = await refRes.json();
  assert.equal(refBody.tier, "bound");
});

test("[POS] Sign-out revokes session so previously valid cookies and newly signed proofs are rejected on /me", async () => {
  const { jar, keyPair, sessionId } = await signUpAndBindUser("signout-ok@example.com");
  const stolenCopy = jar.clone();

  const outRes = await fetch(`${baseUrl}/api/auth/sign-out`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: jar.header(),
      origin: ORIGIN,
    },
    body: JSON.stringify({}),
  });
  assert.equal(outRes.status, 200);

  // Even with the old cookie + a fresh signature from the device key, /me must reject
  const proof = await buildBoundProofHeader({
    sessionId,
    privateKey: keyPair.privateKey,
    method: "GET",
    targetPath: "/me",
  });
  const meRes = await fetch(`${baseUrl}/me`, {
    headers: {
      cookie: stolenCopy.header(),
      "X-Dbsc-Bound-Proof": proof,
    },
  });
  assert.ok(meRes.status === 401 || meRes.status === 403, `Expected 401/403 after sign-out, got ${meRes.status}`);
});

test("[POS] GDPR POST /api/auth/delete-account with valid DBSC proof removes user and blocks future sign-in", async () => {
  const email = "gdpr-delete@example.com";
  const { jar, keyPair, sessionId } = await signUpAndBindUser(email);

  const payload = JSON.stringify({});
  const proof = await buildBoundProofHeader({
    sessionId,
    privateKey: keyPair.privateKey,
    method: "POST",
    targetPath: "/api/auth/delete-account",
    body: payload,
  });

  const delRes = await fetch(`${baseUrl}/api/auth/delete-account`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: jar.header(),
      origin: ORIGIN,
      "X-Dbsc-Bound-Proof": proof,
    },
    body: payload,
  });
  // Verify either clean 200 deletion or document behavior if Better Auth deleteUser requires extra config
  assert.equal(delRes.status, 200, `Expected 200 on authenticated bound delete-account, got ${delRes.status}`);
  const delBody = await delRes.json();
  assert.equal(delBody.message, "Account deleted successfully");

  // Confirm user cannot sign back in
  const loginRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: "StrongPassword123!" }),
  });
  assert.ok(loginRes.status === 401 || loginRes.status === 400, "Deleted user must not be able to sign in");
});

// ---------------------------------------------------------------------------
// NEGATIVE ACCEPTANCE TESTS (Abuse Cases): Stolen Cookies, Forgery, Tampering,
// Replay, Key Substitution, Cross-Session Hijack, SQLi, & CSRF
// ---------------------------------------------------------------------------

test("[NEG] Unauthenticated requests to GET /me and POST /api/auth/delete-account are rejected", async () => {
  const meRes = await fetch(`${baseUrl}/me`);
  assert.ok(meRes.status === 401 || meRes.status === 403, `Expected 401/403 on /me, got ${meRes.status}`);

  const delRes = await fetch(`${baseUrl}/api/auth/delete-account`, {
    method: "POST",
    headers: { "content-type": "application/json" },
  });
  assert.ok(delRes.status === 401 || delRes.status === 403, `Expected 401/403 on delete-account, got ${delRes.status}`);
});

test("[NEG] Stolen session cookie WITHOUT X-Dbsc-Bound-Proof is rejected on /me and /api/auth/delete-account", async () => {
  const { jar } = await signUpAndBindUser("stolen-cookie@example.com");

  const meRes = await fetch(`${baseUrl}/me`, {
    headers: { cookie: jar.header() },
  });
  assert.ok(meRes.status === 401 || meRes.status === 403, `Stolen cookie without proof must fail on /me, got ${meRes.status}`);

  const delRes = await fetch(`${baseUrl}/api/auth/delete-account`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jar.header(), origin: ORIGIN },
    body: JSON.stringify({}),
  });
  assert.ok(delRes.status === 401 || delRes.status === 403, `Stolen cookie without proof must fail on delete-account, got ${delRes.status}`);
});

test("[NEG] Attacker with stolen cookie signing proof using a DIFFERENT device key is rejected", async () => {
  const { jar, sessionId } = await signUpAndBindUser("wrong-key@example.com");
  const attacker = await generateP256KeyPair();

  const forgedProof = await buildBoundProofHeader({
    sessionId,
    privateKey: attacker.keyPair.privateKey,
    method: "GET",
    targetPath: "/me",
  });

  const res = await fetch(`${baseUrl}/me`, {
    headers: {
      cookie: jar.header(),
      "X-Dbsc-Bound-Proof": forgedProof,
    },
  });
  assert.ok(res.status === 401 || res.status === 403, `Proof signed by wrong key must fail, got ${res.status}`);
});

test("[NEG] Proof signed for GET /me replayed against POST /api/auth/delete-account (method/path binding) is rejected", async () => {
  const { jar, keyPair, sessionId } = await signUpAndBindUser("method-path-tamper@example.com");

  const getMeProof = await buildBoundProofHeader({
    sessionId,
    privateKey: keyPair.privateKey,
    method: "GET",
    targetPath: "/me",
  });

  const res = await fetch(`${baseUrl}/api/auth/delete-account`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: jar.header(),
      origin: ORIGIN,
      "X-Dbsc-Bound-Proof": getMeProof,
    },
    body: JSON.stringify({}),
  });
  assert.ok(res.status === 401 || res.status === 403, `Cross-endpoint proof replay must fail, got ${res.status}`);
});

test("[NEG] Proof with tampered request body hash is rejected on POST /api/auth/delete-account", async () => {
  const { jar, keyPair, sessionId } = await signUpAndBindUser("body-tamper@example.com");

  // Sign proof for "{}" but send a different body
  const proofForEmpty = await buildBoundProofHeader({
    sessionId,
    privateKey: keyPair.privateKey,
    method: "POST",
    targetPath: "/api/auth/delete-account",
    body: "{}",
  });

  const res = await fetch(`${baseUrl}/api/auth/delete-account`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: jar.header(),
      origin: ORIGIN,
      "X-Dbsc-Bound-Proof": proofForEmpty,
    },
    body: JSON.stringify({ tampered: true }),
  });
  assert.ok(res.status === 401 || res.status === 403, `Tampered body must fail proof verification, got ${res.status}`);
});

test("[NEG] Expired / stale timestamp proof (>5 minutes old) is rejected", async () => {
  const { jar, keyPair, sessionId } = await signUpAndBindUser("stale-ts@example.com");

  const staleTs = Date.now() - 10 * 60 * 1000; // 10 minutes ago
  const staleProof = await buildBoundProofHeader({
    sessionId,
    privateKey: keyPair.privateKey,
    method: "GET",
    targetPath: "/me",
    timestamp: staleTs,
  });

  const res = await fetch(`${baseUrl}/me`, {
    headers: {
      cookie: jar.header(),
      "X-Dbsc-Bound-Proof": staleProof,
    },
  });
  assert.ok(res.status === 401 || res.status === 403, `Stale timestamp proof must fail, got ${res.status}`);
});

test("[NEG] Malformed X-Dbsc-Bound-Proof headers are rejected cleanly without 500 errors", async () => {
  const { jar } = await signUpAndBindUser("malformed-proof@example.com");
  const badHeaders = [
    "",
    "garbage",
    "ts=notanumber;sig=!!!;bh=???",
    "ts=0;sig=AAAA",
    "ts=999999999999999;sig=" + "A".repeat(2048),
  ];

  for (const h of badHeaders) {
    const res = await fetch(`${baseUrl}/me`, {
      headers: {
        cookie: jar.header(),
        "X-Dbsc-Bound-Proof": h,
      },
    });
    assert.ok(res.status === 401 || res.status === 403, `Malformed proof '${h.slice(0, 20)}' must return 401/403, got ${res.status}`);
  }
});

test("[NEG] Re-registering a second device key on an already-bound session is rejected", async () => {
  const { jar } = await signUpAndBindUser("double-reg@example.com");

  const chalRes = await fetch(`${baseUrl}/api/auth/dbsc-bound/challenge`, {
    headers: { cookie: jar.header(), origin: ORIGIN },
  });
  const { challenge } = await chalRes.json();

  const secondKey = await generateP256KeyPair();
  const sig = await signEcdsa(secondKey.keyPair.privateKey, challenge);

  const regRes = await fetch(`${baseUrl}/api/auth/dbsc-bound/registration`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: jar.header(),
      origin: ORIGIN,
    },
    body: JSON.stringify({
      publicKey: secondKey.publicJwk,
      signature: sig,
      challenge,
    }),
  });
  assert.equal(regRes.status, 400, "Second key registration on already-bound session must be rejected");
});

test("[NEG] Registration with forged/unknown challenge JTI or non-P-256 JWK is rejected", async () => {
  const jar = new CookieJar();
  const signUpRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({
      email: "bad-reg@example.com",
      password: "StrongPassword123!",
      name: "Bad Reg",
    }),
  });
  jar.ingest(signUpRes);
  assert.equal(signUpRes.status, 200);

  const { keyPair, publicJwk } = await generateP256KeyPair();

  // 1. Forged challenge JTI
  const forgedJti = "forged-challenge-jti-00000";
  const forgedSig = await signEcdsa(keyPair.privateKey, forgedJti);
  const res1 = await fetch(`${baseUrl}/api/auth/dbsc-bound/registration`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jar.header(), origin: ORIGIN },
    body: JSON.stringify({ publicKey: publicJwk, signature: forgedSig, challenge: forgedJti }),
  });
  assert.equal(res1.status, 400, "Forged challenge JTI must be rejected");

  // 2. Non-P-256 / malformed JWK
  const stateRes = await fetch(`${baseUrl}/api/auth/dbsc-bound/state`, {
    headers: { cookie: jar.header(), origin: ORIGIN },
  });
  const { challenge } = await stateRes.json();
  const res2 = await fetch(`${baseUrl}/api/auth/dbsc-bound/registration`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jar.header(), origin: ORIGIN },
    body: JSON.stringify({
      publicKey: { kty: "oct", k: "symmetric-key-not-allowed" },
      signature: "AAAA",
      challenge,
    }),
  });
  assert.equal(res2.status, 400, "Non-EC-P256 JWK must be rejected");
});

test("[NEG] Failed refresh with wrong key returns 401 and revokes/downgrades bound session tier", async () => {
  const { jar, keyPair, sessionId } = await signUpAndBindUser("stolen-refresh@example.com");
  const attacker = await generateP256KeyPair();

  const chalRes = await fetch(`${baseUrl}/api/auth/dbsc-bound/challenge`, {
    headers: { cookie: jar.header(), origin: ORIGIN },
  });
  const { challenge } = await chalRes.json();

  const ts = Date.now();
  const badSig = await signEcdsa(attacker.keyPair.privateKey, `${challenge}.${ts}`);
  const refRes = await fetch(`${baseUrl}/api/auth/dbsc-bound/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jar.header(), origin: ORIGIN },
    body: JSON.stringify({ challenge, signature: badSig, timestamp: ts }),
  });
  assert.equal(refRes.status, 401, "Refresh with wrong device key must fail with 401");

  // Replaying the same consumed challenge even with the legitimate key must also fail
  const legitSig = await signEcdsa(keyPair.privateKey, `${challenge}.${ts}`);
  const replayRes = await fetch(`${baseUrl}/api/auth/dbsc-bound/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jar.header(), origin: ORIGIN },
    body: JSON.stringify({ challenge, signature: legitSig, timestamp: ts }),
  });
  assert.equal(replayRes.status, 401, "Replaying a consumed challenge must fail");

  // Verify the session itself can no longer pass /me without re-authenticating/refreshing
  const proof = await buildBoundProofHeader({
    sessionId,
    privateKey: keyPair.privateKey,
    method: "GET",
    targetPath: "/me",
  });
  const meRes = await fetch(`${baseUrl}/me`, {
    headers: { cookie: jar.header(), "X-Dbsc-Bound-Proof": proof },
  });
  assert.ok(meRes.status === 401 || meRes.status === 403, `Downgraded session after failed refresh must be rejected on /me, got ${meRes.status}`);
});

test("[NEG] Cross-session binding hijack: User B cannot use User A's challenge to bind User B's session", async () => {
  const jarA = new CookieJar();
  const resA = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email: "user-a@example.com", password: "StrongPassword123!", name: "User A" }),
  });
  jarA.ingest(resA);
  const stateA = await (await fetch(`${baseUrl}/api/auth/dbsc-bound/state`, {
    headers: { cookie: jarA.header(), origin: ORIGIN },
  })).json();

  const jarB = new CookieJar();
  const resB = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email: "user-b@example.com", password: "StrongPassword123!", name: "User B" }),
  });
  jarB.ingest(resB);

  const keyB = await generateP256KeyPair();
  const sigOverA = await signEcdsa(keyB.keyPair.privateKey, stateA.challenge);
  const hijackRes = await fetch(`${baseUrl}/api/auth/dbsc-bound/registration`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: jarB.header(), origin: ORIGIN },
    body: JSON.stringify({
      publicKey: keyB.publicJwk,
      signature: sigOverA,
      challenge: stateA.challenge,
    }),
  });
  assert.equal(hijackRes.status, 400, "Using another session's challenge must be rejected");
});

test("[NEG] Authentication rejects invalid passwords, unknown accounts, weak passwords, and SQL injection payloads", async () => {
  // Wrong password
  const wrongPw = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email: "cookie-attrs@example.com", password: "WrongPassword999!" }),
  });
  assert.equal(wrongPw.status, 401);

  // SQL injection payload
  const sqli = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email: "' OR 1=1 --", password: "' OR '1'='1" }),
  });
  assert.ok(sqli.status === 400 || sqli.status === 401, `SQLi payload must be rejected (400/401), got ${sqli.status}`);

  // Weak password (< 8 chars)
  const weakPw = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email: "weakpw@example.com", password: "123", name: "Weak" }),
  });
  assert.equal(weakPw.status, 400, "Short/weak password must be rejected");
});

test("[NEG] CSRF / Untrusted Origin on auth mutations is rejected by Better Auth", async () => {
  const res = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://evil.attacker.example",
    },
    body: JSON.stringify({
      email: "cookie-attrs@example.com",
      password: "StrongPassword123!",
    }),
  });
  assert.equal(res.status, 403, `Untrusted Origin on sign-in must return 403, got ${res.status}`);
});

test("[NEG] Native DBSC endpoints reject missing challenge cookies and unknown session IDs without issuing challenges", async () => {
  const regRes = await fetch(`${baseUrl}/api/auth/dbsc/registration`, {
    method: "POST",
    headers: { origin: ORIGIN },
  });
  assert.equal(regRes.status, 400, "Native DBSC registration without session/challenge cookie must return 400");

  const refRes = await fetch(`${baseUrl}/api/auth/dbsc/refresh`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "sec-secure-session-id": "nonexistent-session-id-probe",
    },
  });
  assert.equal(refRes.status, 401, "Native DBSC refresh for unknown session must return 401");
  assert.equal(refRes.headers.get("secure-session-challenge"), null, "Unknown session must not receive a challenge");
});
