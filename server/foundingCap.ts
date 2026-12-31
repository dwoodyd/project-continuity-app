/**
 * Shared public founding-seat capacity.
 *
 * This is deliberately separate from manual-code/referral grants. The public
 * counter controls frictionless auto-admission, while personal invitations keep
 * working after the public founding allocation is full.
 */
import crypto from "crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { foundingSeatCapacity, users } from "../drizzle/schema";
import { getDb } from "./db";
import { canClaimWithAuth, type AuthEligibility } from "./continuaryAuth/eligibility";

const parsedCap = Number.parseInt(process.env.FOUNDING_CAP ?? "100", 10);
export const FOUNDING_CAP = Number.isSafeInteger(parsedCap) && parsedCap > 0 ? parsedCap : 100;
export const FOUNDING_TRIAL_DAYS = 90;

function makeReferralCode(userId: number) {
  return `FOUND-REF-${userId}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function affectedRows(result: unknown): number {
  const packet = Array.isArray(result) ? result[0] as { affectedRows?: number } : result as { affectedRows?: number };
  return packet?.affectedRows ?? 0;
}

async function withTransactionRetry<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); } catch (error) {
      const cause = (error as { cause?: { code?: string } }).cause;
      const code = cause?.code ?? (error as { code?: string }).code;
      if (attempt >= 2 || (code !== "ER_LOCK_DEADLOCK" && code !== "ER_LOCK_WAIT_TIMEOUT")) throw error;
      // Retry the WHOLE rolled-back transaction, never a reservation alone.
      await new Promise(resolve => setTimeout(resolve, 10 * (attempt + 1)));
    }
  }
}

/**
 * Atomically reserves one public founding seat and grants that user a 90-day
 * trial. The counter update is conditional, so concurrent first sign-ins cannot
 * claim more than FOUNDING_CAP public seats.
 */
export async function claimPublicFoundingSeat(userId: number, auth?: AuthEligibility): Promise<{ granted: boolean; full?: boolean; alreadyClaimed?: boolean; linkPending?: boolean }> {
  if (userId <= 0 || !canClaimWithAuth(auth)) return { granted: false, linkPending: true };
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  return withTransactionRetry(() => {
    return db.transaction(async (tx) => {
    const current = await tx
      .select({ isFoundingMember: users.isFoundingMember, inviteCode: users.inviteCode })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!current[0]) return { granted: false };
    if (current[0]?.isFoundingMember || current[0]?.inviteCode) {
      return { granted: true, alreadyClaimed: true };
    }

    // Seed exactly once from the existing founding population. ON DUPLICATE KEY
    // leaves an already-reserved count untouched, avoiding a concurrent reset.
    await tx.execute(sql`
      INSERT INTO founding_seat_capacity (id, claimed)
      VALUES (1, LEAST((SELECT COUNT(*) FROM users WHERE isFoundingMember = true), ${FOUNDING_CAP}))
      ON DUPLICATE KEY UPDATE id = id
    `);

    const reservation = await tx.execute(sql`
      UPDATE founding_seat_capacity
      SET claimed = claimed + 1
      WHERE id = 1 AND claimed < ${FOUNDING_CAP}
    `);

    if (affectedRows(reservation) !== 1) {
      return { granted: false, full: true };
    }

    const now = new Date();
    const trialEndsAt = new Date(now.getTime() + FOUNDING_TRIAL_DAYS * 24 * 60 * 60 * 1000);
    const userGrant = await tx.update(users).set({
      isBeta: true,
      betaExpiresAt: trialEndsAt,
      isPro: true,
      proSince: now,
      isFoundingMember: true,
      foundingMemberCohort: 1,
      foundingMemberJoinedAt: now,
      trialEndsAt,
      inviteCode: "AUTO-FOUNDING",
      referralCode: makeReferralCode(userId),
    }).where(and(
      eq(users.id, userId),
      eq(users.isFoundingMember, false),
      isNull(users.inviteCode),
    ));

    // A manual code or referral may have granted this same account while the
    // counter transaction was in flight. Return the seat before committing so
    // the public allocation never leaks a reservation.
    if (affectedRows(userGrant) !== 1) {
      await tx.execute(sql`
        UPDATE founding_seat_capacity
        SET claimed = GREATEST(claimed - 1, 0)
        WHERE id = 1
      `);
      return { granted: true, alreadyClaimed: true };
    }

    return { granted: true };
    });
  });
}
