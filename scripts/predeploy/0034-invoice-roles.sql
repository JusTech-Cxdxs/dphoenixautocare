-- D'Phoenix Stage 5 — who prepares and issues invoices, switched for each role by the MD (Roles).
-- Additive only: one new column on "organisations", with the default the app uses. Re-runnable: it does its
-- work once, on the deploy that adds the column (later deploys find the column and stop), so a role the MD
-- switches off later is never switched on again here. Skipped on a brand-new database, where
-- `prisma db push` creates everything.
--
-- No one gains or loses it on the day: the list starts with the roles that issued invoices before
-- (Accounts, the Manager and the Front Desk; the MD always may), and adds every role the organisation gave
-- "Record payments" or "Approve close" on the Roles screen, which issued invoices too. Never the MD's own
-- role (always on) nor a role that works on the vehicle (lib/authz/catalogue NEVER_CONTINUES_WITHOUT_APPROVAL).
DO $$
BEGIN
  IF to_regclass('public.organisations') IS NULL OR to_regclass('public.roles') IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'organisations' AND column_name = 'invoiceRoles') THEN
    RETURN;
  END IF;

  ALTER TABLE "organisations" ADD COLUMN IF NOT EXISTS "invoiceRoles" TEXT[] DEFAULT ARRAY['finance-officer', 'front-desk-admin', 'workshop-manager']::TEXT[];

  IF to_regclass('public.role_permissions') IS NOT NULL AND to_regclass('public.permissions') IS NOT NULL THEN
    UPDATE "organisations" o
    SET "invoiceRoles" = ARRAY(
      SELECT DISTINCT s FROM unnest(o."invoiceRoles" || ARRAY(
        SELECT r."slug"
        FROM "roles" r
        JOIN "role_permissions" rp ON rp."roleId" = r."id"
        JOIN "permissions" p ON p."id" = rp."permissionId"
        WHERE r."organisationId" = o."id"
          AND NOT r."isSuperAdmin"
          AND p."key" IN ('workshop.payment.record', 'workshop.close.approve')
          AND r."slug" <> 'owner'
          AND r."slug" <> ALL (ARRAY['technician', 'line-operator', 'qc-inspector', 'qa-auditor', 'kit-inspector', 'pdi-supervisor', 'pdi-inspector', 'store-manager', 'it-administrator'])
      )) AS s
      ORDER BY s
    );
  END IF;
END $$;
