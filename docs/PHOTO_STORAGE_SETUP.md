# Job Card photos: storage setup

Photos taken at check-in (and, from Stage 3, during the examination, the work,
the quality check and at release) are kept in **Supabase Storage**, in a
**private** bucket. The database only keeps who took each photo, when, at which
stage, and where it is stored.

Until the steps below are done, everything else works as before and the photo
panels say "Photo storage is not set up yet".

## 1. Create the bucket (Supabase dashboard, about 2 minutes)

1. Open the Supabase project that holds the D'Phoenix database.
2. Go to **Storage** → **New bucket**.
3. Fill in:
   - **Name:** `job-photos`
   - **Public bucket:** **off** (private). Photos are only ever served through
     the staff app and the client portal after they check who is asking.
   - **Restrict file upload size:** on, **2 MB**
   - **Allowed MIME types:** `image/jpeg, image/png, image/webp`
4. Save. No policies are needed: the apps reach the bucket from the server
   with the service key, which passes Storage's row-level security.

## 2. Add the settings in Vercel (both projects)

In **dphoenix-staff** and in **dphoenix-customers**, under
**Settings → Environment Variables** (Production, Preview and Development):

| Name | Value |
| --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API → `service_role` key |
| `SUPABASE_URL` | Supabase → Project Settings → API → Project URL (only if `NEXT_PUBLIC_SUPABASE_URL` is not already set) |
| `SUPABASE_STORAGE_BUCKET` | Optional. Leave it out to use `job-photos`. |

Mark `SUPABASE_SERVICE_ROLE_KEY` as **Sensitive**. It is read on the server
only and is never sent to a browser. Never paste it anywhere else.

Then redeploy both projects (Deployments → the latest → Redeploy) so they pick
the settings up.

## 3. Check it

1. Sign in to the staff app, open any Job Card in the **demo** organisation and
   choose **Fill in the check-in**.
2. Tap **Take photo** next to "Front". The tick turns green and the photo shows
   with the time and your name.
3. In Supabase → Storage → `job-photos` you see a folder per organisation with
   `job-cards/<job id>/…jpg` inside.

## What it costs

Nothing on the free plans. Photos are shrunk in the browser to 1600 px on the
longest side (JPEG), usually 150–350 KB each, so Supabase's free 1 GB holds
roughly 3,000–6,000 photos. A Job Card holds at most 80 photos. Removed photos
are deleted from the bucket.

## For developers

For local runs and the browser tests, a folder can stand in for the bucket:
set `PHOTO_STORAGE_DIR=/some/folder`. It is ignored on Vercel.
