# Monthly database backups

The `Monthly database backup to Google Drive` workflow runs on the first day of each month at 03:15 UTC. It is prepared but stays disabled until `GOOGLE_DRIVE_BACKUPS_ENABLED=true` is set as a GitHub repository variable.

The monthly upload is a CMS encrypted bundle (`.tar.gz.cms`). It contains a PostgreSQL dump of the application's `public` schema and two ZIP files from the Azure App Service persistent folders, `/home/data/monadaty/uploads` and `/home/data/monadaty/invoices`. The repository contains the checked-in storefront images. The workflow downloads the folders through the [Kudu Zip API](https://github.com/projectkudu/kudu/wiki/REST-API#zip) using the existing Azure identity. Both persistent folders must exist and be accessible to that identity when you run the first verification.

## Activate once the Drive folder is supplied

1. Enable the Google Drive API in the Google Cloud project and create an OAuth client. Authorize the Google account that owns the backup folder with offline access and the `https://www.googleapis.com/auth/drive.file` scope. Ensure the folder is accessible to the app (for an existing folder not created/selected through the app, authorization may require the full Drive scope). Use a production OAuth consent configuration; testing refresh tokens can expire after seven days.
2. In repository **Settings → Secrets and variables → Actions**, add `GOOGLE_DRIVE_ID` (the folder ID), `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, and `GOOGLE_DRIVE_REFRESH_TOKEN`. Keep these values out of chat and version control. The workflow uses the separate `DATABASE_MIGRATION_URL` login for the dump. It confirms that the URL points to the same PostgreSQL endpoint and database as the live application and uses the CA from Azure.
3. Run the workflow manually from **Actions**. It validates the PostgreSQL dump and both ZIP files, packages and encrypts them with the recovery certificate, then checks the uploaded size and MD5 checksum. A failed backup/upload fails the job; temporary archives are removed afterward. The monthly workflow uploads the encrypted bundle directly to Drive. The Azure migration workflow uploads only a CMS encrypted archive with a 30-day retention.
4. After the first successful upload, set the repository variable `GOOGLE_DRIVE_BACKUPS_ENABLED` to `true` to activate the monthly schedule.

Drive backups accumulate without automatic deletion. Local backups keep the latest 12 archives. The schedule follows UTC so its Casablanca local hour can change during Ramadan.

## Local backup

Run `npm run backup:local`. The archive is saved in the ignored `backups/` directory. To send it to Drive, encrypt the archive with the recovery certificate before running the uploader with Drive credentials configured in the shell.

```sh
archive=/absolute/path/to/monadaty-backup.sql.gz
umask 077
openssl cms -encrypt -aes-256-gcm -binary -outform DER -in "$archive" \
  -out "$archive.cms" -recip scripts/backup-recipient.pem -keyopt rsa_padding_mode:oaep
npm run backup:drive -- "$archive.cms"
```

## Restore

The public certificate is `scripts/backup-recipient.pem`. Keep the corresponding private key in the owner's protected recovery storage, with a separate offline copy. GitHub Actions uses the certificate and never needs the private key. Losing the private key prevents recovery of encrypted archives.

Decrypt into a private temporary directory, using the .cms filename and matching certificate for the archive:

```sh
umask 077
openssl cms -decrypt -binary -inform DER -in monadaty-full.tar.gz.cms \
  -recip scripts/backup-recipient.pem \
  -inkey "$HOME/.config/monadaty/recovery/backup-private.pem" \
  -out monadaty-full.tar.gz
```

For a pre-migration archive, use the same command with `production-backup.sql.gz.cms` and output to `production-backup.sql.gz`. Extract the monthly bundle into the private directory. Pass the SQL archive to `scripts/restore-db.ts` with that directory as `BACKUP_DIR`. Set `DATABASE_URL` to a loopback PostgreSQL connection with an unused database name. The script creates this database and restores the application's `public` schema in one transaction. Extract each ZIP into its matching uploads or invoices folder in the recovery environment and verify that images and invoice downloads open. For the underlying managed Supabase project, use [Supabase database backups](https://supabase.com/docs/guides/platform/backups).

References: [Google Drive uploads](https://developers.google.com/workspace/drive/api/guides/manage-uploads), [offline OAuth access](https://developers.google.com/identity/protocols/oauth2/web-server#offline).


## Azure database roles

Configure the App Service `DATABASE_URL` with a PostgreSQL login that has schema usage and the required table and sequence privileges for the application. The login must not own app tables, create objects in the schema, hold administrative privileges, or be a member of a role that grants those privileges. Preserve the deployed CA and verified TLS.

Set `DATABASE_MIGRATION_URL` as a GitHub Actions secret for a separate maintenance login that owns the affected schema objects. The workflows use the existing repository `DATABASE_URL` secret as the maintenance connection when the dedicated secret is unset. Use the same production database. The release workflow validates the runtime identity, backs up before changes, applies migrations with the maintenance login and grants access to the shared rate limit table. It removes Supabase Data API grants from the application schema and checks that the application role can access the new table before deployment.

The **Initialize production security** option provisions the application login and updates Azure to use it. Set a fresh GitHub Actions `SESSION_SECRET` before running this option. The release uses it in Azure and requires admins to renew their passwords after deployment.

MONADATY uses Prisma through a direct PostgreSQL connection. Turn off the Supabase Data API for this database in its [Data API settings](https://supabase.com/dashboard/project/_/integrations/data_api/settings).

Azure holds a separate `ADMIN_TOTP_KEY` for encrypted administrator authenticator secrets. Transfer it through protected settings when restoring the application to a new App Service. Keep a protected copy alongside the other application secrets. Individual administrators can use their one-time recovery codes if their authenticator is unavailable.

Leave `TRUSTED_PROXY_HOPS` unset or set it to `0` unless Azure ingress is restricted to the verified trusted proxies and you have confirmed how many append to `X-Forwarded-For`. With no trusted proxy count the service applies the shared global, account, and phone limits.
