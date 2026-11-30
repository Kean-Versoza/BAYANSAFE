# BAYANSAFE

SBIT-3H project — a Philippine smart community disaster intelligence and preparedness response game built with React, Express, and PostgreSQL.

## Groupmate setup checklist

If you pull this project from the repo, it can work locally, but you need to set up your own environment first. Git contains the code and database migrations, **not** your `.env`, secrets, local database data, or Vercel environment variables.

### 1. Prerequisites

- **Node.js >= 22** (see `package.json` `engines`)
- **npm**
- **PostgreSQL 18** recommended for local development
  - The default local config expects `localhost:5433` and database `bayansafe`.
  - You can use a local PostgreSQL install, Docker, or a hosted Postgres/Neon database.

### 2. Clone/pull the correct branch

```bash
git clone https://github.com/Kean-Versoza/BAYANSAFE.git
cd BAYANSAFE
git checkout <branch-name>
git pull
```

Make sure you have the **committed/pushed** code you expect. Uncommitted local changes on someone else's machine are not included in a pull.

### 3. Create your local `.env`

Copy the example file and fill in your values:

```bash
# Windows
copy .env.example .env

# macOS/Linux
cp .env.example .env
```

At minimum, set:

- `DATABASE_URL` (or `PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD`)
- `ADMIN_EMAIL`
- `ADMIN_PASSWORD`
- `SESSION_SECRET` (recommended; use a long random string)

`.env` is gitignored. **Do not commit it.** Each developer/machine should have its own `.env`.

### 4. Install dependencies

```bash
npm install
```

This also installs client dependencies via `postinstall`.

### 5. Set up the database

Make sure PostgreSQL is running, then run:

```bash
npm run db:setup
```

Useful scripts:

```bash
npm run db:check   # checks database connectivity/config
npm run db:setup   # creates DB if missing and applies migrations
npm run db:push    # manual local -> hosted data copy (use carefully)
```

Notes:

- `db:setup` applies migrations/schema. It does **not** copy another teammate's existing local data.
- If you need existing data, export/import it separately or use a shared hosted development database intentionally.
- For hosted databases (Neon/Supabase/Railway), set `DATABASE_URL` and usually `DATABASE_SSL=true`.

### 6. Run the app

Development:

```bash
npm run dev
```

Production-style local run:

```bash
npm run build
npm start
```

## Local database options

### Option A: Local PostgreSQL install

Use a PostgreSQL 18 install and create/use a database that matches `.env`. Default example:

```env
DATABASE_URL=postgresql://bayansafe:bayansafe@localhost:5433/bayansafe
```

### Option B: Docker

`docker-compose.yml` provides a local PostgreSQL 18 container on port `5433`:

```bash
docker compose up -d
```

Then make sure your `.env` uses the same port/database credentials. Stop it with:

```bash
docker compose stop
```

Remove container + data volume:

```bash
docker compose down -v
```

## Optional integrations

These features work only when configured:

- **Email (`MAIL_*`)**: required for mail sending features. If not configured, mail-dependent flows may be skipped/fail gracefully depending on the feature.
- **Google sign-in (`GOOGLE_CLIENT_ID`)**: required for "Continue with Google". Add your local/dev/prod origins in Google Cloud OAuth settings.

## Vercel / deployed environment

Pulling code from Git does **not** configure deployment.

For Vercel, set environment variables in **Project > Settings > Environment Variables** for Production/Preview/Development as needed:

- `DATABASE_URL`
- `ADMIN_EMAIL`
- `ADMIN_PASSWORD`
- `SESSION_SECRET`
- `DATABASE_SSL` (`true` for most hosted databases)
- `PGPOOL_MAX` (keep low on serverless, e.g. `1` or `2`)
- `MAIL_*` if email should work
- `GOOGLE_CLIENT_ID` if Google sign-in should work

The live Neon/Vercel credentials are not stored in Git. Use your own deployment credentials/environment when deploying from your own account.

## Password rules

- **Player accounts**: password must be at least 8 characters and include 1 uppercase, 1 lowercase, 1 number, and 1 special character.
- **Admin dashboard password**: set by `ADMIN_PASSWORD` in `.env` / Vercel env. It is intentionally exempt from player password rules for easy admin access; use a strong, site-only password.

## Troubleshooting

- **`npm install` fails due to Node version**: install Node 22+.
- **Database connection errors**: confirm PostgreSQL is running, `.env` matches your DB host/port/user/password/name, and run `npm run db:check`.
- **Port mismatch**: `.env.example` uses `5433`; Docker compose maps `5433:5432`; change only if you know your local Postgres port.
- **Login/admin issues on deployed site**: verify Vercel env vars and redeploy after env changes.
- **Missing data after setup**: expected unless you imported data; migrations create schema only.
