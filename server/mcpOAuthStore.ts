import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { createHash, randomUUID } from "crypto";
import {
  mcpAuthorizationCodes,
  mcpAuthorizationRequests,
  mcpOAuthClients,
  mcpOAuthGrants,
  mcpRefreshTokens,
} from "../drizzle/schema";
import { getDb } from "./db";

export const MCP_SCOPE = "resume_point";
export const MCP_RESOURCE = "https://app.continuary.app/mcp";
const REQUEST_LIFETIME_MS = 10 * 60 * 1000;
const CODE_LIFETIME_MS = 5 * 60 * 1000;
const REFRESH_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

export type McpClientMetadata = {
  client_id: string;
  client_name?: string;
  redirect_uris: string[];
  token_endpoint_auth_method?: "none" | "client_secret_post" | "client_secret_basic";
  client_secret?: string;
  client_secret_expires_at?: number;
  grant_types?: string[];
  response_types?: string[];
  scope?: string;
};

export function hashMcpSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function parseRedirectUris(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every((uri) => typeof uri === "string") ? parsed : [];
  } catch {
    return [];
  }
}

export function toClientMetadata(client: Awaited<ReturnType<typeof getMcpClient>>): McpClientMetadata | undefined {
  if (!client) return undefined;
  return {
    client_id: client.id,
    client_name: client.name,
    redirect_uris: parseRedirectUris(client.redirectUris),
    token_endpoint_auth_method: client.tokenEndpointAuthMethod as McpClientMetadata["token_endpoint_auth_method"],
    client_secret_expires_at: client.clientSecretExpiresAt ? Math.floor(client.clientSecretExpiresAt.getTime() / 1000) : undefined,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    scope: MCP_SCOPE,
  };
}

export async function getMcpClient(clientId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const [client] = await db.select().from(mcpOAuthClients)
    .where(and(eq(mcpOAuthClients.id, clientId), isNull(mcpOAuthClients.revokedAt))).limit(1);
  return client;
}

export async function registerMcpClient(input: {
  id: string; name: string; redirectUris: string[]; tokenEndpointAuthMethod: string;
  clientSecretHash?: string | null; clientSecretExpiresAt?: Date | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  await db.insert(mcpOAuthClients).values({
    id: input.id,
    name: input.name,
    redirectUris: JSON.stringify(input.redirectUris),
    tokenEndpointAuthMethod: input.tokenEndpointAuthMethod,
    clientSecretHash: input.clientSecretHash ?? null,
    clientSecretExpiresAt: input.clientSecretExpiresAt ?? null,
    createdAt: new Date(), lastUsedAt: null, revokedAt: null,
  });
  return getMcpClient(input.id);
}

export async function touchMcpClient(clientId: string) {
  const db = await getDb();
  if (!db) return;
  await db.update(mcpOAuthClients).set({ lastUsedAt: new Date() }).where(eq(mcpOAuthClients.id, clientId));
}

export async function createMcpAuthorizationRequest(input: {
  id: string; clientId: string; redirectUri: string; state?: string; scope: string; resource: string; codeChallenge: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const now = new Date();
  await db.insert(mcpAuthorizationRequests).values({
    ...input, userId: null, expiresAt: new Date(now.getTime() + REQUEST_LIFETIME_MS), completedAt: null, createdAt: now,
  });
}

export async function getMcpAuthorizationRequest(id: string) {
  const db = await getDb();
  if (!db) return undefined;
  const [record] = await db.select().from(mcpAuthorizationRequests)
    .where(and(eq(mcpAuthorizationRequests.id, id), gt(mcpAuthorizationRequests.expiresAt, new Date()), isNull(mcpAuthorizationRequests.completedAt)))
    .limit(1);
  return record;
}

/**
 * Retrieves an authorization request without hiding its terminal state. This is
 * used only to give the member and operational logs an accurate explanation
 * after a consent decision has failed. It never exposes token material.
 */
export async function getMcpAuthorizationRequestById(id: string) {
  const db = await getDb();
  if (!db) return undefined;
  const [record] = await db.select().from(mcpAuthorizationRequests)
    .where(eq(mcpAuthorizationRequests.id, id)).limit(1);
  return record;
}

export async function bindMcpAuthorizationRequest(id: string, userId: number) {
  const db = await getDb();
  if (!db) return false;
  const result = await db.update(mcpAuthorizationRequests).set({ userId })
    .where(and(eq(mcpAuthorizationRequests.id, id), isNull(mcpAuthorizationRequests.userId), gt(mcpAuthorizationRequests.expiresAt, new Date()), isNull(mcpAuthorizationRequests.completedAt)));
  const packet = Array.isArray(result) ? result[0] as { affectedRows?: number } : result as { affectedRows?: number };
  return (packet.affectedRows ?? 0) === 1;
}

/**
 * Claims one authenticated consent decision exactly once. The browser decision
 * state is short-lived and signed, while this compare-and-set protects the
 * durable request from double-submit or replay across browser contexts.
 */
export type McpAuthorizationClaimResult =
  | "claimed"
  | "not_found"
  | "user_mismatch"
  | "already_consumed"
  | "expired_time"
  | "claim_conflict";

export async function completeMcpAuthorizationRequest(id: string, userId: number): Promise<McpAuthorizationClaimResult> {
  const db = await getDb();
  if (!db) return "claim_conflict";
  const [record] = await db.select().from(mcpAuthorizationRequests)
    .where(eq(mcpAuthorizationRequests.id, id)).limit(1);
  if (!record) return "not_found";
  if (record.userId !== userId) return "user_mismatch";
  if (record.completedAt) return "already_consumed";
  if (record.expiresAt <= new Date()) return "expired_time";
  const result = await db.update(mcpAuthorizationRequests).set({ completedAt: new Date() })
    .where(and(
      eq(mcpAuthorizationRequests.id, id),
      eq(mcpAuthorizationRequests.userId, userId),
      gt(mcpAuthorizationRequests.expiresAt, new Date()),
      isNull(mcpAuthorizationRequests.completedAt),
    ));
  const packet = Array.isArray(result) ? result[0] as { affectedRows?: number } : result as { affectedRows?: number };
  if ((packet.affectedRows ?? 0) === 1) return "claimed";

  // A simultaneous approval or elapsed expiry can make the compare-and-set
  // lose after the initial read. Re-read once so callers get a truthful reason.
  const [latest] = await db.select().from(mcpAuthorizationRequests)
    .where(eq(mcpAuthorizationRequests.id, id)).limit(1);
  if (!latest) return "not_found";
  if (latest.userId !== userId) return "user_mismatch";
  if (latest.completedAt) return "already_consumed";
  if (latest.expiresAt <= new Date()) return "expired_time";
  return "claim_conflict";
}

export async function getOrCreateMcpGrant(userId: number, clientId: string, scope: string, resource: string) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const [existing] = await db.select().from(mcpOAuthGrants)
    .where(and(eq(mcpOAuthGrants.userId, userId), eq(mcpOAuthGrants.clientId, clientId))).limit(1);
  const now = new Date();
  if (existing) {
    await db.update(mcpOAuthGrants).set({ scope, resource, revokedAt: null, lastUsedAt: now }).where(eq(mcpOAuthGrants.id, existing.id));
    const [updated] = await db.select().from(mcpOAuthGrants).where(eq(mcpOAuthGrants.id, existing.id)).limit(1);
    return updated!;
  }
  const id = randomUUID();
  await db.insert(mcpOAuthGrants).values({ id, userId, clientId, scope, resource, createdAt: now, lastUsedAt: now, revokedAt: null });
  const [created] = await db.select().from(mcpOAuthGrants).where(eq(mcpOAuthGrants.id, id)).limit(1);
  return created!;
}

export async function issueMcpAuthorizationCode(input: { codeHash: string; userId: number; clientId: string; grantId: string; redirectUri: string; scope: string; resource: string; codeChallenge: string; }) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const now = new Date();
  await db.insert(mcpAuthorizationCodes).values({
    id: randomUUID(), codeHash: input.codeHash, userId: input.userId, clientId: input.clientId, grantId: input.grantId,
    redirectUri: input.redirectUri, scope: input.scope, resource: input.resource, codeChallenge: input.codeChallenge,
    expiresAt: new Date(now.getTime() + CODE_LIFETIME_MS), consumedAt: null, createdAt: now,
  });
}

/**
 * Returns only an authorization code that is still safe to redirect. The
 * caller holds the raw code derivation; the database continues to hold only
 * its hash. This makes a duplicate browser form submission idempotent without
 * issuing a second code or accepting a consumed code.
 */
export async function getUnconsumedMcpAuthorizationCode(input: {
  codeHash: string; userId: number; clientId: string; redirectUri: string; scope: string; resource: string; codeChallenge: string;
}) {
  const db = await getDb();
  if (!db) return undefined;
  const [record] = await db.select().from(mcpAuthorizationCodes).where(and(
    eq(mcpAuthorizationCodes.codeHash, input.codeHash),
    eq(mcpAuthorizationCodes.userId, input.userId),
    eq(mcpAuthorizationCodes.clientId, input.clientId),
    eq(mcpAuthorizationCodes.redirectUri, input.redirectUri),
    eq(mcpAuthorizationCodes.scope, input.scope),
    eq(mcpAuthorizationCodes.resource, input.resource),
    eq(mcpAuthorizationCodes.codeChallenge, input.codeChallenge),
    isNull(mcpAuthorizationCodes.consumedAt),
    gt(mcpAuthorizationCodes.expiresAt, new Date()),
  )).limit(1);
  return record;
}

export async function consumeMcpAuthorizationCode(codeHash: string, clientId: string, redirectUri?: string) {
  const db = await getDb();
  if (!db) return undefined;
  const [record] = await db.select().from(mcpAuthorizationCodes).where(eq(mcpAuthorizationCodes.codeHash, codeHash)).limit(1);
  if (!record || record.clientId !== clientId || record.consumedAt || record.expiresAt <= new Date() || (redirectUri && record.redirectUri !== redirectUri)) return undefined;
  const result = await db.update(mcpAuthorizationCodes).set({ consumedAt: new Date() })
    .where(and(eq(mcpAuthorizationCodes.id, record.id), isNull(mcpAuthorizationCodes.consumedAt), gt(mcpAuthorizationCodes.expiresAt, new Date())));
  const packet = Array.isArray(result) ? result[0] as { affectedRows?: number } : result as { affectedRows?: number };
  return (packet.affectedRows ?? 0) === 1 ? record : undefined;
}

export async function issueMcpRefreshToken(input: { tokenHash: string; userId: number; clientId: string; grantId: string; scope: string; resource: string; }) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const now = new Date();
  await db.insert(mcpRefreshTokens).values({
    id: randomUUID(), tokenHash: input.tokenHash, userId: input.userId, clientId: input.clientId, grantId: input.grantId,
    scope: input.scope, resource: input.resource, expiresAt: new Date(now.getTime() + REFRESH_LIFETIME_MS),
    createdAt: now, lastUsedAt: null, revokedAt: null, replacedById: null,
  });
}

export async function rotateMcpRefreshToken(tokenHash: string, clientId: string, nextTokenHash: string) {
  const db = await getDb();
  if (!db) return { kind: "invalid" as const };
  const [record] = await db.select().from(mcpRefreshTokens).where(eq(mcpRefreshTokens.tokenHash, tokenHash)).limit(1);
  if (!record || record.clientId !== clientId || record.expiresAt <= new Date()) return { kind: "invalid" as const };
  if (record.revokedAt) {
    await revokeMcpGrant(record.userId, record.clientId);
    return { kind: "replayed" as const };
  }
  const now = new Date();
  const newId = randomUUID();
  const result = await db.update(mcpRefreshTokens).set({ revokedAt: now, lastUsedAt: now, replacedById: newId })
    .where(and(eq(mcpRefreshTokens.id, record.id), isNull(mcpRefreshTokens.revokedAt)));
  const packet = Array.isArray(result) ? result[0] as { affectedRows?: number } : result as { affectedRows?: number };
  if ((packet.affectedRows ?? 0) !== 1) {
    await revokeMcpGrant(record.userId, record.clientId);
    return { kind: "replayed" as const };
  }
  await db.insert(mcpRefreshTokens).values({
    id: newId, tokenHash: nextTokenHash, userId: record.userId, clientId: record.clientId, grantId: record.grantId,
    scope: record.scope, resource: record.resource, expiresAt: new Date(now.getTime() + REFRESH_LIFETIME_MS),
    createdAt: now, lastUsedAt: now, revokedAt: null, replacedById: null,
  });
  return { kind: "rotated" as const, record };
}

export async function getActiveMcpGrant(grantId: string, userId: number, clientId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const [grant] = await db.select().from(mcpOAuthGrants).where(and(
    eq(mcpOAuthGrants.id, grantId), eq(mcpOAuthGrants.userId, userId), eq(mcpOAuthGrants.clientId, clientId), isNull(mcpOAuthGrants.revokedAt),
  )).limit(1);
  return grant;
}

export async function listMcpGrants(userId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select({ id: mcpOAuthGrants.id, clientId: mcpOAuthGrants.clientId, scope: mcpOAuthGrants.scope, createdAt: mcpOAuthGrants.createdAt, lastUsedAt: mcpOAuthGrants.lastUsedAt, revokedAt: mcpOAuthGrants.revokedAt, clientName: mcpOAuthClients.name })
    .from(mcpOAuthGrants).innerJoin(mcpOAuthClients, eq(mcpOAuthGrants.clientId, mcpOAuthClients.id))
    .where(eq(mcpOAuthGrants.userId, userId));
}

export async function revokeMcpGrant(userId: number, clientId: string) {
  const db = await getDb();
  if (!db) return false;
  const now = new Date();
  const result = await db.update(mcpOAuthGrants).set({ revokedAt: now })
    .where(and(eq(mcpOAuthGrants.userId, userId), eq(mcpOAuthGrants.clientId, clientId), isNull(mcpOAuthGrants.revokedAt)));
  await db.update(mcpRefreshTokens).set({ revokedAt: now })
    .where(and(eq(mcpRefreshTokens.userId, userId), eq(mcpRefreshTokens.clientId, clientId), isNull(mcpRefreshTokens.revokedAt)));
  const packet = Array.isArray(result) ? result[0] as { affectedRows?: number } : result as { affectedRows?: number };
  return (packet.affectedRows ?? 0) === 1;
}

export async function touchMcpGrant(grantId: string) {
  const db = await getDb();
  if (!db) return;
  await db.update(mcpOAuthGrants).set({ lastUsedAt: new Date() }).where(eq(mcpOAuthGrants.id, grantId));
}
