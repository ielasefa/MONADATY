export function verifyProductionDbTarget(appUrl: string, maintenanceUrl: string, allowSameLogin = false) {
  const app = new URL(appUrl);
  const maintenance = new URL(maintenanceUrl);
  const appLogin = decodeURIComponent(app.username);
  const maintenanceLogin = decodeURIComponent(maintenance.username);
  const host = app.hostname.toLowerCase();
  const pooled = host.endsWith(".pooler.supabase.com");
  if (host !== maintenance.hostname.toLowerCase() ||
      (app.port || "5432") !== (maintenance.port || "5432") ||
      decodeURIComponent(app.pathname) !== decodeURIComponent(maintenance.pathname) ||
      (!allowSameLogin && appLogin === maintenanceLogin) ||
      (pooled && (!appLogin.includes(".") || !maintenanceLogin.includes(".") ||
        appLogin.split(".").at(-1) !== maintenanceLogin.split(".").at(-1)))) {
    throw new Error("The maintenance connection must target the same PostgreSQL database as the app.");
  }

  return { app, appLogin, pooled };
}
