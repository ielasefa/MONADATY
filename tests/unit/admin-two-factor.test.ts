import { afterEach, describe, expect, it, vi } from "vitest";
import { Secret, TOTP } from "otpauth";
import { createAuthenticator, getAuthenticatorStep } from "@/lib/admin-two-factor";

describe("administrator authenticator", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("binds the encrypted key to the administrator and rejects a previously used time step", () => {
    vi.stubEnv("ADMIN_TOTP_KEY", "aa".repeat(32));
    const admin = { id: "fixture-admin", email: "admin@example.test" };
    const configured = createAuthenticator(admin);
    const issuer = new TOTP({ secret: Secret.fromBase32(configured.setupKey) });
    const code = issuer.generate();
    const record = { adminId: admin.id, secret: configured.encryptedSecret, lastUsedStep: -1 };
    const step = getAuthenticatorStep(record, code);
    expect(step).not.toBeNull();
    expect(configured.encryptedSecret).not.toContain(configured.setupKey);
    expect(getAuthenticatorStep({ ...record, lastUsedStep: step! }, code)).toBeNull();
    expect(getAuthenticatorStep({ ...record, adminId: "another-admin" }, code)).toBeNull();
  });
});
