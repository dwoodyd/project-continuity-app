import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  DatabasePoolOverloadedError,
  DEFAULT_DATABASE_POOL_ACQUIRE_TIMEOUT_MS,
  DEFAULT_DATABASE_POOL_CONNECTION_LIMIT,
  DEFAULT_DATABASE_POOL_QUEUE_LIMIT,
  getDatabasePoolPolicy,
  isDatabasePoolOverloaded,
} from "./_core/databasePool";
import { publicProcedure, router } from "./_core/trpc";

const envKeys = [
  "DATABASE_POOL_CONNECTION_LIMIT",
  "DATABASE_POOL_QUEUE_LIMIT",
  "DATABASE_POOL_ACQUIRE_TIMEOUT_MS",
  "DATABASE_POOL_CONNECT_TIMEOUT_MS",
  "DATABASE_POOL_IDLE_TIMEOUT_MS",
] as const;
const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of envKeys) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

describe("bounded database pool policy", () => {
  it("uses an explicit larger pool with a finite queue and acquisition deadline", () => {
    const policy = getDatabasePoolPolicy();
    expect(policy.connectionLimit).toBe(DEFAULT_DATABASE_POOL_CONNECTION_LIMIT);
    expect(policy.queueLimit).toBe(DEFAULT_DATABASE_POOL_QUEUE_LIMIT);
    expect(policy.acquireTimeoutMs).toBe(DEFAULT_DATABASE_POOL_ACQUIRE_TIMEOUT_MS);
    expect(policy.connectionLimit).toBeGreaterThan(10);
    expect(policy.queueLimit).toBeGreaterThan(0);
  });

  it("accepts only bounded production overrides", () => {
    process.env.DATABASE_POOL_CONNECTION_LIMIT = "24";
    process.env.DATABASE_POOL_QUEUE_LIMIT = "80";
    process.env.DATABASE_POOL_ACQUIRE_TIMEOUT_MS = "3500";
    expect(getDatabasePoolPolicy()).toMatchObject({
      connectionLimit: 24,
      queueLimit: 80,
      acquireTimeoutMs: 3500,
    });

    process.env.DATABASE_POOL_CONNECTION_LIMIT = "5000";
    process.env.DATABASE_POOL_QUEUE_LIMIT = "-1";
    expect(getDatabasePoolPolicy()).toMatchObject({
      connectionLimit: DEFAULT_DATABASE_POOL_CONNECTION_LIMIT,
      queueLimit: DEFAULT_DATABASE_POOL_QUEUE_LIMIT,
    });
  });

  it("labels overloads so callers can fail fast instead of timing out", () => {
    const error = new DatabasePoolOverloadedError("database pool queue is full");
    expect(error.code).toBe("DATABASE_POOL_OVERLOADED");
    expect(isDatabasePoolOverloaded(error)).toBe(true);
    expect(isDatabasePoolOverloaded({ code: "DATABASE_POOL_OVERLOADED" })).toBe(true);
    expect(isDatabasePoolOverloaded(new Error("other"))).toBe(false);
  });

  it("translates pool overloads into the client's bounded retry channel", async () => {
    const probeRouter = router({
      read: publicProcedure.query(() => {
        throw new DatabasePoolOverloadedError("queue full");
      }),
    });
    await expect(probeRouter.createCaller({} as never).read()).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: "The database is busy. Please retry shortly.",
    });
  });

  it("replaces Drizzle's implicit URL pool with the bounded client", () => {
    const dbSource = fs.readFileSync(path.resolve("server/db.ts"), "utf8");
    const poolSource = fs.readFileSync(path.resolve("server/_core/databasePool.ts"), "utf8");
    expect(dbSource).toContain("createBoundedDatabasePool(process.env.DATABASE_URL)");
    expect(poolSource).toContain("connectionLimit: policy.connectionLimit");
    expect(poolSource).toContain("waitForConnections: false");
    expect(poolSource).toContain("Database pool acquisition exceeded");
  });
});
