import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { postgresCliConfig } from "./postgres-cli-config";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required.");

const db = postgresCliConfig(databaseUrl);
try {
  const args = [
    "--no-psqlrc", "--tuples-only", "--no-align", "--set=ON_ERROR_STOP=1",
    `--host=${db.host}`, `--port=${db.port}`, `--username=${db.user}`, `--dbname=${db.database}`,
  ];
  const run = (...commands: string[]) => execFileSync("psql", [...args, ...commands], {
    env: db.env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const status = () => run("--command", `
    SELECT CASE
      WHEN to_regclass('public.order_items') IS NULL THEN 'missing-table'
      WHEN NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'order_items' AND column_name = 'unitCost'
      ) THEN 'needed'
      WHEN EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'order_items' AND column_name = 'unitCost'
          AND data_type = 'text' AND is_nullable = 'YES'
      ) THEN 'ready'
      ELSE 'unexpected-column'
    END
  `);
  const rateStatus = () => run("--command", `
    SELECT CASE
      WHEN to_regclass('public.rate_limit_windows') IS NULL THEN 'needed'
      WHEN (SELECT count(*) FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'rate_limit_windows'
          AND is_nullable = 'NO'
          AND (column_name, data_type) IN (('key', 'text'), ('count', 'integer'), ('expiresAt', 'timestamp without time zone'))
      ) = 3 THEN 'ready'
      ELSE 'unexpected-table'
    END
  `);
  const adminSecurityStatus = () => run("--command", `
    SELECT CASE
      WHEN to_regclass('public.two_factors') IS NULL OR to_regclass('public.rate_limit_logs') IS NULL THEN 'missing-table'
      WHEN EXISTS (
        SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
          AND (table_name, column_name) IN (('two_factors', 'lastUsedStep'), ('rate_limit_logs', 'requestCount'))
          AND (data_type <> 'integer' OR is_nullable <> 'NO')
      ) THEN 'unexpected-column'
      WHEN (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
          AND (table_name, column_name) IN (('two_factors', 'lastUsedStep'), ('rate_limit_logs', 'requestCount'))) = 2 THEN 'ready'
      ELSE 'needed'
    END
  `);

  function requireRestrictedRuntime() {
    const restricted = run("--command", `
      SELECT NOT (
        EXISTS (
          SELECT 1 FROM pg_roles
          WHERE pg_has_role(current_user, oid, 'MEMBER')
            AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
        )
        OR has_schema_privilege(current_user, 'public', 'CREATE')
        OR EXISTS (
          SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
            AND pg_has_role(current_user, c.relowner, 'MEMBER')
        )
      )
    `);
    if (restricted !== "t") throw new Error("Azure DATABASE_URL must use a restricted application role, separate from the migration role.");
    console.log("Restricted runtime database role verified.");
  }

  function hasSupabaseApiAccess() {
    const exposed = run("--command", `
      WITH api_roles AS (
        SELECT oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
      )
      SELECT EXISTS (
        SELECT 1 FROM api_roles r
        CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND CASE
          WHEN c.relkind = 'S' THEN has_sequence_privilege(r.oid, c.oid, 'SELECT, USAGE, UPDATE')
          WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f')
            THEN has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
          ELSE false END
        UNION ALL
        SELECT 1 FROM api_roles r
        CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
      )
    `);
    return exposed !== "f";
  }

  const before = status();
  if (before !== "ready" && before !== "needed") throw new Error(`Unexpected database schema: ${before}.`);
  const rateBefore = rateStatus();
  if (rateBefore !== "ready" && rateBefore !== "needed") throw new Error(`Unexpected rate limit schema: ${rateBefore}.`);
  const securityBefore = adminSecurityStatus();
  if (securityBefore !== "ready" && securityBefore !== "needed") throw new Error(`Unexpected admin security schema: ${securityBefore}.`);
  const needed = before === "needed" || rateBefore === "needed" || securityBefore === "needed" || hasSupabaseApiAccess();
  if (process.argv.includes("--check-runtime")) {
    requireRestrictedRuntime();
    if (needed || run("--command", `
      SELECT bool_and(has_table_privilege(current_user, 'public.rate_limit_windows', privilege))
        AND NOT has_table_privilege(current_user, 'public.rate_limit_windows', 'TRUNCATE')
      FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS grant_needed(privilege)
    `) !== "t") {
      throw new Error("Release schema or runtime table grants are incomplete.");
    }
  } else if (process.argv.includes("--apply")) {
    const runtimeRole = process.env.RELEASE_RUNTIME_ROLE;
    if (runtimeRole && !/^[A-Za-z0-9_.$@-]{1,63}$/.test(runtimeRole)) throw new Error("Invalid runtime role name.");
    const grant = runtimeRole
      ? ["--command", `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.rate_limit_windows TO "${runtimeRole}"`]
      : [];
    if (needed) {
      run("--single-transaction", "--command", "SET LOCAL lock_timeout = '5s'; SET LOCAL search_path = public;",
        ...(before === "needed" ? ["--file", "prisma/migrations/20261129100000_order_item_cost_snapshot/migration.sql"] : []),
        ...(rateBefore === "needed" ? ["--file", "prisma/migrations/20261129110000_shared_rate_limits/migration.sql"] : []),
        ...(securityBefore === "needed" ? ["--file", "prisma/migrations/20261129120000_admin_totp_replay_protection/migration.sql"] : []),
        "--file", "scripts/restrict-supabase-data-api.sql",
        ...grant);
    }
    if (status() !== "ready" || rateStatus() !== "ready" || adminSecurityStatus() !== "ready" || hasSupabaseApiAccess()) {
      throw new Error("Release schema or application permissions could not be verified.");
    }
    console.log("Release schema and database permissions verified.");
  } else if (process.argv.includes("--check-role")) {
    requireRestrictedRuntime();
    if (process.env.GITHUB_ENV) {
      const role = run("--command", "SELECT current_user");
      if (!/^[A-Za-z0-9_.$@-]{1,63}$/.test(role)) throw new Error("Unsupported runtime role name.");
      appendFileSync(process.env.GITHUB_ENV, `RELEASE_RUNTIME_ROLE=${role}\n`);
    }
  } else if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `needed=${needed}\n`);
  } else {
    console.log(needed ? "needed" : "ready");
  }
} finally {
  db.cleanup();
}
