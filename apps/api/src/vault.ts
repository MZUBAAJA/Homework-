import crypto from "node:crypto";

/**
 * Versioned AES-256-GCM credential vault with per-record random 16-byte salt,
 * scrypt key derivation, and optional AAD binding (e.g. "userId|platform").
 */
export class CredentialVault {
  private readonly masterSecret: string;

  constructor(secret: string) {
    if (!secret || secret.length < 32 || secret.includes("replace-with")) {
      throw new Error(
        "CREDENTIAL_ENCRYPTION_KEY must be at least 32 characters and not a placeholder."
      );
    }
    this.masterSecret = secret;
  }

  private deriveKey(salt: Buffer): Buffer {
    return crypto.scryptSync(this.masterSecret, salt, 32, { N: 16384, r: 8, p: 1 });
  }

  encrypt(plaintext: string, aad?: string): string {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = this.deriveKey(salt);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    if (aad) cipher.setAAD(Buffer.from(aad, "utf8"));
    const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      "v1",
      salt.toString("base64url"),
      iv.toString("base64url"),
      tag.toString("base64url"),
      enc.toString("base64url")
    ].join(".");
  }

  decrypt(payload: string, aad?: string): string {
    const parts = payload.split(".");
    if (parts.length !== 5 || parts[0] !== "v1") {
      throw new Error("Invalid encrypted credential payload.");
    }
    const [, saltB64, ivB64, tagB64, dataB64] = parts;
    const key = this.deriveKey(Buffer.from(saltB64!, "base64url"));
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(ivB64!, "base64url")
    );
    if (aad) decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(Buffer.from(tagB64!, "base64url"));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(dataB64!, "base64url")),
      decipher.final()
    ]);
    return dec.toString("utf8");
  }
}
