# DocuTrack backend fixes

Prepared against `rlqptm/DocuTrack` commit `aeafec9aee60470a05c9043226b5a026d5311016`.
These are replacement source files, not a complete copy of the repository. Compare before applying to a newer revision.

## Install (SQL first)

1. Back up your branch. In a staging Supabase project, run `backend/pickup_booking.sql` in the SQL editor as the database owner. It creates a booking function and a capacity trigger; it does not modify existing records or table columns. It is safe to run again.
2. Replace `backend/routes/sync.py` and `backend/routes/requests.py` with the supplied files.
3. Add `backend/request_rules.py`. Keep the existing `schemas.py`, auth files and environment configuration.
4. Restart/redeploy the FastAPI backend using your existing deployment process.
5. Run the checks below before deploying to production. Apply the SQL migration to that project's database before deploying the Python files there too.

The Python booking path requires the SQL function. Do not deploy the Python files without the migration: pickup saves would fail. The backend must continue using the Supabase service-role key, stored only on the server. No frontend, login, route URL, service worker or dependency changes are required.

## What changed

- Student file rules are shared by state saves, request creation and request updates.
- Replacement objects must exist in private storage and match the student/request/requirement folder. Stored size/type and catalogue requirements are checked. Replacements become Pending; browser-supplied verification states and reasons are ignored.
- Required files cannot be omitted on creation. ID requirements accept two images or one PDF, matching the existing UI. A registrar must still inspect whether a PDF contains both sides and whether the content is acceptable.
- New requests use the stored catalogue fee/requirements and account identity, start as Submitted, and receive server-built history. Inserts cannot overwrite another student's request ID.
- Existing registrar-owned fields remain protected during student state saves. Cancellations and corrected-file resubmissions remain available under their existing status rules.
- Uploads cannot overwrite an existing object, and PDF/JPG/PNG signatures are checked before storage.
- Pickup rescheduling works through the existing frontend and PATCH endpoint. The server validates ownership, ready status, future date, open days and capacity. The SQL function locks the settings row while reserving a slot, and a trigger makes registrar assignments respect the same capacity lock.
- Student updates compare the stored status, files, history and pickup snapshot before writing. Conflicts return 409 instead of overwriting a newer review.

## Automated checks

From the repository root, with the existing Python requirements installed:

```sh
python -m unittest discover -s tests -p test_request_fixes.py -v
```

Result here: **32 tests passed**. These use fake Supabase/Storage clients and do not read credentials or contact production.

The SQL migration was also executed in embedded PostgreSQL (PGlite): **15 integration assertions passed**, covering valid bookings, full/closed dates, stale snapshots, ownership, past/invalid dates, registrar capacity enforcement, function permissions and repeat installation. PGlite is only an optional testing tool; it is not an app dependency.

To repeat the optional SQL check, install `@electric-sql/pglite` in a temporary folder, then set `NODE_PATH` to that folder's `node_modules` and run:

```sh
node tests/test_pickup_sql.cjs backend/schema.sql
```

## Staging checks with real Supabase

Offline tests do not exercise the deployed Storage service or multiple real server connections. Before production:

1. Sign in as a student; create a request using real front/back images or a PDF. Refresh: the request and Pending files must remain.
2. As registrar, reject a file. As student, upload a valid replacement and resubmit. Refresh both dashboards: Under review and Pending should remain. A student-supplied Verified state must not change registrar verification.
3. Try empty metadata, nonexistent storage paths, another student's paths and a wrong requirement folder through both state and PATCH endpoints. Each must be rejected without changing the stored request.
4. Cancel an eligible request; refresh. Try cancelling Processing or Released: reject it.
5. Reschedule a Ready for pickup request to an open future date; refresh. Closed, past and full dates must be rejected.
6. Set capacity to one on a spare future date. Attempt two bookings concurrently from separate browser sessions: only one should reserve it. Confirm a registrar assignment cannot exceed the limit either.
7. While a student is editing, verify a file as registrar. A stale student save should return 409 and preserve the newer review.

The existing frontend already displays save-error toasts, but some actions show optimistic UI before the save finishes. This package does not change that frontend behavior. Refresh/reload after a conflict rather than repeatedly retrying a stale payload.

## Rollback

Restore the two route files from your previous commit first. The unused helper/function can stay temporarily. To remove the migration afterward:

```sql
DROP TRIGGER IF EXISTS docutrack_pickup_capacity ON public.requests;
DROP FUNCTION IF EXISTS public.docutrack_pickup_capacity_guard();
DROP FUNCTION IF EXISTS public.docutrack_book_pickup(text, uuid, jsonb, jsonb);
NOTIFY pgrst, 'reload schema';
```
