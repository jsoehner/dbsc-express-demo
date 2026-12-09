# --- Builder Stage ---
FROM node:26-alpine AS builder

WORKDIR /app
# Build tools for better-sqlite3 native compilation (node-gyp)
RUN apk add --no-cache python3 make g++

# Copy package files and install all dependencies (including dev)
COPY package*.json ./
RUN npm ci

# Copy application files needed for certs/migrations
COPY . .

# Create a data directory and set permissions
RUN mkdir -p data && chown node:node data

# Set the database URL for the build process
ENV DATABASE_URL=./data/db.sqlite

# Run migrations to generate the local SQLite database
RUN MIGRATION=1 node -e "import('./server.js')"

# --- Runner Stage ---
FROM node:26-alpine AS runner

WORKDIR /app

# Install openssl for runtime certificate generation
RUN apk add --no-cache openssl

# Upgrade bundled npm to fix CVEs in npm's bundled tar/glob/minimatch
# Upgrade bundled npm to fix CVEs in npm's bundled tar/glob/minimatch.
# Pinned to an exact version so builds are reproducible and the upgrade
# cannot silently pull a newer (unvetted) release. Bump deliberately after
# reviewing the changelog; see .trivyignore for accepted bundled-dep CVEs.
RUN npm install -g npm@12.2.3

# Set ownership of the working directory and runtime directories
RUN mkdir -p data certs logs && chown -R node:node /app

# Switch to the non-root user early
USER node

# Copy files from builder with correct ownership (no baked TLS private keys)
COPY --chown=node:node package*.json ./
COPY --chown=node:node --from=builder /app/node_modules ./node_modules
COPY --chown=node:node --from=builder /app/public ./public
COPY --chown=node:node --from=builder /app/server.js ./server.js
COPY --chown=node:node --from=builder /app/data/db.sqlite ./data/db.sqlite

# Set the database URL for the runner
ENV DATABASE_URL=./data/db.sqlite

# Fix M1 (security-audit-report.md §4.2): sanitize error responses and enable
# production-mode behavior (Better Auth rate limiting, default-secret guard).
ENV NODE_ENV=production

# Expose port 3000
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "import('node:https').then(({default:h})=>{const r=h.request({hostname:'localhost',port:3000,path:'/health',rejectUnauthorized:false},res=>process.exit(res.statusCode===200?0:1));r.on('error',()=>process.exit(1));r.end();})"

# Generate ephemeral localhost TLS cert/key at runtime if none were mounted, then start server
CMD ["sh", "-c", "if [ ! -f \"${HTTPS_KEY_PATH:-certs/server.key}\" ] || [ ! -f \"${HTTPS_CERT_PATH:-certs/server.cert}\" ]; then openssl req -nodes -new -x509 -keyout certs/server.key -out certs/server.cert -days 365 -subj '/CN=localhost' && chmod 600 certs/server.key; fi && exec node server.js"]
