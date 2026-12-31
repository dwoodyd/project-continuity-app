import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, createHash } from "node:crypto";

// Preview-only launcher. Never inherits DATABASE_URL or live integration keys.
// A verified backup and explicit private staging plan are prerequisites.
const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(project, "package.json"));
const mysql = require("mysql2/promise");
const evidence = "/home/ubuntu/continuary-auth-verification";
const stage = "/home/ubuntu/continuary-auth-staging";
const planPath = join(evidence, "stage-plan.json");
const backup = JSON.parse(readFileSync(join(evidence, "backup-restore-result.json"), "utf8"));
if (backup.status !== "passed" || !backup.restoreValidation?.passed || backup.managedWrites !== 0) {
  throw new Error("A verified read-only backup and offline restore are required.");
}
const plan = JSON.parse(readFileSync(planPath, "utf8"));
if (!Array.isArray(plan.migrations) || !plan.migrations.length || !Array.isArray(plan.initializationSql)) {
  throw new Error("The explicit additive staging plan is missing.");
}
const dbName = "continuary_auth_stage";
const dbPort = 13383;
const appPort = Number(process.env.PORT || 3000);
if (!Number.isInteger(appPort) || appPort < 1024 || appPort === dbPort) throw new Error("Invalid staging app port.");
mkdirSync(stage, { recursive: true, mode: 0o700 });
chmodSync(stage, 0o700);
const data = join(stage, "data");
const socket = join(stage, "db.sock");
const stamp = join(stage, "initialized.json");
const secretsFile = join(stage, "runtime-private.json");
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms));
let dbProcess, appProcess, connection;
let stopping = false;
function launch(command, args, env) {
  const child = spawn(command, args, { cwd: project, env, stdio: ["ignore", "inherit", "inherit"] });
  child.on("error", error => console.error("[Auth staging] Child launch failure", error.code));
  return child;
}
async function stop(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  for (let i = 0; i < 40 && child.exitCode === null; i++) await sleep(100);
  if (child.exitCode === null) child.kill("SIGKILL");
}
async function cleanup() {
  if (stopping) return;
  stopping = true;
  await connection?.end().catch(() => {});
  await stop(appProcess);
  await stop(dbProcess);
}
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, async () => { await cleanup(); process.exit(0); });
const quote = name => {
  if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(name)) throw new Error("Unexpected schema identifier.");
  return `\`${name}\``;
};
try {
  if (!existsSync(join(data, "mysql"))) {
    mkdirSync(data, { recursive: true, mode: 0o700 });
    const init = spawnSync("mariadb-install-db", [`--datadir=${data}`, "--auth-root-authentication-method=normal", "--skip-test-db"], { encoding: "utf8" });
    if (init.status !== 0) throw new Error("Synthetic database initialization failed.");
  }
  dbProcess = launch("/usr/sbin/mariadbd", ["--no-defaults", `--datadir=${data}`, `--socket=${socket}`, `--port=${dbPort}`, "--bind-address=127.0.0.1", `--pid-file=${stage}/db.pid`, "--skip-log-bin", "--innodb-buffer-pool-size=64M", "--max-connections=60"], { PATH: process.env.PATH, HOME: process.env.HOME });
  for (let i = 0; i < 120; i++) {
    if (dbProcess.exitCode !== null) throw new Error("Synthetic database exited before readiness.");
    try { connection = await mysql.createConnection({ socketPath: socket, user: "root" }); break; } catch { await sleep(200); }
  }
  if (!connection) throw new Error("Synthetic database readiness timeout.");
  const migrationSources = plan.migrations.map(relative => {
    const full = resolve(project, relative);
    if (!full.startsWith(join(project, "drizzle") + "/") || !full.endsWith(".sql")) throw new Error("Unapproved staging migration path.");
    return { path: relative, sql: readFileSync(full, "utf8") };
  });
  const digest = createHash("sha256").update(JSON.stringify(migrationSources)).update(JSON.stringify(plan.initializationSql)).digest("hex");
  if (!existsSync(stamp)) {
    const [existing] = await connection.query("SHOW DATABASES LIKE ?", [dbName]);
    if (existing.length) throw new Error("An unstamped staging database already exists; inspect rather than overwriting it.");
    await connection.query(`CREATE DATABASE ${quote(dbName)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await connection.query(`USE ${quote(dbName)}`);
    await connection.query("SET FOREIGN_KEY_CHECKS=0");
    const schemas = JSON.parse(readFileSync(join(evidence, "staging-base-schema.json"), "utf8"));
    for (const table of schemas) {
      quote(table.name);
      if (!/^CREATE TABLE /i.test(table.sql)) throw new Error("Expected schema-only CREATE TABLE.");
      await connection.query(table.sql.replaceAll("utf8mb4_0900_ai_ci", "utf8mb4_unicode_ci"));
    }
    for (const migration of migrationSources) {
      const statements = migration.sql.replace(/^\s*--.*$/gm, "").split(/;\s*(?:\n|$)/).map(value => value.trim()).filter(Boolean);
      for (const statement of statements) {
        // Only new auth tables are permitted. No existing member-table changes.
        const match = statement.match(/^CREATE TABLE(?: IF NOT EXISTS)?\s+`?([A-Za-z_][A-Za-z_0-9]*)`?/i);
        if (!match || !/^(continuary_auth_|continuary_email_|auth_)/.test(match[1])) throw new Error("Staging migration must only create additive authentication tables.");
        await connection.query(statement);
      }
    }
    await connection.query("SET FOREIGN_KEY_CHECKS=1");
    for (const sql of plan.initializationSql) {
      if (typeof sql !== "string" || !/^INSERT\s/i.test(sql) || /\b(DROP|TRUNCATE|DELETE|ALTER)\b/i.test(sql)) throw new Error("Only explicit synthetic initialization inserts are allowed.");
      await connection.query(sql);
    }
    writeFileSync(stamp, JSON.stringify({ syntheticOnly: true, managedRowsCopied: 0, baseTables: schemas.length, migrationDigest: digest, initializedAt: new Date().toISOString() }, null, 2) + "\n", { mode: 0o600 });
    console.log(`[Auth staging] Initialized ${schemas.length} empty base tables and additive auth schema; zero managed member rows copied.`);
  } else {
    const prior = JSON.parse(readFileSync(stamp, "utf8"));
    if (prior.syntheticOnly !== true || prior.managedRowsCopied !== 0 || prior.migrationDigest !== digest) throw new Error("Staging schema changed; inspect and explicitly prepare a fresh isolated stage.");
  }
  await connection.end(); connection = undefined;
  let runtime;
  if (existsSync(secretsFile)) runtime = JSON.parse(readFileSync(secretsFile, "utf8"));
  else {
    runtime = { jwt: randomBytes(32).toString("hex"), mcp: randomBytes(32).toString("hex"), auth: randomBytes(32).toString("hex") };
    writeFileSync(secretsFile, JSON.stringify(runtime) + "\n", { mode: 0o600 });
  }
  for (const value of Object.values(runtime)) if (typeof value !== "string" || value.length < 32) throw new Error("Invalid private staging signing key.");
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", PORT: String(appPort),
    DATABASE_URL: `mysql://root@127.0.0.1:${dbPort}/${dbName}`,
    JWT_SECRET: runtime.jwt, MANUS_JWT_SECRET: runtime.jwt,
    MCP_OAUTH_SIGNING_SECRET: runtime.mcp, CONTINUARY_AUTH_SECRET: runtime.auth,
    VITE_APP_ID: process.env.VITE_APP_ID || process.env.MANUS_PROJECT_ID,
    MANUS_PROJECT_ID: process.env.MANUS_PROJECT_ID || process.env.VITE_APP_ID,
    VITE_APP_TITLE: "Continuary staging", OWNER_OPEN_ID: plan.ownerOpenId || "AUTH-STAGING-OWNER",
    OAUTH_SERVER_URL: process.env.OAUTH_SERVER_URL,
    VITE_OAUTH_PORTAL_URL: process.env.VITE_OAUTH_PORTAL_URL,
    MANUS_OAUTH_API_URL: process.env.MANUS_OAUTH_API_URL,
    MANUS_OAUTH_PORTAL_URL: process.env.MANUS_OAUTH_PORTAL_URL,
    SINGLE_INSTANCE_OK: "true", DECIDE_TEST_ISOLATED: "1", CONTINUARY_AUTH_ISOLATED: "1",
    DECIDE_VERIFY_BASE: `http://127.0.0.1:${appPort}`,
    AUTH_VERIFY_BASE: `http://127.0.0.1:${appPort}`,
    AUTH_VERIFY_OUT: evidence,
  };
  // Optional test-only preload substitutes ONLY the external mail transport.
  const nodeArgs = [];
  if (plan.mailPreload) {
    const preload = resolve(plan.mailPreload);
    if (!preload.startsWith(evidence + "/") || !existsSync(preload)) throw new Error("Unapproved external-mail fixture preload.");
    nodeArgs.push("--import", preload);
    env.RESEND_API_KEY = "re_isolated_synthetic_transport_only";
  }
  nodeArgs.push("dist/index.js");
  appProcess = launch("node", nodeArgs, env);
  dbProcess.on("exit", () => { if (!stopping) { console.error("[Auth staging] Database stopped; stopping app fail-closed."); cleanup().then(() => process.exit(1)); } });
  const code = await new Promise(resolvePromise => appProcess.once("exit", resolvePromise));
  if (!stopping && code !== 0) throw new Error("Staging app exited unsuccessfully.");
} catch (error) {
  console.error("[Auth staging]", error.message);
  process.exitCode = 1;
} finally { await cleanup(); }
