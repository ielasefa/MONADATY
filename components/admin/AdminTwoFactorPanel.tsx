"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { useTranslation } from "@/hooks/useTranslation";

const copy = {
  ar: {
    enabled: "التحقق الثنائي مفعّل", disabled: "التحقق الثنائي غير مفعّل",
    password: "كلمة المرور الحالية", code: "رمز تطبيق المصادقة", recoveryCode: "رمز المصادقة أو رمز الاسترداد",
    start: "إعداد التحقق الثنائي", confirm: "تفعيل التحقق الثنائي", disable: "إيقاف التحقق الثنائي",
    setup: "امسح رمز QR بتطبيق المصادقة، أو أدخل هذا المفتاح يدوياً.",
    qr: "رمز إعداد تطبيق المصادقة", recovery: "احتفظ برموز الاسترداد في مكان آمن. كل رمز يُستعمل مرة واحدة.",
    cancel: "إلغاء الإعداد", error: "تعذّر تحديث الإعداد. تحقّق من كلمة المرور والرمز وحاول مجدداً.",
    unavailable: "إعداد تطبيق المصادقة غير متاح حالياً.", expired: "انتهت مهلة الإعداد. ابدأ من جديد.",
  },
  fr: {
    enabled: "Authentification à deux facteurs active", disabled: "Authentification à deux facteurs inactive",
    password: "Mot de passe actuel", code: "Code de l’application", recoveryCode: "Code de l’application ou code de secours",
    start: "Configurer la double authentification", confirm: "Activer la double authentification", disable: "Désactiver la double authentification",
    setup: "Scannez le QR code avec votre application d’authentification ou saisissez cette clé.",
    qr: "QR code de configuration", recovery: "Conservez ces codes de secours en lieu sûr. Chaque code est utilisable une seule fois.",
    cancel: "Annuler la configuration", error: "Vérifiez votre mot de passe et votre code, puis réessayez.",
    unavailable: "La configuration de la double authentification est indisponible.", expired: "La configuration a expiré. Recommencez.",
  },
  en: {
    enabled: "Two-factor authentication is enabled", disabled: "Two-factor authentication is disabled",
    password: "Current password", code: "Authenticator code", recoveryCode: "Authenticator code or recovery code",
    start: "Set up two-factor authentication", confirm: "Enable two-factor authentication", disable: "Disable two-factor authentication",
    setup: "Scan the QR code with your authenticator app or enter this setup key.",
    qr: "Authenticator setup QR code", recovery: "Save these recovery codes somewhere safe. Each code can be used once.",
    cancel: "Cancel setup", error: "Check your password and code, then try again.",
    unavailable: "Authenticator setup is currently unavailable.", expired: "Setup expired. Start again.",
  },
};

export function AdminTwoFactorPanel() {
  const { lang } = useTranslation("admin");
  const labels = copy[lang];
  const [configuration, setConfiguration] = useState<{ enabled: boolean; configured: boolean } | null>(null);
  const [setup, setSetup] = useState<{ setupKey: string; qrCode: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/admin/two-factor", { cache: "no-store", signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error();
        return response.json();
      })
      .then(setConfiguration)
      .catch(() => {
        if (!controller.signal.aborted) setError(labels.unavailable);
      });
    return () => controller.abort();
  }, [labels.unavailable]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!configuration || pending) return;
    const action = configuration.enabled ? "disable" : setup ? "confirm" : "setup";
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/admin/two-factor", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, password, code }),
      });
      const result = await response.json();
      if (!response.ok) {
        if (result.code === "SETUP_EXPIRED") {
          setSetup(null);
          setCode("");
          setPassword("");
          setError(labels.expired);
          return;
        }
        throw new Error();
      }
      if (action === "setup") {
        setSetup(result);
        return;
      }
      setConfiguration({ ...configuration, enabled: result.enabled });
      setRecoveryCodes(result.recoveryCodes ?? []);
      setSetup(null);
      setCode("");
      setPassword("");
    } catch {
      setError(labels.error);
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="rounded-card border border-line bg-card p-6" aria-busy={pending || (!configuration && !error)}>
      {configuration && <h3 className="font-semibold">{configuration.enabled ? labels.enabled : labels.disabled}</h3>}
      {error && <p role="alert" className="mt-3 text-sm text-burgundy">{error}</p>}
      {configuration && !configuration.configured && !configuration.enabled && <p className="mt-3 text-sm text-muted">{labels.unavailable}</p>}
      {setup && (
        <div className="mt-5 space-y-3">
          <p className="text-sm text-secondary">{labels.setup}</p>
          <Image src={setup.qrCode} width={192} height={192} alt={labels.qr} unoptimized />
          <code dir="ltr" className="block break-all text-sm">{setup.setupKey}</code>
        </div>
      )}
      {configuration && (configuration.configured || configuration.enabled) && (
        <form onSubmit={submit} className="mt-5 max-w-md space-y-4">
          <label className="block text-sm">
            {labels.password}
            <input type="password" autoComplete="current-password" className="input-premium mt-1 w-full" value={password}
              onChange={event => setPassword(event.target.value)} required disabled={pending} />
          </label>
          {(setup || configuration.enabled) && (
            <label className="block text-sm">
              {configuration.enabled ? labels.recoveryCode : labels.code}
              <input type="text" dir="ltr" autoComplete="one-time-code" inputMode={setup ? "numeric" : "text"}
                className="input-premium mt-1 w-full" value={code} onChange={event => setCode(event.target.value)}
                maxLength={64} required disabled={pending} />
            </label>
          )}
          <div className="flex flex-wrap gap-3">
            <button type="submit" className="btn-primary px-4 py-2 text-sm" disabled={pending}>
              {configuration.enabled ? labels.disable : setup ? labels.confirm : labels.start}
            </button>
            {setup && <button type="button" className="btn-outline px-4 py-2 text-sm" disabled={pending}
              onClick={() => { setSetup(null); setPassword(""); setCode(""); setError(""); }}>{labels.cancel}</button>}
          </div>
        </form>
      )}
      {recoveryCodes.length > 0 && (
        <div className="mt-6 rounded-lg border border-line bg-surface p-4" aria-live="polite">
          <p className="text-sm font-semibold">{labels.recovery}</p>
          <ul dir="ltr" className="mt-3 space-y-1 break-all font-mono text-sm">
            {recoveryCodes.map(value => <li key={value}>{value}</li>)}
          </ul>
        </div>
      )}
    </section>
  );
}
