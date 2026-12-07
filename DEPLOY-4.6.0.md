# Build 4.6.0 release runbook

Production GitHub Pages publishes directly from `main`. Keep the PR in draft until the hosted staging checks, including iPad Safari, pass and the production backend is deployed and verified. Keep staging on a different HTTPS origin and a different Supabase project.

## Prepare hosted staging

1. In the Supabase Dashboard, create or select a separate staging project. Record its project reference and publishable key from **Connect** or **Project Settings → API Keys**. The production reference is `kzwuycfgvztlvyfbkimh`.
2. Install the existing ERP schema, including policies, grants, views, RPCs, Auth profile creation trigger, Realtime configuration, and the Build 4.4 Re-sort update. Use the approved schema-only baseline and synthetic fixtures. This repository contains incremental migrations and a test fixture, so use the existing authoritative baseline from the database owner. Leave production accounts, credentials and rows out of staging.
3. Create disposable accounts for two admins, Production, Store, Supervisor, QC, one disabled account and one pending registration. Keep the staging mail configuration confined to disposable inboxes.
4. Follow the Dashboard deployment below against staging. Package the frontend from the PR checkout, substituting the staging values locally.

   ```sh
   export FGMS_STAGING_PROJECT_REF='<staging project reference>'
   export FGMS_STAGING_PUBLISHABLE_KEY='<staging publishable key>'
   node scripts/prepare-release.mjs staging /tmp/fgms-460-staging
   ```

   Upload the contents of the output directory to a separate HTTPS static site or a preview on the organization's approved host. The output directory must be new. The script rejects the production project reference and packages only the browser assets. In **Authentication → URL Configuration**, set the staging Site URL and permitted redirects to the staging HTTPS origin. Open Network Inspector once and verify the browser reaches only the staging Supabase endpoint for application API calls.
5. Complete the checklist below. Record the commit, staging project reference, staging URL, Auth version and test results without saving passwords or tokens.

## Deploy the database migration and Edge Function through the Dashboard

1. Open the target project and confirm its reference in **Project Settings → General**. Use staging first. Keep a schema backup and record the existing Auth hook and publication flags. In **SQL Editor → New query**, run the following read-only preflight. The default migration expects an empty pre-request setting and RLS already enabled on the covered tables.

   ```sql
   select r.rolname, d.datname, setting
   from pg_db_role_setting s
   left join pg_roles r on r.oid = s.setrole
   left join pg_database d on d.oid = s.setdatabase
   cross join lateral unnest(s.setconfig) as setting
   where s.setrole in (0, 'authenticator'::regrole::oid)
     and s.setdatabase in (0, (select oid from pg_database where datname = current_database()))
     and setting like 'pgrst.db_pre_request=%';

   select pubname, pubinsert, pubupdate, pubdelete, pubtruncate
   from pg_publication where pubname = 'supabase_realtime';
   ```

   Check `https://<project-ref>.supabase.co/auth/v1/health` for the Auth version. The integration suite uses GoTrue v2.199.0. The hosted Auth service must supply the same password-update transaction ordering, all-session revocation and sign-in row-lock behavior. If an existing hook or shared publication differs from the tested configuration, pause and validate a composed configuration in staging.
2. In **SQL Editor → New query**, paste the complete [migration](supabase/migrations/202612070001_password_management.sql) from `begin;` through `commit;`. Run once and check for success. Afterward run `select to_regprocedure('public.fgms_password_session()'), to_regprocedure('public.fgms_prepare_password_operation(uuid,uuid,uuid,text,uuid)');`. Both should resolve. Record the migration in the team's deployment history. Avoid replaying it through a second tool.
3. From the same PR checkout, generate the Dashboard editor source.

   ```sh
   node scripts/prepare-release.mjs dashboard /tmp/fgms-460-dashboard
   ```

4. In **Edge Functions → Deploy a new function → Via Editor**, choose the Hello World template if prompted. Set the function name to `password-management`. Replace the complete contents of `index.ts` with the generated `/tmp/fgms-460-dashboard/index.ts`. Click **Deploy function** and wait for success.
5. Open **Edge Functions → password-management → Details**. Turn off **Verify JWT with legacy secret** (the legacy gateway JWT verification setting) and save. The function validates the incoming bearer with Supabase Auth and checks authorization against PostgreSQL. It uses the built-in `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` environment variables. Keep service credentials inside the function runtime.
6. In **Edge Functions → password-management → Test**, send a POST with JSON `{}` using the anon authorization option. Expect HTTP 401 and `Sign in again.` from the function. In staging, use the frontend for the authenticated test cases below. If supported by the plan, configure **Authentication → Hooks → Password Verification Attempt** to use `public.fgms_password_verification`, composing it with existing behavior if needed. The database blocks new sessions for expired credentials independently of this hook.
7. For production, deploy only after staging acceptance. Before merging, verify the SQL and Edge deployment with the read-only checks and the anon request above. Keep existing production accounts and records out of the validation. Rehearse the backend-first interval in staging with the previous frontend and an approved fixture. The normal application sign-in writes login metadata and an audit row, so use the read-only and anonymous checks above in production. Merge only after completing the release gates.

[Supabase Dashboard Edge Function instructions](https://supabase.com/docs/guides/functions/quickstart-dashboard)

## iPad Safari acceptance checklist

Use the staging HTTPS link, disposable accounts and synthetic records. Record iPadOS version, portrait/landscape, commit, result and expected versus observed behavior.

- [ ] Sign in with an existing approved fixture. Register a new fixture and confirm approval is still required. Confirm the sign-in screen has no Forgot Password link.
- [ ] With portrait and landscape orientations, open Change My Password. Check touch targets, focus, software keyboard, scrolling, show/hide, mismatch, a short password, a wrong current password and reuse of the current password.
- [ ] Change the password successfully. Confirm the sign-in screen opens, the previous password fails, the new password works and a second Safari session must sign in again.
- [ ] In Administrator → User Management, verify reset is available for the ordinary fixture and absent for both administrators. Test manual and generated resets on disposable accounts, confirmation, the reveal control and the three status labels.
- [ ] Sign in with a temporary credential. Confirm ERP tabs stay hidden, reload still requires the change and sign-out works. Complete the change and sign in again.
- [ ] In staging only, simulate expiry by setting `fgms_security.password_state.temporary_until` in the past for the known fixture UUID. Verify expired sign-in directs the user to an administrator, User Management shows Temporary Password Expired and a new reset permits recovery.
- [ ] Leave a signed-in session idle for five minutes. Check the warning and sign-out, including with the change-password dialog open.
- [ ] Exercise Production save/edit, Inventory totals, Delivery stock deduction, Re-sort input/output and QC entry/export where enabled in the baseline. Confirm role visibility, two-session Realtime inserts/updates and password audit entries. Use only staging data.

## Rollback

1. If staging fails, leave the PR in draft. Restore the staging frontend or remove its preview and diagnose there.
2. If production needs immediate containment, suspend rollout and keep the password guard and compatible frontend available. Redeploy a known-good password-management Edge Function or restore its previous code in the Dashboard. If there is no known-good version, restrict access to maintenance while recovering. Rolling back static assets alone can strand users with temporary credentials.
3. Before a full rollback, prevent new resets and let affected users complete the existing authorized password-change flow. Safely coordinate any other remediation through the release owner. In SQL Editor, check `select count(*) from fgms_security.password_state where temporary_until is not null;` and `select count(*) from fgms_security.password_operations where completed_in is null and deadline > clock_timestamp();`. Both must be zero. Preserve password audit records and export the deployment metadata if required.
4. Under the approved maintenance window, remove the four FGMS triggers `fgms_password_begin`, `fgms_password_finish`, `fgms_password_assert` on `auth.users` and `fgms_password_auth_session` on `auth.sessions`. Drop only the `fgms_password_session` restrictive policies introduced by this release on the tables listed in the migration. Restore the previous PostgREST pre-request setting and Realtime publication flags captured in preflight. Remove or restore the optional Auth verification hook. Use a transaction for SQL changes, then `notify pgrst, 'reload config';` and `notify pgrst, 'reload schema';`. Retain private password audit data and revoke execution of retired password operation RPCs from `service_role`.
5. Restore the previously deployed static release and retire the Edge Function when it is unused. Verify with staging fixtures first, then using approved read-only production checks. Current password hashes remain in effect and revoked sessions stay revoked. Preserve live production rows and audit data.
