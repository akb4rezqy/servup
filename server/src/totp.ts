import crypto from "node:crypto";

// RFC 6238 with the parameters every authenticator app supports: SHA-1,
// 6 digits, 30 second steps.
const STEP_SECONDS = 30;
const DIGITS = 6;
// Accept one step either side, for clock drift between phone and server.
const WINDOW = 1;
const RECOVERY_CODE_COUNT = 10;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(value >>> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text) {
    const index = BASE32.indexOf(char);
    if (index === -1) throw new Error("Two-factor secret is not valid base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 255);
    }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

export function newTotpSecret(): string {
  return base32(crypto.randomBytes(20));
}

export function totpUri(secret: string, account: string): string {
  const issuer = "Servup";
  return `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${issuer}`;
}

export function totpCode(secret: string, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac("sha1", base32Decode(secret)).update(message).digest();
  const offset = digest[digest.length - 1] & 15;
  const number = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(number % 10 ** DIGITS).padStart(DIGITS, "0");
}

// Returns the time step the code belongs to, or null. Steps at or before
// lastCounter are refused, so a code that was already used cannot be replayed.
export function verifyTotp(
  secret: string,
  code: string,
  lastCounter: number,
  now = Date.now(),
): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = Math.floor(now / 1000 / STEP_SECONDS);
  for (let counter = current - WINDOW; counter <= current + WINDOW; counter += 1) {
    if (counter <= lastCounter) continue;
    if (crypto.timingSafeEqual(Buffer.from(totpCode(secret, counter)), Buffer.from(code))) {
      return counter;
    }
  }
  return null;
}

// 50 random bits each, so a plain hash is enough to store them.
export function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const text = base32(crypto.randomBytes(10)).slice(0, 10);
    return `${text.slice(0, 5)}-${text.slice(5)}`;
  });
}

export function hashRecoveryCode(code: string): string {
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return crypto.createHash("sha256").update(normalized).digest("hex");
}
