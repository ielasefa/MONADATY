import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import { postgresCliConfig } from "./postgres-cli-config";
import { verifyProductionDbTarget } from "./production-db-target";

const role = "monadaty_web_runtime";

function query(url: string, sql: string): string {
  const db = postgresCliConfig(url);
  try {
    return execFileSync("psql", [
      "-XAtq", "--set=ON_ERROR_STOP=1", "--set=VERBOSITY=terse",
      `--host=${db.host}`, `--port=${db.port}`, `--username=${db.user}`, `--dbname=${db.database}`,
    ], { input: sql, env: { ...db.env, PGCONNECT_TIMEOUT: "10" }, encoding: "utf8", timeout: 30_000, stdio: ["pipe", "pipe", "pipe"] }).trim();
  } catch (error) {
    const detail = (error as { stderr?: string }).stderr?.match(/(?:ERROR|FATAL):[^\n]*/)?.[0];
    throw new Error(detail?.replace(/\b[a-f0-9]{64}\b/g, "[redacted]") || "Production PostgreSQL command failed.");
  } finally {
    db.cleanup();
  }
}

function main() {
  const activeUrl = process.env.DATABASE_URL;
  const maintenanceUrl = process.env.MAINTENANCE_URL;
  const githubEnv = process.env.GITHUB_ENV;
  if (!activeUrl || !maintenanceUrl || !githubEnv) throw new Error("The production deployment environment is incomplete.");
  const { app, appLogin, pooled } = verifyProductionDbTarget(activeUrl, maintenanceUrl, true);
  if (process.argv.includes("--require-password-changes")) {
    const count = query(activeUrl, `
      WITH renewed AS (
        UPDATE public.admins SET "mustChangePassword" = true, "sessionToken" = NULL
        WHERE NOT "mustChangePassword" OR "sessionToken" IS NOT NULL
        RETURNING 1
      )
      SELECT count(*) FROM renewed;
    `);
    if (!/^\d+$/.test(count)) throw new Error("Could not verify the admin password-renewal result.");
    console.log(`Password renewal required for ${count} admin accounts.`);
    return;
  }
  if (query(activeUrl, "SELECT current_user;") === role) {
    console.log("The restricted production login is already configured.");
    return;
  }

  const password = randomBytes(32).toString("hex");
  query(maintenanceUrl, `
    BEGIN;
    SET LOCAL lock_timeout = '5s';
    DO $bootstrap$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN
        CREATE ROLE ${role} LOGIN;
      END IF;
      IF EXISTS (
        SELECT 1 FROM pg_roles WHERE pg_has_role('${role}', oid, 'MEMBER')
        AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
      ) THEN
        RAISE EXCEPTION 'The reserved application role has elevated privileges';
      END IF;
      EXECUTE format('GRANT CONNECT ON DATABASE %I TO ${role}', current_database());
    END
    $bootstrap$;
    ALTER ROLE ${role} PASSWORD '${password}';
    GRANT USAGE ON SCHEMA public TO ${role};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role};
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role};
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role};
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${role};
    DO $bootstrap$
    BEGIN
      IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
        REVOKE ALL ON public._prisma_migrations FROM ${role};
      END IF;
    END
    $bootstrap$;
    COMMIT;
  `);

  app.username = pooled ? `${role}.${appLogin.split(".").at(-1)}` : role;
  app.password = password;
  const candidate = app.href;
  console.log(`::add-mask::${candidate}`);
  console.log(`::add-mask::${password}`);
  if (query(candidate, "SELECT current_user WHERE EXISTS (SELECT 1 FROM public.products LIMIT 1) OR has_table_privilege(current_user, 'public.products', 'SELECT');") !== role) {
    throw new Error("The new production login could not read the catalog.");
  }
  appendFileSync(githubEnv, `DATABASE_URL=${candidate}\nPRODUCTION_DATABASE_CHANGED=true\n`);
  console.log("Restricted production login provisioned and verified.");
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Failed to prepare the production database.");
  process.exitCode = 1;
}
