import { and, eq, or, sql } from "drizzle-orm";
import type { drizzle } from "drizzle-orm/mysql2";
import { continuaryAuthAccount as accounts, continuaryAuthChallenge as challenges, continuaryAuthIdentity as identities, continuaryAuthLimit as limits, continuaryAuthSession as sessions, continuaryAuthUser as authUsers, continuaryAuthVerification as verifications } from "../../drizzle/continuaryAuthSchema";

type DeletionDatabase = Omit<ReturnType<typeof drizzle>, "$client">;
const authTables = new Set(["continuary_auth_identity", "continuary_auth_user", "continuary_auth_session", "continuary_auth_account", "continuary_auth_verification", "continuary_auth_challenge", "continuary_auth_limit"]);

function missingAuthTable(error: unknown): boolean {
  const outer = error as { code?: string; errno?: number; sqlMessage?: string; cause?: unknown } | null;
  const driver = (outer?.cause ?? outer) as typeof outer;
  if (driver?.code !== "ER_NO_SUCH_TABLE" || driver.errno !== 1146) return false;
  const table = driver.sqlMessage?.match(/^Table '([^']+)' doesn't exist$/)?.[1].split(".").at(-1);
  return !!table && authTables.has(table);
}

/** Auth cleanup and the caller's existing canonical delete commit together. */
export async function deleteContinuaryAuthMetadata(
  db: DeletionDatabase,
  userId: number,
  deleteCanonicalUser: (tx: DeletionDatabase) => Promise<unknown>,
): Promise<void> {
  await db.transaction(async tx => {
    // Before production migration, absent auth storage is a safe no-op. Probe
    // before any writes; permissions, bad columns and other failures propagate.
    let schemaPresent = true;
    try {
      await tx.execute(sql`SELECT 1 FROM ${identities}, ${authUsers}, ${sessions}, ${accounts}, ${verifications}, ${challenges}, ${limits} LIMIT 0`);
    } catch (error) {
      if (!missingAuthTable(error)) throw error;
      schemaPresent = false;
    }
    if (schemaPresent) {
      // Same durable row and acquisition order as the verified bridge.
      await tx.insert(limits).values({ key: "canonical", sends: [] }).onDuplicateKeyUpdate({ set: { key: "canonical" } });
      await tx.select().from(limits).where(eq(limits.key, "canonical")).for("update");
      const identity = (await tx.select().from(identities).where(eq(identities.canonicalUserId, userId)).for("update"))[0];
      if (identity) {
        const authUser = (await tx.select().from(authUsers).where(eq(authUsers.id, identity.authUserId)).for("update"))[0];
        if (!authUser?.emailVerified || authUser.email !== identity.email) throw new Error("AUTH_DELETION_IDENTITY_CONFLICT");
        await tx.delete(sessions).where(eq(sessions.userId, identity.authUserId));
        await tx.delete(accounts).where(eq(accounts.userId, identity.authUserId));
        // Better Auth 1.7.32 OTP identifiers: exact keys, never suffix/LIKE or
        // alias/DB-collation matching. Email changes additionally bind the ID.
        const identifiers = ["email-verification", "sign-in", "forget-password"].map(type => `${type}-otp-${identity.email}`);
        identifiers.push(`change-email-otp-${identity.authUserId}:${identity.email}`);
        await tx.delete(verifications).where(or(...identifiers.map(identifier => sql`BINARY ${verifications.identifier} = BINARY ${identifier}`)));
        await tx.delete(challenges).where(or(eq(challenges.originalManusUserId, userId), sql`BINARY ${challenges.email} = BINARY ${identity.email}`));
        await tx.delete(identities).where(and(eq(identities.canonicalUserId, userId), eq(identities.authUserId, identity.authUserId)));
        await tx.delete(authUsers).where(eq(authUsers.id, identity.authUserId));
      } else {
        // No verified mapping: never infer ownership from a legacy email.
        await tx.delete(challenges).where(eq(challenges.originalManusUserId, userId));
      }
    }
    await deleteCanonicalUser(tx);
  });
}
