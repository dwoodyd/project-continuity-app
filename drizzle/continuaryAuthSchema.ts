import { boolean, index, int, json, mysqlTable, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

// Separate Better Auth storage. Canonical member records remain in users.
export const continuaryAuthUser = mysqlTable("continuary_auth_user", {
  id: varchar("id", { length: 36 }).primaryKey(),
  name: text("name").notNull(),
  email: varchar("email", { length: 320 }).notNull(),
  emailVerified: boolean("emailVerified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("createdAt", { fsp: 3 }).notNull(),
  updatedAt: timestamp("updatedAt", { fsp: 3 }).notNull(),
}, t => [uniqueIndex("continuary_auth_user_email_unique").on(t.email)]);
export const continuaryAuthSession = mysqlTable("continuary_auth_session", {
  id: varchar("id", { length: 36 }).primaryKey(),
  expiresAt: timestamp("expiresAt", { fsp: 3 }).notNull(),
  token: varchar("token", { length: 255 }).notNull(),
  createdAt: timestamp("createdAt", { fsp: 3 }).notNull(),
  updatedAt: timestamp("updatedAt", { fsp: 3 }).notNull(),
  ipAddress: text("ipAddress"),
  userAgent: text("userAgent"),
  userId: varchar("userId", { length: 36 }).notNull(),
}, t => [uniqueIndex("continuary_auth_session_token_unique").on(t.token), index("continuary_auth_session_user_idx").on(t.userId)]);
export const continuaryAuthAccount = mysqlTable("continuary_auth_account", {
  id: varchar("id", { length: 36 }).primaryKey(),
  accountId: varchar("accountId", { length: 255 }).notNull(),
  providerId: varchar("providerId", { length: 255 }).notNull(),
  userId: varchar("userId", { length: 36 }).notNull(),
  accessToken: text("accessToken"), refreshToken: text("refreshToken"), idToken: text("idToken"),
  accessTokenExpiresAt: timestamp("accessTokenExpiresAt", { fsp: 3 }),
  refreshTokenExpiresAt: timestamp("refreshTokenExpiresAt", { fsp: 3 }),
  scope: text("scope"), password: text("password"),
  createdAt: timestamp("createdAt", { fsp: 3 }).notNull(), updatedAt: timestamp("updatedAt", { fsp: 3 }).notNull(),
}, t => [index("continuary_auth_account_user_idx").on(t.userId)]);
export const continuaryAuthVerification = mysqlTable("continuary_auth_verification", {
  id: varchar("id", { length: 36 }).primaryKey(),
  identifier: varchar("identifier", { length: 400 }).notNull(),
  value: text("value").notNull(), expiresAt: timestamp("expiresAt", { fsp: 3 }).notNull(),
  createdAt: timestamp("createdAt", { fsp: 3 }).notNull(), updatedAt: timestamp("updatedAt", { fsp: 3 }).notNull(),
}, t => [uniqueIndex("continuary_auth_verification_identifier_unique").on(t.identifier)]);
export const continuaryAuthIdentity = mysqlTable("continuary_auth_identity", {
  email: varchar("email", { length: 320 }).primaryKey(),
  canonicalUserId: int("canonicalUserId").notNull(),
  authUserId: varchar("authUserId", { length: 36 }).notNull(),
  createdAt: timestamp("createdAt", { fsp: 3 }).defaultNow().notNull(),
}, t => [uniqueIndex("continuary_auth_identity_user_unique").on(t.canonicalUserId), uniqueIndex("continuary_auth_identity_auth_unique").on(t.authUserId)]);
export const continuaryAuthSettings = mysqlTable("continuary_auth_settings", {
  scope: varchar("scope", { length: 64 }).primaryKey(),
  emailEnabled: boolean("emailEnabled").default(false).notNull(),
  updatedAt: timestamp("updatedAt", { fsp: 3 }).defaultNow().notNull(),
});
export const continuaryAuthChallenge = mysqlTable("continuary_auth_challenge", {
  browserHash: varchar("browserHash", { length: 64 }).primaryKey(),
  email: varchar("email", { length: 320 }).notNull(),
  intent: varchar("intent", { length: 16 }).notNull(),
  alreadyMember: boolean("alreadyMember").notNull(),
  returnTo: varchar("returnTo", { length: 2048 }).notNull(),
  originalManusUserId: int("originalManusUserId"),
  attempts: int("attempts").default(0).notNull(),
  verifiedAt: timestamp("verifiedAt", { fsp: 3 }), consumedAt: timestamp("consumedAt", { fsp: 3 }),
  expiresAt: timestamp("expiresAt", { fsp: 3 }).notNull(),
  createdAt: timestamp("createdAt", { fsp: 3 }).defaultNow().notNull(),
}, t => [index("continuary_auth_challenge_email_idx").on(t.email)]);
export const continuaryAuthLimit = mysqlTable("continuary_auth_limit", {
  key: varchar("key", { length: 80 }).primaryKey(),
  sends: json("sends").$type<number[]>().notNull(),
});
