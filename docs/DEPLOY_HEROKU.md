# Deploying to Heroku

## Before you start

- Run **one web dyno only**. The app keeps its data in memory and saves it to PostgreSQL every few seconds; two dynos would overwrite each other.
- Heroku restarts each dyno about once a day. Saved data is safe in PostgreSQL; changes from the last few seconds before a restart may be lost.
- The app saves no files on disk, so Heroku's temporary disk is fine.

## 1. Create the app and the database

```bash
heroku login
heroku create <app-name>
heroku addons:create heroku-postgresql:essential-0 -a <app-name>   # sets DATABASE_URL
heroku ps:scale web=1 -a <app-name>
```

## 2. Settings (config vars)

Set these **before the first deploy**: `VITE_GOOGLE_CLIENT_ID` is built into the page during the build.

| Setting | Value |
|---|---|
| `NODE_ENV` | `production` |
| `APP_URL` | `https://<app-name>.herokuapp.com` (or your own domain) |
| `TRUSTED_PROXIES` | `1` (Heroku's router, so rate limits see the visitor's real address) |
| `DATABASE_SSL` | `true` |
| `FRAUD_AGENT_API_KEY` | new random value, at least 24 characters |
| `RMS_WEBHOOK_SECRET` | new random value, at least 24 characters |
| `AUTH_SESSION_SECRET` | new random value, at least 32 characters |
| `DATA_ENCRYPTION_KEY` | new random value, at least 16 characters. Keep a backup: without it saved authenticator secrets cannot be read |
| `ADMIN_EMAIL` | the Google email of the Platform Administrator |
| `GOOGLE_CLIENT_ID` / `VITE_GOOGLE_CLIENT_ID` | the same Google OAuth Client ID in both |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `MAIL_FROM` | optional: to send invitation and reset emails |
| `GEMINI_API_KEY` | optional: for the AI features |
| `SEED_DEMO_MERCHANTS` | `false` to start without demo shops |

Make new secrets for production; never reuse the local ones. A random value:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Set them with `heroku config:set NAME=value -a <app-name>` or in the dashboard (Settings, Config Vars).
Check that nothing is missing: `heroku run npm run check:env -a <app-name>`.

## 3. Google sign-in

Google Cloud Console, APIs & Services, Credentials, your OAuth client: add `https://<app-name>.herokuapp.com` (and your own domain, if any) under **Authorized JavaScript origins**. No redirect URI is needed.

## 4. Deploy

```bash
heroku git:remote -a <app-name>
git push heroku <branch>:main
```

Heroku installs the packages, runs `npm run build`, then starts the app with the `Procfile` (`npm start`). The database tables are created on the first start.

## 5. Check

```bash
curl https://<app-name>.herokuapp.com/api/v1/health      # {"status":"ok"}
heroku logs --tail -a <app-name>
```

Then sign in with Google as the administrator, set up the 6-digit authenticator code, and create the first shop.
