-- The two-person workshop: the Owner / MD and the Front Desk (Admin).
--
-- 1. Both roles exist for every organisation. Adds a role only where it is
--    missing; existing roles and the people in them are never changed.
-- 2. Every other role is switched off (hidden) unless the organisation has
--    switched it on (organisations.extraRoles). A role that people already
--    hold is switched on here, so nobody working today loses anything and
--    nothing they use disappears from the Users and Roles pages.
-- Re-runnable. Nothing is deleted.
INSERT INTO "roles" ("id", "organisationId", "name", "slug", "description", "isSystem", "isSuperAdmin")
SELECT gen_random_uuid()::text, o."id", r.name, r.slug, r.description, true, false
FROM "organisations" o
CROSS JOIN (VALUES
  ('Owner / MD', 'owner', 'The owner or managing director: sees and can do everything in the organisation, and gives the final word where a step waits for the MD.'),
  ('Front Desk (Admin)', 'front-desk-admin', 'Runs the workshop''s paperwork alone: customers and vehicles, job cards, estimates, invoices and payments, and the set-up. Can do or skip any step of a job with a short reason.')
) AS r(name, slug, description)
ON CONFLICT ("organisationId", "slug") DO NOTHING;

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
