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
| `ADMIN_EMAIL` | the Google email(s) of the Platform Administrators; for more than one, separate with commas (`a@x.com,b@y.com`) |
| `BILLING_GRACE_DAYS` | optional: days after a shop's paid period ends before it is blocked (default 0) |
| `GOOGLE_CLIENT_ID` / `VITE_GOOGLE_CLIENT_ID` | the same Google OAuth Client ID in both |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `MAIL_FROM` | optional: to send emails (invitations, reset links, customer replies, payment reminders, reports). Without them the admin screens show links to copy and "Send to customer" is turned off |
| `ALERT_WEBHOOK_URL`, `RETURNS_PLATFORM_CALLBACK_URL` | optional fallbacks. Normally set in the app: Admin Panel > API, RMS & Batch > Connections (alert webhook, default and per-shop returns platform URL) |
| `GEMINI_API_KEY` | optional: for the AI features (image studio and voice notes) |
| `GOOGLE_CLOUD_PROJECT` | optional: the Google Cloud project ID to use Vertex AI, billed to that project's Cloud billing account. Leave unset to use the Gemini API (AI Studio prepaid credit) |
| `GEMINI_IMAGE_MODEL`, `GEMINI_TRANSCRIBE_MODEL` | optional: default to the low-cost `gemini-3.1-flash-lite-image` (1K images only) and `gemini-3.5-flash-lite` |
| `GEMINI_IMAGE_MODEL_HD` | optional: the model for 2K / 4K images and extra-wide shapes (default `gemini-3.1-flash-image`; costs more per image) |
| `SEED_DEMO_MERCHANTS` | `false` to start without demo shops |
| `LEGAL_OWNER_NAME` | the person or company that runs the service (shown on /privacy and /terms) |
| `LEGAL_CONTACT_EMAIL` | contact for privacy questions and deletion requests |

Make new secrets for production; never reuse the local ones. A random value:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Set them with `heroku config:set NAME=value -a <app-name>` or in the dashboard (Settings, Config Vars).
Check that nothing is missing: `heroku run npm run check:env -a <app-name>`.

## 3. Google sign-in

Google Cloud Console, APIs & Services, Credentials, your OAuth client: add `https://<app-name>.herokuapp.com` (and your own domain, if any) under **Authorized JavaScript origins**. No redirect URI is needed.

### Publishing the Google sign-in (Google Auth Platform)

- **Branding:** app name `Tudu Returns Fraud Agent`, logo `public/tudu-logo-120.png` (120x120), home page `https://<app-name>.herokuapp.com/`, privacy policy `https://<app-name>.herokuapp.com/privacy`, terms `https://<app-name>.herokuapp.com/terms`, and the authorized domain.
- **Audience:** Publish app. The app only asks for email and profile, so no security review is needed; adding a logo means Google checks the branding first (usually a few days).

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
