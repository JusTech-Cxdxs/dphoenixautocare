-- ============================================================================
-- EMPTY THE APPLICATION'S TABLES — the clean start (D'Phoenix Autocare)
-- ============================================================================
-- WHAT IT DOES
--   Empties EVERY table of the application, in one transaction: every
--   organisation (the real one and the demo), every person and sign-in (staff
--   and Client Portal), every customer, vehicle, job card, estimate, invoice,
--   receipt, message, photo record, audit entry and setting. Afterwards the
--   database is like a brand-new installation: the tables are there, empty.
--   The next production deploy then makes D'Phoenix Autocare, its workshop,
--   departments and roles, and the platform account again
--   (scripts/first-install.js, from MASTER_ADMIN_EMAIL / MASTER_ADMIN_PASSWORD).
--
-- WHAT IT NEVER TOUCHES
--   Only the tables named in the list below, in the "public" schema. Never:
--   the "cron" schema (the pg_cron jobs ejo-appointment-reminders, ejo-support,
--   ejo-support-enyo), Vault and its secret ejo_cron_secret, the "storage"
--   schema (the photo files and the bucket's settings: empty the bucket in the
--   Supabase dashboard, Storage), the "auth", "realtime", "extensions" and
--   other Supabase schemas, extensions, functions, triggers, row-level
--   security, or the tables' structure. Nothing is dropped.
--
-- HOW
--   TRUNCATE … RESTART IDENTITY CASCADE of the explicit list, in one
--   transaction: either everything is emptied or nothing is. The audit trail
--   is append-only (scripts/postdeploy/0005-audit-log-append-only.sql: its
--   BEFORE TRUNCATE trigger refuses unless ejo.audit_maintenance is 'on');
--   SET LOCAL switches that on for THIS transaction only, so no trigger is
--   disabled and the protection is back by itself the moment it commits.
--   A table of the list that does not exist yet is skipped. If any table
--   OUTSIDE the list refers to one in it (so CASCADE would empty it too), the
--   script stops and empties nothing.
--
-- RE-RUNNABLE: running it again on empty tables changes nothing.
-- IT CANNOT BE UNDONE: take a backup first (Supabase → Database → Backups on
--   Pro; on the Free plan a pg_dump copy, see docs/CLEAN_START.md).
-- Paste the whole file into Supabase → SQL Editor and press Run. The last
-- result lists every table of the "public" schema with its rows: all 0.
-- ============================================================================

BEGIN;

-- Wait at most 30 seconds for the app to let go of a table (run it again if it times out).
SET LOCAL lock_timeout = '30s';
-- The audit trail's append-only guard allows this one transaction only.
SET LOCAL ejo.audit_maintenance = 'on';

DO $$
DECLARE
  wanted text[] := ARRAY[
    -- tables:begin (every Prisma model's @@map name in packages/database/prisma/schema.prisma; a test checks it)
    'accounts',
    'announcements',
    'appointment_participants',
    'appointments',
    'assist_sessions',
    'audit_logs',
    'branches',
    'branding',
    'broadcasts',
    'business_unit_countries',
    'business_units',
    'calendar_delegates',
    'cancellation_requests',
    'cities',
    'close_requests',
    'contractor_attendance',
    'contractor_passes',
    'countries',
    'credit_notes',
    'credit_terms_changes',
    'customer_accounts',
    'customer_addresses',
    'customer_companies',
    'customer_contacts',
    'customer_notes',
    'customer_notification_reads',
    'customer_sessions',
    'customer_vehicles',
    'customer_verifications',
    'customers',
    'data_requests',
    'demo_records',
    'departments',
    'document_links',
    'document_settings_versions',
    'employee_documents',
    'employee_profiles',
    'enyo_conversations',
    'enyo_learned_answers',
    'enyo_memories',
    'enyo_messages',
    'enyo_models',
    'enyo_predictions',
    'enyo_settings',
    'error_events',
    'estimate_approval_links',
    'estimate_line_costs',
    'estimate_line_items',
    'estimate_revision_lines',
    'estimate_revisions',
    'estimate_snapshots',
    'estimates',
    'exit_pass_people',
    'exit_passes',
    'export_downloads',
    'export_jobs',
    'export_schedules',
    'external_procurement_request_lines',
    'external_procurement_requests',
    'external_procurement_supplementary_lines',
    'gate_deliveries',
    'goods_receipt_lines',
    'goods_receipts',
    'historical_invoices',
    'historical_jobs',
    'import_jobs',
    'import_mapping_profiles',
    'import_rows',
    'integrity_alerts',
    'invoice_reminders',
    'invoices',
    'job_card_check_in_ticks',
    'job_card_check_ins',
    'job_card_complaints',
    'job_card_findings',
    'job_card_inventory_items',
    'job_card_photos',
    'job_card_quality_checks',
    'job_card_releases',
    'job_card_repairs',
    'job_cards',
    'mail_accounts',
    'mail_messages',
    'mail_style_samples',
    'meeting_rooms',
    'news_posts',
    'notification_preferences',
    'notification_reads',
    'organisation_modules',
    'organisations',
    'part_batch_consumptions',
    'part_batches',
    'part_categories',
    'part_fitments',
    'part_quantity_consumptions',
    'part_request_slip_lines',
    'part_request_slips',
    'part_serials',
    'part_stock',
    'part_types',
    'part_units_of_measure',
    'parts',
    'payments',
    'pdi_inspections',
    'pdi_items',
    'permissions',
    'plant_defects',
    'plant_kit_checks',
    'plant_kit_issues',
    'plant_kits',
    'plant_qa_audits',
    'plant_routes',
    'plant_shipments',
    'plant_station_visits',
    'plant_vehicles',
    'platform_modules',
    'pricing_alerts',
    'public_profiles',
    'purchase_cash_movements',
    'push_subscriptions',
    'recycle_bin_items',
    'refunds',
    'release_delegations',
    'reminder_delegates',
    'reminders',
    'road_test_people',
    'road_test_permits',
    'role_permissions',
    'roles',
    'sap_posting_files',
    'sap_posting_lines',
    'security_email_logs',
    'security_incidents',
    'service_estimate_line_items',
    'service_estimates',
    'service_reminder_logs',
    'sessions',
    'site_visits',
    'states',
    'suppliers',
    'support_mailboxes',
    'support_queue_members',
    'support_queues',
    'support_replies',
    'support_settings',
    'support_tickets',
    'teams',
    'user_roles',
    'users',
    'vehicle_gate_exits',
    'vehicle_history_records',
    'vehicle_inspection_items',
    'vehicle_inspections',
    'vehicle_owner_changes',
    'vehicle_service_cancellation_requests',
    'vehicle_service_close_requests',
    'vehicle_service_complaints',
    'vehicle_services',
    'verifications',
    'visits',
    'warranties',
    'warranty_claims',
    'warranty_policies',
    'warranty_policy_deletion_requests',
    'warranty_provider_deletion_requests',
    'warranty_providers',
    'whatsapp_messages'
    -- tables:end
  ];
  present text[];
  outside text;
BEGIN
  SELECT array_agg(n ORDER BY n) INTO present
  FROM unnest(wanted) AS n
  WHERE to_regclass(format('public.%I', n)) IS NOT NULL;
  IF present IS NULL THEN
    RAISE NOTICE 'None of the application tables exist here: nothing to empty.';
    RETURN;
  END IF;

  -- CASCADE must never reach a table outside the list (e.g. in another schema).
  SELECT string_agg(DISTINCT format('%I.%I', cn.nspname, c.relname), ', ') INTO outside
  FROM pg_constraint k
  JOIN pg_class c ON c.oid = k.conrelid
  JOIN pg_namespace cn ON cn.oid = c.relnamespace
  JOIN pg_class r ON r.oid = k.confrelid
  JOIN pg_namespace rn ON rn.oid = r.relnamespace
  WHERE k.contype = 'f'
    AND rn.nspname = 'public' AND r.relname = ANY (present)
    AND NOT (cn.nspname = 'public' AND c.relname = ANY (present));
  IF outside IS NOT NULL THEN
    RAISE EXCEPTION 'Stopped, nothing was emptied: % refer(s) to the application tables and would be emptied too.', outside;
  END IF;

  EXECUTE 'TRUNCATE TABLE '
    || (SELECT string_agg(format('public.%I', n), ', ') FROM unnest(present) AS n)
    || ' RESTART IDENTITY CASCADE';
  RAISE NOTICE 'Emptied % application tables (% of the list are not in this database yet and were skipped).',
    cardinality(present), cardinality(wanted) - cardinality(present);
END
$$;

COMMIT;

-- The check: every table of the "public" schema and its rows (all 0).
SELECT t.tablename AS table_name,
       (xpath('/row/n/text()',
              query_to_xml(format('SELECT count(*) AS n FROM public.%I', t.tablename), false, true, '')))[1]::text::bigint AS rows
FROM pg_tables t
WHERE t.schemaname = 'public'
ORDER BY rows DESC, table_name;
