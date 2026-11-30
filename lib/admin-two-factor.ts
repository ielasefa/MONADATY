import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { Secret, TOTP } from "otpauth";
import type { Prisma, TwoFactor } from "@/generated/prisma/client";
import { getSessionSecret } from "@/lib/env-validator";

const PERIOD_SECONDS = 30;

function encryptionKey() {
  const configured = process.env.ADMIN_TOTP_KEY?.trim();
  if (configured && /^[a-f0-9]{64}$/i.test(configured)) return Buffer.from(configured, "hex");
  if (process.env.NODE_ENV === "production") return null;
  return createHash("sha256").update("monadaty-dev-totp:").update(getSessionSecret()).digest();
}

export function isAuthenticatorConfigured() {
  return Boolean(encryptionKey());
}

export function lockAdmin(tx: Prisma.TransactionClient, adminId: string) {
  return tx.$queryRaw`SELECT id FROM admins WHERE id = ${adminId} FOR UPDATE`;
}

function authenticator(secret: Secret, label = "Administrator") {
  return new TOTP({ issuer: "MONADATY", label, secret, algorithm: "SHA1", digits: 6, period: PERIOD_SECONDS });
}

export function createAuthenticator(admin: { id: string; email: string }) {
  const key = encryptionKey();
  if (!key) throw new Error("Administrator authenticator key is unavailable.");

  const secret = new Secret({ size: 20 });
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(admin.id));
  const encrypted = Buffer.concat([cipher.update(secret.base32, "utf8"), cipher.final()]);
  return {
    setupKey: secret.base32,
    uri: authenticator(secret, admin.email).toString(),
    encryptedSecret: [iv, cipher.getAuthTag(), encrypted].map(value => value.toString("base64url")).join("."),
  };
}

export function getAuthenticatorStep(factor: Pick<TwoFactor, "adminId" | "secret" | "lastUsedStep">, code: string) {
  if (!/^\d{6}$/.test(code)) return null;
  const key = encryptionKey();
  const parts = factor.secret.split(".");
  if (!key || parts.length !== 3) return null;
  const [iv, tag, encrypted] = parts.map(part => Buffer.from(part, "base64url"));
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(factor.adminId));
    decipher.setAuthTag(tag);
    const secret = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
    const otp = authenticator(Secret.fromBase32(secret));
    const timestamp = Date.now();
    const delta = otp.validate({ token: code, timestamp, window: 1, afterCounter: factor.lastUsedStep });
    return delta === null ? null : otp.counter({ timestamp }) + delta;
  } catch {
    return null;
  }
}

function hashRecoveryCode(code: string) {
  return createHash("sha256").update(code.replace(/[\s-]/g, "").toLowerCase()).digest("hex");
}

export async function createRecoveryCodes(tx: Prisma.TransactionClient, adminId: string) {
  const codes = Array.from({ length: 8 }, () => {
    const value = randomBytes(16).toString("hex");
    return value.match(/.{8}/g)!.join("-");
  });
  await tx.recoveryCode.deleteMany({ where: { adminId } });
  await tx.recoveryCode.createMany({ data: codes.map(code => ({ adminId, code: hashRecoveryCode(code) })) });
  return codes;
}

export async function consumeAuthenticator(tx: Prisma.TransactionClient, factor: TwoFactor, code: string) {
  if (/^[a-f0-9]{32}$/i.test(code.replace(/[\s-]/g, ""))) {
    const used = await tx.recoveryCode.updateMany({
      where: { adminId: factor.adminId, code: hashRecoveryCode(code), used: false },
      data: { used: true, usedAt: new Date() },
    });
    return used.count === 1;
  }

  const step = getAuthenticatorStep(factor, code);
  if (step === null) return false;
  await tx.twoFactor.update({ where: { id: factor.id }, data: { lastUsedStep: step } });
  return true;
}
