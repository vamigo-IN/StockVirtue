import { createGuardrails, generateSync } from 'otplib';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Base32 → bytes, read the way otplib 12 read Angel One's secret: case,
 * spaces and '=' padding ignored, leftover bits at the end dropped. otplib
 * 13's own decoder rejects a secret whose leftover bits aren't zero, which a
 * 26-character key can have.
 */
export function base32Bytes(secret: string): Uint8Array {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of secret.replace(/[\s=]+/g, '').toUpperCase()) {
    const v = BASE32.indexOf(ch);
    if (v < 0) throw new Error('The TOTP secret is not base32');
    value = ((value << 5) | v) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

/**
 * otplib 13 refuses secrets under 16 bytes. The secret is Angel One's, not
 * ours to choose; otplib 12 gave standard codes from 10 bytes up.
 */
const GUARDRAILS = createGuardrails({ MIN_SECRET_BYTES: 10 });

/** The current 6-digit TOTP (RFC 6238: SHA-1, 30-second steps). */
export function totp(secret: string, epochSeconds?: number): string {
  return generateSync({
    secret: base32Bytes(secret),
    guardrails: GUARDRAILS,
    ...(epochSeconds === undefined ? {} : { epoch: epochSeconds }),
  });
}
