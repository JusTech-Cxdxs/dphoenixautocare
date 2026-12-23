-- D'Phoenix Phase 2: private (VIP) customers and vehicles without a plate.
-- `prisma db push` stops on a new unique constraint over existing rows (it
-- warns that duplicates would fail it), so the two unique indexes and the
-- columns they cover are made here first, and the push then adds the rest
-- (all nullable or defaulted). Additive only: three nullable columns that
-- start empty and two unique indexes over them (empty values never clash).
-- Re-runnable; skipped on a brand-new database, where the push creates
-- everything.
DO $$
BEGIN
  IF to_regclass('public.customers') IS NULL OR to_regclass('public.customer_vehicles') IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "privateNumber" INTEGER;
  CREATE UNIQUE INDEX IF NOT EXISTS "customers_organisationId_privateNumber_key"
    ON "customers"("organisationId", "privateNumber");

  ALTER TABLE "customer_vehicles" ADD COLUMN IF NOT EXISTS "workshopNumber" TEXT;
  ALTER TABLE "customer_vehicles" ADD COLUMN IF NOT EXISTS "workshopOrganisationId" TEXT;
  CREATE UNIQUE INDEX IF NOT EXISTS "customer_vehicles_workshopOrganisationId_workshopNumber_key"
    ON "customer_vehicles"("workshopOrganisationId", "workshopNumber");
END $$;
