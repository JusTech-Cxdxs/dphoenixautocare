# Speed measurements

How the Phase 4 numbers were taken. Everything here is for a test machine with a throwaway database: never point it at the live site.

## What it measures

- **Pages**: each page is loaded once to warm it, then 5 times. It records the median server time (the whole answer, read on the same machine), the number of database queries in that request, and the slowest query. The pages are read as the demo organisation's MD, Front Desk and a technician, plus the demo customer in the Client Portal.
- **Actions**: the daily jobs done in the browser: a walk-in checked in, the Job Order saved, the estimate saved, approved and sent, a payment recorded, and the release. The clock starts when the button can be pressed (the page has loaded) and stops when the answer shows on screen (watched inside the page, so the test runner's polling does not add to it); every query in between is counted. `PERF_TRACE_ACTIONS=1` prints each action's distinct queries. Three rounds (`PERF_ACTION_RUNS`), each with a new walk-in; the table shows the median.

## Counting the queries

The shared Prisma client (`packages/database/src/index.ts`) writes one `[prisma-query] <ms> <sql>` line per query to its output when it is started with `PRISMA_QUERY_STATS=1`. The setting is off by default. It is also ignored on a hosted deployment (Vercel or Render), whatever the variable says. The harness reads those lines between two marks, and runs one request at a time.

## Running it

1. Build and start the portal (and the Client Portal) as for the browser tests, with the demo loaded (`npm run demo:people` and `npm run demo:ensure` with `DEMO_STAFF_PASSWORD` set to the test-only demo password in `apps/portal/e2e/people.ts`). Start each server with `PRISMA_QUERY_STATS=1`, and send its output to a file:

   ```sh
   (cd apps/portal && PRISMA_QUERY_STATS=1 npx next start -p 3001 > /tmp/portal.log 2>&1 &)
   (cd apps/website && PRISMA_QUERY_STATS=1 npx next start -p 3002 > /tmp/website.log 2>&1 &)
   ```

2. Run the harness:

   ```sh
   PERF_PORTAL_LOG=/tmp/portal.log PERF_WEB_LOG=/tmp/website.log PERF_OUT=/tmp/perf.json \
   E2E_BASE_URL=http://localhost:3001 E2E_WEBSITE_URL=http://localhost:3002 \
   npx playwright test --config=scripts/perf/perf.config.ts
   ```

   It prints a table and writes the rows to `PERF_OUT` as JSON. `PERF_RUNS` changes the number of timed loads (default 5).

3. To see where one page's queries go, `PERF_TRACE=/workshop` (and `PERF_TRACE_AS=frontdesk`, default `md`) with `-g "trace one page"` prints each distinct query and how many times it ran. `PERF_NET=1` prints every request an action's tap makes, with its timing. `PERF_APPROVE_AND_SEND=1` times the one-tap "Approve and send to the customer" in place of the two steps. `PERF_NO_NUDGE=1` switches off the page's commit nudge (`apps/portal/components/CommitNudge.tsx`), to show what it changes: without it, an answer that is already in can wait 2 to 5 seconds for the next unrelated update before React shows it.

## With the live site's round trips

On the live site the portal (Vercel) and the database (Supabase) are in different places, so every query waits for the network. To see what that does, put the latency proxy between a second portal and Postgres. It holds everything for 10 ms in each direction, about 20 ms per query:

```sh
node scripts/perf/latency-proxy.mjs 5499 localhost:5432 10 &
(cd apps/portal && PRISMA_QUERY_STATS=1 DATABASE_URL=postgresql://…@localhost:5499/<db> npx next start -p 3009 > /tmp/portal-slow.log 2>&1 &)
PERF_PORTAL_LOG=/tmp/portal-slow.log E2E_BASE_URL=http://localhost:3009 … npx playwright test --config=scripts/perf/perf.config.ts
```

The proxy belongs to the harness only. The app never adds a delay.
