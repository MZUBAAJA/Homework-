import crypto from "node:crypto";

/**
 * Versioned AES-256-GCM credential vault with per-record random 16-byte salt
 * and scrypt key derivation. Paired with TLS/HTTPS in transit.
 */
export class CredentialVault {
  private readonly masterSecret: string;

  constructor(secret: string) {
    if (!secret || secret.length < 16) {
      throw new Error("CREDENTIAL_ENCRYPTION_KEY must be at least 16 characters.");
    }
    this.masterSecret = secret;
  }

  private deriveKey(salt: Buffer): Buffer {
    return crypto.scryptSync(this.masterSecret, salt, 32, { N: 16384, r: 8, p: 1 });
  }

  encrypt(plaintext: string): string {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = this.deriveKey(salt);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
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

  decrypt(payload: string): string {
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
    decipher.setAuthTag(Buffer.from(tagB64!, "base64url"));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(dataB64!, "base64url")),
      decipher.final()
    ]);
    return dec.toString("utf8");
  }
}
