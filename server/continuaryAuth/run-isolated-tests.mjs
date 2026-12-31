import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import mysql from "mysql2/promise";

const project = resolve(import.meta.dirname, "../..");
const directory = mkdtempSync(join(tmpdir(), "continuary-auth-backend-tests-"));
const port = 13384;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let dbProcess, connection;
try {
  const init = spawnSync("mariadb-install-db", [`--datadir=${directory}/data`, "--auth-root-authentication-method=normal", "--skip-test-db"], { encoding: "utf8" });
  if (init.status !== 0) throw new Error("Local isolated database initialization failed");
  dbProcess = spawn("/usr/sbin/mariadbd", ["--no-defaults", `--datadir=${directory}/data`, `--socket=${directory}/db.sock`, `--pid-file=${directory}/db.pid`, `--port=${port}`, "--bind-address=127.0.0.1", "--skip-log-bin", "--innodb-buffer-pool-size=64M"], { stdio: ["ignore", "ignore", "pipe"] });
  let errors = ""; dbProcess.stderr.on("data", data => { errors += data.toString(); });
  for (let n = 0; n < 150; n++) {
    if (dbProcess.exitCode !== null) throw new Error(`Isolated database failed (${errors.slice(-500)})`);
    try { connection = await mysql.createConnection({ socketPath: `${directory}/db.sock`, user: "root" }); break; } catch { await sleep(100); }
  }
  if (!connection) throw new Error("Local isolated database readiness timeout");
  await connection.query("CREATE DATABASE continuary_auth_backend_test CHARACTER SET utf8mb4 COLLATE utf8mb4_bin");
  await connection.query("USE continuary_auth_backend_test");
  // Schema-only CREATE statements; no managed row is copied or queried.
  const base = JSON.parse(readFileSync("/home/ubuntu/continuary-auth-verification/staging-base-schema.json", "utf8"));
  for (const table of base.filter(t => ["users", "founding_seat_capacity", "revoked_sessions"].includes(t.name))) await connection.query(table.sql.replaceAll("utf8mb4_0900_ai_ci", "utf8mb4_bin"));
  const ddl = readFileSync(join(project, "drizzle/migrations/continuary_auth_january5.sql"), "utf8");
  for (const statement of ddl.replace(/^\s*--.*$/gm, "").split(/;\s*(?:\n|$)/).map(s => s.trim()).filter(Boolean)) {
    if (!/^CREATE TABLE `continuary_auth_/.test(statement)) throw new Error("Only additive auth CREATE allowed");
    await connection.query(statement);
  }
  await connection.end(); connection = null;
  console.log("[Backend auth tests] Empty local database initialized; no managed data copied; external mail/provider mocked.");
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, CONTINUARY_AUTH_ISOLATED: "1", CONTINUARY_AUTH_TEST_DATABASE_URL: `mysql://root@127.0.0.1:${port}/continuary_auth_backend_test`, DATABASE_URL: `mysql://root@127.0.0.1:${port}/continuary_auth_backend_test`, JWT_SECRET: "synthetic-legacy-session-test-key-32-characters-only", MCP_OAUTH_SIGNING_SECRET: "synthetic-mcp-session-test-key-32-characters-only", CONTINUARY_AUTH_SECRET: "isolated-auth-test-purpose-key-32-characters-only", VITE_APP_ID: "synthetic-project", OWNER_OPEN_ID: "AUTH-TEST-OWNER", OAUTH_SERVER_URL: "https://oauth.invalid", VITE_OAUTH_PORTAL_URL: "https://manus.im" };
  const child = spawn("node", ["node_modules/pnpm/bin/pnpm.cjs", "exec", "vitest", "run", "server/continuaryAuth/security.test.ts", "server/continuaryAuth/auth.integration.test.ts"], { cwd: project, env, stdio: "inherit" });
  process.exitCode = await new Promise(resolve => child.once("exit", resolve)) ?? 1;
} catch (error) {
  console.error("[Backend auth tests]", error.message);
  process.exitCode = 1;
} finally {
  await connection?.end().catch(() => {});
  if (dbProcess?.exitCode === null) { dbProcess.kill("SIGTERM"); await Promise.race([new Promise(resolve => dbProcess.once("exit", resolve)), sleep(5000)]); if (dbProcess.exitCode === null) dbProcess.kill("SIGKILL"); }
  rmSync(directory, { recursive: true, force: true });
}
