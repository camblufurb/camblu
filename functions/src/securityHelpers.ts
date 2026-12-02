import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const CPF_REGEX = /^\d{11}$/;
const STRICT_EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const FIREBASE_PREVIEW_ORIGIN_REGEX = /^https:\/\/camblu--[a-z0-9-]+\.web\.app$/;
const LOCAL_DEV_ORIGIN_REGEX = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function digitsOnlyServer(value: unknown): string {
  return String(value ?? '').replace(/\D+/g, '');
}

/**
 * Validates a Brazilian CPF using the official mod-11 check digits.
 */
export function isValidCpfServer(rawCpf: unknown): boolean {
  const cpf = digitsOnlyServer(rawCpf);
  if (!CPF_REGEX.test(cpf)) return false;
  if (/^(\d)\1{10}$/.test(cpf)) return false;

  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    sum += Number(cpf[i]) * (10 - i);
  }
  let remainder = (sum * 10) % 11;
  if (remainder === 10) remainder = 0;
  if (remainder !== Number(cpf[9])) return false;

  sum = 0;
  for (let i = 0; i < 10; i += 1) {
    sum += Number(cpf[i]) * (11 - i);
  }
  remainder = (sum * 10) % 11;
  if (remainder === 10) remainder = 0;
  return remainder === Number(cpf[10]);
}

/**
 * Validates that a header-safe email strictly matches RFC-safe single-address syntax.
 */
export function isValidEmailStrict(email: unknown): email is string {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  return trimmed.length > 0 && trimmed.length <= 160 && STRICT_EMAIL_REGEX.test(trimmed);
}

/**
 * Advances a date by `months` without day-of-month rollover overflow (e.g. Jan 31 + 1m -> Feb 28/29).
 */
export function addMonthsClamped(baseDate: Date, months: number): Date {
  const year = baseDate.getUTCFullYear();
  const month = baseDate.getUTCMonth();
  const day = baseDate.getUTCDate();
  const targetFirst = new Date(Date.UTC(year, month + months, 1, baseDate.getUTCHours(), baseDate.getUTCMinutes(), baseDate.getUTCSeconds(), baseDate.getUTCMilliseconds()));
  const lastDayOfTargetMonth = new Date(Date.UTC(targetFirst.getUTCFullYear(), targetFirst.getUTCMonth() + 1, 0)).getUTCDate();
  targetFirst.setUTCDate(Math.min(day, lastDayOfTargetMonth));
  return targetFirst;
}

/**
 * Builds a high-entropy ticket QR code string safe from UID-prefix collisions or prediction.
 */
export function generateHighEntropyTicketQrCode(eventSlug: unknown, index: number): string {
  const safeSlug = String(eventSlug || 'CAMBLU')
    .replace(/[^a-zA-Z0-9-]/g, '')
    .slice(0, 8)
    .toUpperCase() || 'CAMBLU';
  const token = randomBytes(6).toString('hex').toUpperCase();
  return `CAMBLU-${safeSlug}-${index + 1}-${token}`;
}

/**
 * Evaluates whether a request `Origin` header is allowed by CAMBLU CORS policy.
 */
export function isAllowedCorsOrigin(origin: string | undefined, allowedOrigins: Set<string>): boolean {
  if (!origin) return true;
  if (allowedOrigins.has(origin)) return true;
  if (FIREBASE_PREVIEW_ORIGIN_REGEX.test(origin)) return true;
  if (LOCAL_DEV_ORIGIN_REGEX.test(origin)) return true;
  return false;
}

/**
 * Hashes a 6-digit PIN or recovery code with per-value random salt and scrypt.
 */
export function hashPinScryptServer(pin: string): string {
  const saltHex = randomBytes(16).toString('hex');
  const derivedHex = scryptSync(`camblu-mulher:v2:${pin}`, saltHex, 32).toString('hex');
  return `scrypt:v1:${saltHex}:${derivedHex}`;
}

/**
 * Verifies a stored PIN hash (`scrypt:v1:...` or legacy SHA-256 hex) using constant-time comparison.
 */
export function verifyPinHashServer(
  pin: string,
  storedHash: unknown,
  legacySha256Hex?: (input: string) => string,
): { valid: boolean; needsUpgrade: boolean } {
  if (typeof storedHash !== 'string') return { valid: false, needsUpgrade: false };

  if (storedHash.startsWith('scrypt:v1:')) {
    const parts = storedHash.split(':');
    if (parts.length !== 4 || !/^[0-9a-f]+$/i.test(parts[2] || '') || !/^[0-9a-f]{64}$/i.test(parts[3] || '')) {
      return { valid: false, needsUpgrade: false };
    }
    try {
      const actual = scryptSync(`camblu-mulher:v2:${pin}`, parts[2], 32);
      const expected = Buffer.from(parts[3], 'hex');
      const valid = actual.length === expected.length && timingSafeEqual(actual, expected);
      return { valid, needsUpgrade: false };
    } catch {
      return { valid: false, needsUpgrade: false };
    }
  }

  if (/^[0-9a-f]{64}$/i.test(storedHash) && legacySha256Hex) {
    try {
      const a = Buffer.from(legacySha256Hex(pin), 'hex');
      const b = Buffer.from(storedHash, 'hex');
      const valid = a.length === b.length && timingSafeEqual(a, b);
      return { valid, needsUpgrade: valid };
    } catch {
      return { valid: false, needsUpgrade: false };
    }
  }

  return { valid: false, needsUpgrade: false };
}

/**
 * Signs a short-lived HMAC unlock token proving server-side PIN verification for CAMBLU Mulher.
 */
export function createMulherUnlockToken(
  uid: string,
  secretHex: string,
  nowMs = Date.now(),
  ttlMs = 4 * 60 * 60 * 1000,
): string {
  const expMs = nowMs + ttlMs;
  const payload = `${uid}.${expMs}`;
  const sig = createHmac('sha256', secretHex).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

/**
 * Validates an HMAC unlock token against the authenticated caller UID and current time.
 */
export function verifyMulherUnlockToken(
  token: unknown,
  uid: string,
  secretHex: string,
  nowMs = Date.now(),
): boolean {
  if (typeof token !== 'string' || !uid || !secretHex) return false;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return false;
  const [tokenUid, expRaw, sigHex] = parts;
  if (tokenUid !== uid || !/^[0-9a-f]{64}$/i.test(sigHex)) return false;
  const expMs = Number(expRaw);
  if (!Number.isFinite(expMs) || expMs <= nowMs) return false;

  try {
    const expectedHex = createHmac('sha256', secretHex).update(`${tokenUid}.${expRaw}`).digest('hex');
    const actual = Buffer.from(sigHex, 'hex');
    const expected = Buffer.from(expectedHex, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
