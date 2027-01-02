# Vercel dashboard with a small Render API

Use this for Supabase email sign-in and workspace creation. The Render Blueprint
uses one Free web service and one private Free Key Value instance in Singapore.
It cannot forward tunnels, issue working access links, run tests or store recordings.
Those features need the [full deployment](deployment.md). The reserved
`tunnels.invalid` addresses are intentionally offline. Unsupported actions return 503.

## Database

Use a new private schema in the Supabase project. Keep it out of the Data API
exposed schemas. Run the following once as the project administrator in SQL Editor.
Choose a fresh random password (e.g. 32 random bytes encoded as hex). Replace
the placeholder before running and do not commit the resulting SQL.
If either name already exists, stop and check ownership before proceeding.

```sql
begin;
create role devtunnel_app login password '<REPLACE_WITH_RANDOM_PASSWORD>';
create schema devtunnel;
revoke all on schema devtunnel from public, anon, authenticated;
grant usage, create on schema devtunnel to devtunnel_app;
commit;
```

## Blueprint

Choose the branch containing `render.yaml` in Render's New Blueprint flow.
Review both Free plans before deploying. Use these private inputs:

* `DEVTUNNEL_DATABASE_URL` uses the host from Supabase Connect → Session pooler.
  Use `postgresql+psycopg://devtunnel_app.PROJECT_REF:PASSWORD@POOLER_HOST:5432/postgres?sslmode=require`.
  Use the new role password (URL-encode special characters). Never use the admin password.
* `DEVTUNNEL_SUPABASE_URL` is the project's HTTPS origin.
* `DEVTUNNEL_SUPABASE_PUBLISHABLE_KEY` is the project's publishable key.

Render generates independent server secrets, connects Redis internally and starts
the API with `python -m backend.render`. Migrations run at startup with only
the private schema on the search path. The first request after sleep may time
out on Vercel. Open the API's `/healthz` and wait for an OK response before retrying.

## Dashboard

Use the dashboard code with proxy token support. Save the following in Vercel
Production and deploy that revision. Keep the token sensitive and server-side.

* `DEVTUNNEL_API_URL` is the web service's HTTPS origin without a path.
* `DEVTUNNEL_API_TOKEN` is the value Render generated under that same name.
* `DEVTUNNEL_DASHBOARD_URL` must match the dashboard origin in the Blueprint
  and the Supabase Site URL. The default is `https://dev-tunnel-ten.vercel.app`.

Check that a direct request to `/api/v1/me` gets 403. Test email confirmation,
sign-in and workspace creation through the dashboard. The default Supabase
mailer is restricted to team addresses. Configure SMTP before inviting users.
