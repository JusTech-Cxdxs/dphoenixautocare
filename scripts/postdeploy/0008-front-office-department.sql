-- One workshop, simple departments: every branch that has a Workshop
-- department also gets a Front Office department, for the people at the
-- front desk. Added only where missing; nothing is changed or removed.
INSERT INTO "departments" ("id", "branchId", "name", "slug", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, d."branchId", 'Front Office', 'front-office', true, now(), now()
FROM "departments" d
WHERE d."slug" = 'workshop'
  AND NOT EXISTS (SELECT 1 FROM "departments" x WHERE x."branchId" = d."branchId" AND x."slug" = 'front-office');
