# Database backups

The Supabase org is on the **free plan**, which has **no automated
backups**. `.github/workflows/db-backup.yml` is the backup: every
week (Mondays ~01:47 IST) it `pg_dump`s the database, verifies the
dump is readable, encrypts it with gpg (AES256), and stores it as a
GitHub Actions artifact for 30 days. The repo is public, so the
artifact is always encrypted and the connection string never appears
in code or logs.

Status: **UNVERIFIED** until the first successful run after the
one-time setup below.

## One-time setup (owner, ~5 minutes)

GitHub repo → **Settings → Secrets and variables → Actions → New
repository secret**. Add both:

### 1. `SUPABASE_DB_URL`

The **session pooler** connection string — not the direct
connection. Supabase's direct connection (`db.<ref>.supabase.co`) is
**IPv6-only** and GitHub runners are IPv4, so a direct string will
simply time out. The session pooler is IPv4-compatible and behaves
like a direct connection for `pg_dump` (the transaction pooler on
port 6543 does not — don't use that one either).

Get it from: Supabase Dashboard → your project → **Settings →
Database → Connection string → Session pooler**. It looks like:

```
postgresql://postgres.<project-ref>:[YOUR-PASSWORD]@aws-0-<region>.pooler.supabase.com:5432/postgres
```

Replace `[YOUR-PASSWORD]` with the database password (reset it in
the same Settings page if you don't have it — note that resetting
changes the password everywhere it is used). Paste the whole string
as the secret value. Never paste it into chat, code, or an issue.

### 2. `BACKUP_PASSPHRASE`

A strong passphrase you invent (20+ characters). Store it offline —
password manager or paper. **If you lose it, every backup is
unreadable.** It is only ever used to encrypt/decrypt these dumps;
don't reuse your database or account password.

### 3. Verify

GitHub repo → **Actions → Database backup → Run workflow**. A green
run with an `ascend-db-backup-<run-id>` artifact at the bottom of
the run page means the pipeline works end to end. Do this once
after setup, and again after any password reset.

## Restore

1. Download the artifact from the workflow run and unzip it — you
   get `ascend-backup.dump.gpg`.
2. Decrypt (you'll be prompted for `BACKUP_PASSPHRASE`):

   ```sh
   gpg --decrypt --output ascend-backup.dump ascend-backup.dump.gpg
   ```

3. Restore into a **new** Supabase project (or local Postgres 17)
   using its session-pooler connection string:

   ```sh
   docker run --rm -v "$PWD:/backup" postgres:17 \
     pg_restore --no-owner --no-privileges \
       --dbname "<session-pooler-connection-string>" \
       /backup/ascend-backup.dump
   ```

   Expect some errors about roles/extensions that already exist in
   a fresh Supabase project — check that the `public` and `auth`
   schema tables and row counts landed before pointing the app at
   it. Test a restore before you ever need one for real.

## Limits to know

- Artifacts expire after **30 days** (about 4 weekly backups kept).
  For a longer archive, download one artifact a month and keep it
  somewhere private.
- GitHub disables scheduled workflows in public repos after **60
  days without repo activity** (it emails the owner first). Any
  commit or a manual **Run workflow** re-arms it.
- GitHub emails the repo owner when a scheduled run fails — a
  failure email means that week's backup did not happen.
- This covers the Postgres database only. Storage buckets (none in
  use for user data today — progress photos are device-only) and
  Auth settings/dashboard config are not in the dump.
