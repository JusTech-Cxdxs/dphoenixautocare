-- Stage 1: a staff member is "Verified" once they have a login and have
-- proved their email (set a password from the link, or signed in). Everyone
-- who already signed in counts as Verified, so nobody who uses the system
-- today stops getting emails. Additive: only sets the flag to true; nothing
-- is removed. Safe to run again.
UPDATE "users" u SET "emailVerified" = true, "updatedAt" = now()
WHERE u."hasLogin" = true
  AND u."emailVerified" = false
  AND u."email" NOT LIKE '%@no-login.invalid'
  AND (u."lastLoginAt" IS NOT NULL OR EXISTS (SELECT 1 FROM "sessions" s WHERE s."userId" = u."id"));
