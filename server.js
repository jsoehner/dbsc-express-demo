import fs from "fs";
import express from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import cors from "cors";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import Database from "better-sqlite3";
import { dbsc } from "@dbsc-toolkit/better-auth";
import { dbsc as dbscMiddleware, requireProof, captureProofBody } from "dbsc-toolkit/express";
import { createBetterAuthStorageAdapter } from "@dbsc-toolkit/better-auth/internal";
import { toNodeHandler } from "better-auth/node";
import path from "node:path";
import { createRequire } from "node:module";
import https from "node:https";
import tls from "node:tls";
import pino from "pino";
import pinoHttp from "pino-http";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

const require = createRequire(import.meta.url);

fs.mkdirSync("logs", { recursive: true });
const logStream = fs.createWriteStream("logs/security.log", { flags: "a" });
const securityLogger = pino({ level: "info" }, logStream);

const logger = pino({ level: process.env.LOG_LEVEL || "info" });
const app = express();

// FIPS 204 ML-DSA-65 runtime keypair for signing security audit events
const pqcAuditKeys = ml_dsa65.keygen();
const PQC_TLS_CURVES = "X25519MLKEM768:X25519:P-256:P-384";

const supportsHybridPqcTls = (() => {
  try {
    tls.createSecureContext({ ecdhCurve: PQC_TLS_CURVES });
    return true;
  } catch {
    return false;
  }
})();

// Security Logger for auth events with ML-DSA-65 (FIPS 204) integrity signature
const logAuthEvent = (event) => {
  const payload = { ...event, timestamp: new Date().toISOString() };
  const sig = ml_dsa65.sign(new TextEncoder().encode(JSON.stringify(payload)), pqcAuditKeys.secretKey);
  securityLogger.info({
    ...payload,
    pqcAlgorithm: "ML-DSA-65",
    pqcSignature: Buffer.from(sig).toString("base64"),
  });
};

// Set up structured logging for HTTP requests
app.use(pinoHttp({ logger }));

// Apply security headers
app.use(helmet());

// Apply CORS restrictions
app.use(cors({
  origin: process.env.BASE_URL || "https://localhost:3000",
  credentials: true
}));

// Apply Rate Limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 300, // Limit each IP to 300 requests per 15 minutes
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  message: { error: "Too many requests, please try again later." },
});
app.use(limiter);

app.use(captureProofBody({ limit: 10 * 1024 })); // Preserve raw body bytes for DBSC proof verification
app.use(express.json({ limit: '10kb' })); // Limit JSON payload size
app.use(cookieParser());
app.use(express.static("public"));

const dbPath = process.env.DATABASE_URL || "db.sqlite";
fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");

// Set up periodic session cleanup for GDPR compliance / Data Retention
// Better Auth handles basic expiration on-access, but this actively purges the database.
setInterval(() => {
  try {
    const cutoff = Math.floor(Date.now() / 1000);
    // Better Auth stores expiresAt as an integer timestamp or ISO string depending on the adapter.
    // Better Auth may store expiresAt as a unix-seconds integer or an ISO-8601
    // string depending on the adapter version. Handle both formats and never
    // purge rows whose timestamp cannot be parsed (CAST failure => no match).
    const stmt = db.prepare(
      "DELETE FROM session WHERE (typeof(expiresAt) = 'integer' AND expiresAt < ?)" +
      " OR (typeof(expiresAt) = 'text' AND strftime('%s', expiresAt) IS NOT NULL AND CAST(strftime('%s', expiresAt) AS INTEGER) < ?)"
    );
    const result = stmt.run(cutoff, cutoff);
    if (result && result.changes > 0) {
      logAuthEvent({ event: "session_cleanup", purged: result.changes });
    }
  } catch (err) {
    logger.error({ err }, "Failed to clean up expired sessions");
  }
}, 1000 * 60 * 60).unref(); // Run every hour without keeping event loop alive

// C1 fix (security-audit-report.md §4.1): Better Auth falls back to a public
// default secret when none is configured, and only throws when NODE_ENV=production.
// Require a real secret at runtime so the default can never engage. Build-time
// migrations (MIGRATION=1) sign nothing, so they are exempt.
const authSecret = process.env.BETTER_AUTH_SECRET;
if (!process.env.MIGRATION && (!authSecret || authSecret.length < 32)) {
  throw new Error(
    "BETTER_AUTH_SECRET must be set to a random string of at least 32 characters. " +
    "Without it, Better Auth uses a public default secret that allows session forgery."
  );
}

// Initialize Better Auth with DBSC plugin
export const auth = betterAuth({
  secret: authSecret,
  baseURL: process.env.BASE_URL || "https://localhost:3000",
  database: db,
  emailAndPassword: {
    enabled: true,
    // M2 fix (piolium M2-signup-user-enumeration): disabling auto sign-in makes
    // Better Auth return a generic, timing-mitigated response for already-registered
    // emails instead of a distinguishable 422, closing the pre-auth account-existence
    // oracle. The client establishes the session via an explicit sign-in after sign-up.
    autoSignIn: false,
  },
  rateLimit: {
    enabled: process.env.NODE_ENV !== "development",
  },
  session: {
    cookieCache: {
      enabled: true,
    },
    cookie: {
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
    },
  },
  user: {
    deleteUser: {
      enabled: true,
    },
  },
  databaseHooks: {
    session: {
      create: {
        after: async (session) => {
          logAuthEvent({ event: "session_created", userId: session.userId, sessionId: session.id });
        },
      },
      delete: {
        after: async (session) => {
          logAuthEvent({ event: "session_deleted", sessionId: session.id });
        },
      },
    },
    user: {
      create: {
        after: async (user) => {
          logAuthEvent({ event: "user_registered", userId: user.id });
        },
      },
    },
  },
  plugins: [dbsc({
    onEvent: (evt) => {
      console.log(`\n🔒 [TPM/DBSC Event] type=${evt.type} tier=${evt.tier} session=${evt.sessionId}`);
      if (evt.reason) console.log(`   -> Reason: ${evt.reason}`);
      if (evt.algorithm) console.log(`   -> Algorithm: ${evt.algorithm}`);
    }
  })],
});

// Ensure Better Auth & DBSC SQLite tables exist automatically (both build-time and runtime)
const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(auth.options);
if (toBeCreated.length > 0 || toBeAdded.length > 0) {
  logger.info(
    { toBeCreated: toBeCreated.map((t) => t.table), toBeAdded: toBeAdded.map((t) => t.table) },
    "Applying Better Auth & DBSC database migrations"
  );
  await runMigrations();
}

// Create storage adapter for the middleware
const ctx = await auth.$context;
const storage = createBetterAuthStorageAdapter(ctx.adapter, ctx.internalAdapter);

// Apply DBSC middleware
// Reads the bound cookie + sets the per-request tier on res.locals.dbsc
app.use(dbscMiddleware({ storage }));

// Apply specific rate limiting for authentication endpoints
const authLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 100, // Allow interactive DBSC registration, challenge, refresh, and auth flows
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many authentication requests, please try again later." },
});
app.use("/api/auth", authLimiter);
// M2 fix: per-destination rate limiting for sign-up to slow targeted
// enumeration and credential-list preparation (defense-in-depth; the generic
// sign-up response above already removes the existence oracle).
const signUpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    return email || ipKeyGenerator(req.ip || "");
  },
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many sign-up attempts, please try again later." },
});
app.post("/api/auth/sign-up/email", signUpLimiter);

// Account deletion route (GDPR Compliance) — mounted before Better Auth catch-all and guarded by DBSC proof
app.post("/api/auth/delete-account", requireProof(), async (req, res) => {
  try {
    const session = await auth.api.getSession({ headers: req.headers });
    if (!session) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    await auth.api.deleteUser({ headers: req.headers, body: {} });
    logAuthEvent({ event: "account_deleted", userId: session.user.id });
    res.json({ message: "Account deleted successfully" });
  } catch (err) {
    logger.error({ err }, "Failed to delete account");
    const isDev = process.env.NODE_ENV === "development";
    res.status(500).json({ error: isDev ? (err.message || "Internal Server Error") : "Internal Server Error" });
  }
});

// Mount Better Auth API routes (this also mounts /api/auth/dbsc/* routes)
app.use("/api/auth", toNodeHandler(auth));

// Serve the polyfill SDK for the client
const clientDir = path.join(path.dirname(require.resolve("dbsc-toolkit/package.json")), "dist", "client");
app.use("/dbsc-client", express.static(clientDir));

// Health check endpoint for container readiness/liveness probes
app.get("/health", (req, res) => {
  try {
    db.prepare("SELECT 1").get();
    res.json({ status: "ok", db: "connected" });
  } catch (err) {
    logger.error({ err }, "Health check failed");
    res.status(503).json({ status: "error", db: "disconnected" });
  }
});

// Post-Quantum Cryptography (PQC) runtime posture endpoint
app.get("/api/crypto/pqc-status", (req, res) => {
  res.json({
    tlsKeyExchange: supportsHybridPqcTls ? "X25519MLKEM768" : "X25519",
    tlsHybridPqcSupported: supportsHybridPqcTls,
    auditSignatureAlgorithm: "ML-DSA-65",
    auditSignatureStandard: "NIST FIPS 204",
    auditPublicKey: Buffer.from(pqcAuditKeys.publicKey).toString("base64"),
    dbscSessionBinding: "ECDSA-P256 / RSA-2048 (Hardware TPM / WebCrypto - awaiting W3C DBSC PQC)",
  });
});
// Guard routes that require device-bound proof using requireProof()
app.get("/me", requireProof(), (req, res) => {
  res.json({ message: "Protected route accessed", dbsc: res.locals.dbsc || null });
});

// Global Error Handler
app.use((err, req, res, next) => {
  logger.error({ err }, "Unhandled error");
  const isDev = process.env.NODE_ENV === "development";
  
  // Sanitize error message unless explicitly in development
  const errorMessage = isDev ? (err.message || "An unexpected error occurred") : "Internal Server Error";
  
  res.status(err.status || 500).json({
    error: errorMessage,
    requestId: req.headers["x-request-id"] || "n/a",
    // Stack traces are logged server-side only
    stack: undefined,
  });
});

// Validate TLS file paths at startup (defense-in-depth against path traversal / non-TLS file reads)
const ALLOWED_TLS_EXTS = new Set([".key", ".pem", ".crt", ".cert"]);
const resolveTlsFilePath = (rawPath, label) => {
  if (!rawPath || typeof rawPath !== "string" || rawPath.includes("\0")) {
    throw new Error(`Invalid ${label} path`);
  }
  const appRoot = path.resolve(process.cwd());
  const resolved = path.resolve(appRoot, rawPath);
  if (!path.isAbsolute(rawPath)) {
    const rel = path.relative(appRoot, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`${label} relative path escapes application directory`);
    }
  }
  const ext = path.extname(resolved).toLowerCase();
  if (!ALLOWED_TLS_EXTS.has(ext)) {
    throw new Error(`${label} must have a valid TLS extension (${[...ALLOWED_TLS_EXTS].join(", ")})`);
  }
  if (!fs.existsSync(resolved)) {
    return null;
  }
  const realPath = fs.realpathSync(resolved);
  const stat = fs.statSync(realPath);
  if (!stat.isFile()) {
    throw new Error(`${label} is not a regular file`);
  }
  return realPath;
};

export { app, db };

// Start HTTPS server only if not running migrations
if (!process.env.MIGRATION) {
  const defaultKey = fs.existsSync("certs/server.key") ? "certs/server.key" : "server.key";
  const defaultCert = fs.existsSync("certs/server.cert") ? "certs/server.cert" : "server.cert";
  const keyPath = resolveTlsFilePath(process.env.HTTPS_KEY_PATH || defaultKey, "HTTPS_KEY_PATH");
  const certPath = resolveTlsFilePath(process.env.HTTPS_CERT_PATH || defaultCert, "HTTPS_CERT_PATH");

  if (!keyPath || !certPath) {
    console.error(`❌ SSL Certificates not found. Please provide HTTPS_KEY_PATH and HTTPS_CERT_PATH or place certs in certs/`);
    process.exit(1);
  }

  const options = {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
    minVersion: "TLSv1.2",
    ...(supportsHybridPqcTls ? { ecdhCurve: PQC_TLS_CURVES } : {}),
  };

  const port = Number(process.env.PORT) || 3000;
  https.createServer(options, app).listen(port, () => {
    const hostname = new URL(process.env.BASE_URL || `https://localhost:${port}`).hostname;
    console.log(`DBSC demo running on https://${hostname}:${port}`);
    console.log(`PQC TLS Hybrid Key Exchange (X25519MLKEM768): ${supportsHybridPqcTls ? "ENABLED" : "FALLBACK"}`);
    console.log("NOTE: You will need to accept the self-signed certificate warning in your browser.");
  });
}
