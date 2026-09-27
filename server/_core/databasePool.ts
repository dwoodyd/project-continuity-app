import mysql from "mysql2/promise";
import type { Pool, PoolConnection, PoolOptions } from "mysql2/promise";

/**
 * Per-process limits. WebDev Autoscale may run up to five stateless instances,
 * so these values deliberately leave TiDB headroom while stopping one instance
 * from converting a burst into an unbounded in-memory waiter list.
 */
export const DEFAULT_DATABASE_POOL_CONNECTION_LIMIT = 20;
export const DEFAULT_DATABASE_POOL_QUEUE_LIMIT = 50;
export const DEFAULT_DATABASE_POOL_ACQUIRE_TIMEOUT_MS = 5_000;
export const DEFAULT_DATABASE_POOL_CONNECT_TIMEOUT_MS = 5_000;
export const DEFAULT_DATABASE_POOL_IDLE_TIMEOUT_MS = 60_000;

type PoolPolicy = {
  connectionLimit: number;
  queueLimit: number;
  acquireTimeoutMs: number;
  connectTimeoutMs: number;
  idleTimeoutMs: number;
};

type PoolPolicyOverrides = Partial<PoolPolicy>;

type PoolTelemetry = {
  active: number;
  queued: number;
  connectionLimit: number;
  queueLimit: number;
  acquireTimeoutMs: number;
};

type PendingAcquire = {
  settled: boolean;
  resolve: (connection: PoolConnection) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class DatabasePoolOverloadedError extends Error {
  readonly code = "DATABASE_POOL_OVERLOADED";

  constructor(message: string) {
    super(message);
    this.name = "DatabasePoolOverloadedError";
  }
}

function numberFromEnv(name: string, fallback: number, minimum: number, maximum: number): number {
  const value = Number(process.env[name]);
  if (!Number.isInteger(value) || value < minimum || value > maximum) return fallback;
  return value;
}

export function getDatabasePoolPolicy(overrides: PoolPolicyOverrides = {}): PoolPolicy {
  const connectionLimit = overrides.connectionLimit
    ?? numberFromEnv("DATABASE_POOL_CONNECTION_LIMIT", DEFAULT_DATABASE_POOL_CONNECTION_LIMIT, 1, 50);
  const queueLimit = overrides.queueLimit
    ?? numberFromEnv("DATABASE_POOL_QUEUE_LIMIT", DEFAULT_DATABASE_POOL_QUEUE_LIMIT, 0, 500);
  const acquireTimeoutMs = overrides.acquireTimeoutMs
    ?? numberFromEnv("DATABASE_POOL_ACQUIRE_TIMEOUT_MS", DEFAULT_DATABASE_POOL_ACQUIRE_TIMEOUT_MS, 250, 30_000);
  const connectTimeoutMs = overrides.connectTimeoutMs
    ?? numberFromEnv("DATABASE_POOL_CONNECT_TIMEOUT_MS", DEFAULT_DATABASE_POOL_CONNECT_TIMEOUT_MS, 250, 30_000);
  const idleTimeoutMs = overrides.idleTimeoutMs
    ?? numberFromEnv("DATABASE_POOL_IDLE_TIMEOUT_MS", DEFAULT_DATABASE_POOL_IDLE_TIMEOUT_MS, 1_000, 300_000);

  return { connectionLimit, queueLimit, acquireTimeoutMs, connectTimeoutMs, idleTimeoutMs };
}

/**
 * Creates a bounded async admission layer in front of mysql2's physical pool.
 * mysql2's URL shorthand defaults to ten connections and an unlimited queue;
 * this layer has an explicit ceiling and fails waiters quickly instead of letting
 * HTTP requests accumulate until the host deadline.
 */
export function createBoundedDatabasePool(
  databaseUrl: string,
  overrides: PoolPolicyOverrides = {},
): Pool & { getTelemetry: () => PoolTelemetry } {
  const policy = getDatabasePoolPolicy(overrides);
  const rawPool = mysql.createPool({
    uri: databaseUrl,
    connectionLimit: policy.connectionLimit,
    // The wrapper owns queueing and timeouts so mysql2 cannot create an unbounded queue.
    waitForConnections: false,
    queueLimit: 0,
    maxIdle: Math.min(5, policy.connectionLimit),
    idleTimeout: policy.idleTimeoutMs,
    connectTimeout: policy.connectTimeoutMs,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
  });

  let active = 0;
  const pending: PendingAcquire[] = [];

  const telemetry = (): PoolTelemetry => ({
    active,
    queued: pending.filter((entry) => !entry.settled).length,
    connectionLimit: policy.connectionLimit,
    queueLimit: policy.queueLimit,
    acquireTimeoutMs: policy.acquireTimeoutMs,
  });

  const releaseSlot = () => {
    active = Math.max(0, active - 1);
    drain();
  };

  const wrapConnection = (connection: PoolConnection): PoolConnection => {
    let released = false;
    const releaseOnce = () => {
      if (released) return;
      released = true;
      connection.release();
      releaseSlot();
    };

    // Drizzle's streaming iterator accesses `.connection.end()`. Preserve the
    // release semantic there too, so a streamed query cannot leak an admission slot.
    const rawConnection = new Proxy(connection.connection, {
      get(target, prop, receiver) {
        if (prop === "end" || prop === "destroy") return releaseOnce;
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    return new Proxy(connection, {
      get(target, prop, receiver) {
        if (prop === "release") return releaseOnce;
        if (prop === "connection") return rawConnection;
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };

  const startAcquire = (entry: PendingAcquire) => {
    active += 1;
    rawPool.getConnection()
      .then((connection) => {
        if (entry.settled) {
          connection.release();
          releaseSlot();
          return;
        }
        entry.settled = true;
        clearTimeout(entry.timer);
        entry.resolve(wrapConnection(connection));
      })
      .catch((error: unknown) => {
        if (!entry.settled) {
          entry.settled = true;
          clearTimeout(entry.timer);
          entry.reject(error instanceof Error ? error : new Error(String(error)));
        }
        releaseSlot();
      });
  };

  const drain = () => {
    while (active < policy.connectionLimit && pending.length > 0) {
      const entry = pending.shift()!;
      if (entry.settled) continue;
      startAcquire(entry);
    }
  };

  const getConnection = (): Promise<PoolConnection> => new Promise((resolve, reject) => {
    const entry: PendingAcquire = {
      settled: false,
      resolve,
      reject,
      timer: setTimeout(() => {
        if (entry.settled) return;
        entry.settled = true;
        reject(new DatabasePoolOverloadedError(
          `Database pool acquisition exceeded ${policy.acquireTimeoutMs}ms. Please retry shortly.`,
        ));
      }, policy.acquireTimeoutMs),
    };

    if (active < policy.connectionLimit) {
      startAcquire(entry);
      return;
    }

    const queued = pending.filter((candidate) => !candidate.settled).length;
    if (queued >= policy.queueLimit) {
      entry.settled = true;
      clearTimeout(entry.timer);
      reject(new DatabasePoolOverloadedError(
        `Database pool queue is full (${policy.queueLimit} waiting requests). Please retry shortly.`,
      ));
      return;
    }

    pending.push(entry);
  });

  const withConnection = async <T>(operation: (connection: PoolConnection) => Promise<T>): Promise<T> => {
    const connection = await getConnection();
    try {
      return await operation(connection);
    } finally {
      connection.release();
    }
  };

  const client = new Proxy(rawPool as Pool & { getTelemetry: () => PoolTelemetry }, {
    get(target, prop, receiver) {
      if (prop === "getConnection") return getConnection;
      if (prop === "getTelemetry") return telemetry;
      if (prop === "query") {
        return async (...args: Parameters<Pool["query"]>) => withConnection((connection) => connection.query(...args));
      }
      if (prop === "execute") {
        return async (...args: Parameters<Pool["execute"]>) => withConnection((connection) => connection.execute(...args));
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  return client;
}

export function isDatabasePoolOverloaded(error: unknown): error is DatabasePoolOverloadedError {
  let current: unknown = error;
  const visited = new Set<unknown>();
  while (current && typeof current === "object" && !visited.has(current)) {
    visited.add(current);
    if (
      current instanceof DatabasePoolOverloadedError
      || (current as { code?: unknown }).code === "DATABASE_POOL_OVERLOADED"
    ) {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
