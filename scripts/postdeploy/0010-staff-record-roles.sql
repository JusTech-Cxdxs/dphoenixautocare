-- Staff records whose role was only typed (the old "Role / job title" box)
-- get the matching real role, where the typed words clearly name it.
--
-- Only for a record WITHOUT a login that has NO role yet, and only when its
-- job title is exactly a role's name or its plain words (any letter case,
-- extra spaces ignored), e.g. "Technician" or "workshop supervisor". Never
-- the Owner / MD, Front Desk (Admin), an administrator or the platform role:
-- those are given by the MD on Users. Everything else is left as it is and
-- shows "Role not set — choose one". The job title itself is never changed.
-- A role a record now holds is switched on for its organisation, as
-- 0007-two-person-workshop.sql does for roles people already hold.
-- Re-runnable. Nothing is deleted.
INSERT INTO "user_roles" ("id", "userId", "roleId")
SELECT gen_random_uuid()::text, u."id", r."id"
FROM "users" u
JOIN "employee_profiles" ep ON ep."userId" = u."id"
JOIN "roles" r ON r."organisationId" = u."organisationId"
WHERE u."hasLogin" = false
  AND u."isActive" = true
  AND u."accountType" = 'EMPLOYEE'
  AND u."binnedAt" IS NULL
  AND u."erasedAt" IS NULL
  AND r."isSuperAdmin" = false
  AND r."slug" NOT IN ('owner', 'front-desk-admin', 'administrator', 'branch-administrator', 'it-administrator', 'master-administrator')
  AND NOT EXISTS (SELECT 1 FROM "user_roles" x WHERE x."userId" = u."id")
  AND lower(regexp_replace(btrim(coalesce(ep."jobTitle", '')), '\s+', ' ', 'g')) IN (lower(r."name"), replace(r."slug", '-', ' '))
  -- One clear match only: a title that names two roles is left for a person to choose.
  AND (
    SELECT count(*) FROM "roles" r2
    WHERE r2."organisationId" = u."organisationId" AND r2."isSuperAdmin" = false
      AND lower(regexp_replace(btrim(coalesce(ep."jobTitle", '')), '\s+', ' ', 'g')) IN (lower(r2."name"), replace(r2."slug", '-', ' '))
  ) = 1
ON CONFLICT ("userId", "roleId") DO NOTHING;

UPDATE "organisations" o
SET "extraRoles" = (
  SELECT COALESCE(array_agg(DISTINCT s.slug ORDER BY s.slug), ARRAY[]::text[])
  FROM (
    SELECT unnest(o."extraRoles") AS slug
    UNION
    SELECT r."slug"
    FROM "user_roles" ur
    JOIN "roles" r ON r."id" = ur."roleId"
    JOIN "users" u ON u."id" = ur."userId"
    WHERE r."organisationId" = o."id" AND r."isSuperAdmin" = false AND u."isActive" = true
      AND r."slug" NOT IN ('owner', 'front-desk-admin')
  ) s
)
WHERE EXISTS (
  SELECT 1
  FROM "user_roles" ur
  JOIN "roles" r ON r."id" = ur."roleId"
  JOIN "users" u ON u."id" = ur."userId"
  WHERE r."organisationId" = o."id" AND r."isSuperAdmin" = false AND u."isActive" = true
    AND r."slug" NOT IN ('owner', 'front-desk-admin')
    AND NOT (r."slug" = ANY (o."extraRoles"))
);
