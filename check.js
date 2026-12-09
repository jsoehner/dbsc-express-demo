import Database from "better-sqlite3";

// Development-only inspection tool: dumps session tokens and bound keys to
// stdout. Refuse to run in production so secrets can never reach production
// logs.
if (process.env.NODE_ENV === "production") {
    console.error(
        "check.js is a development diagnostic tool and refuses to run when NODE_ENV=production.",
    );
    process.exit(1);
}
const db = new Database("db.sqlite");
console.log("dbscSession:", db.prepare("SELECT * FROM dbscSession").all());
console.log("dbscBoundKey:", db.prepare("SELECT * FROM dbscBoundKey").all());
