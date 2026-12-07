# Build 4.6.0 · Password Management

Glowmore FGMS Cloud uses Supabase Auth for passwords and session revocation. Active administrators can issue a 24-hour temporary password for a non-admin account from **Administrator → User Management**. Active users can change their own password from the account panel. A user signing in with a temporary password can only change it or sign out. A successful change requires a fresh sign-in.

## Validate in staging

Use a separate Supabase project with the existing FGMS schema, RLS policies, RPCs, and anonymized fixtures. The incremental migration assumes that schema already exists. Create dedicated test accounts and records only in staging. Point a temporary copy of the frontend at the staging URL and publishable key in `fgms-core.js`.

1. Check the Auth service version via `/auth/v1/health`. The Auth transaction contract was tested with [GoTrue v2.199.0](https://github.com/supabase/auth/blob/v2.199.0/internal/api/token.go). The service must serialize password sign-in against password updates and recheck the verified password hash under a row lock before issuing a session. Confirm this in staging before rollout and after Auth upgrades.
2. Check the existing PostgREST pre-request hook and Realtime publication. The migration aborts if a pre-request hook is already configured. In that case, compose the existing hook with `fgms_require_erp_session` in staging before deployment. FGMS requires authenticated requests for its Data API. The migration preserves publication inserts and updates and disables physical-delete notifications because Realtime cannot enforce row policies on those events. The app's soft deletes remain updates.
3. Apply [the SQL migration](supabase/migrations/202612070001_password_management.sql) once through the project's migration workflow or Supabase SQL Editor. Existing profiles, Auth credentials, and ERP records are left in place. The migration uses Auth table triggers, so include older accounts and any Auth password-hash encryption or migration settings in staging checks. Coordinate changes to Auth hashing or encryption separately since Auth maintenance writes that replace stored hashes also pass through the password guard.
4. Deploy the Edge Function from the repository root. Supply the staging project reference first.

   ```sh
   supabase functions deploy password-management --project-ref "$FGMS_PROJECT_REF" --no-verify-jwt
   ```

   The function verifies the bearer token with Supabase Auth, then checks the live session, actor, and target in PostgreSQL. The gateway flag allows the function to validate modern Supabase tokens itself. Use the managed `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` function variables. Keep the service-role key in the function runtime.
5. When available, configure **Authentication → Hooks → Password Verification Attempt** to call `public.fgms_password_verification`. This sends a specific user-facing error on correct-but-expired credentials. The database blocks session creation for expired credentials even without the hook. If a verification hook already exists, compose the checks within the existing hook in staging.
6. Serve or deploy the static file set, including the new `password-management.js`. Use the HTML, CSS, JS, and manifest from this build together. Test an approved active user, a newly registered pending user, two admins, an ordinary user, and a 24-hour expiry simulated in staging. Confirm the account panel and keyboard behavior on a real iPad running Safari. Exercise the Production, Inventory, Delivery, Re-sort, QC, and Audit Log workflows using staging data.

## Run automated tests

Use Node.js 22 or newer, Docker, Deno 2, and curl.

```sh
node --test tests/password-validation.mjs
deno check --lock=supabase/functions/password-management/deno.lock supabase/functions/password-management/index.ts
tests/run-password-integration.sh
```

The integration runner creates disposable Postgres, GoTrue, and PostgREST containers and starts the actual Edge Function against them. It tests credential validation, role restrictions, registration approval, expiry, revoked access and refresh tokens, table and RPC access, and audit records with local fixtures.

The browser suite uses Playwright Core, verifies CDN downloads over HTTPS, and intercepts all Supabase requests with local fixtures. Install the runner outside the checkout and specify the installed browser or Playwright engine.

```sh
npm install --prefix /tmp/fgms-browser playwright-core@1.61.1
NODE_PATH=/tmp/fgms-browser/node_modules FGMS_BROWSER_EXECUTABLE=/usr/bin/chromium \
  node --test tests/password-browser.cjs
```

For Playwright WebKit, install its matching browser and dependencies, set `FGMS_BROWSER_ENGINE=webkit`, and leave `FGMS_BROWSER_EXECUTABLE` unset. Playwright WebKit is an additional browser-engine check. The staging acceptance test uses iPad Safari itself.

## Production rollout

Use project reference `kzwuycfgvztlvyfbkimh` only after staging and release review pass. Back up the schema and record current Auth hooks and publication settings. Apply the migration, deploy the Edge Function, then deploy the static site files. Verify connectivity and the build using designated test fixtures under the approved production validation procedure. Never validate by resetting an existing user's password.

If the frontend needs to be rolled back, keep the server gate in place while temporary credentials exist. Maintain an available password-change path or coordinate account remediation before retiring the new flow. Rolling back a frontend or migration cannot restore a former password.

The password audit stores the actor and target identifiers, account labels, action, and timestamp. It stores no passwords. The admin UI merges these entries into Audit Log under the authentication module.

For Dashboard deployment, hosted staging, iPad acceptance and rollback, see [the release runbook](DEPLOY-4.6.0.md).
