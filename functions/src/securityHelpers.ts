import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

const CPF_REGEX = /^\d{11}$/;
const STRICT_EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const FIREBASE_PREVIEW_ORIGIN_REGEX = /^https:\/\/camblu--[a-z0-9-]+\.web\.app$/;
const LOCAL_DEV_ORIGIN_REGEX = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function digitsOnlyServer(value: unknown): string {
  return String(value ?? '').replace(/\D+/g, '');
}

/**
 * Valida um CPF brasileiro aplicando o algoritmo oficial dos dígitos verificadores (módulo 11).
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
 * Verifica se o endereço de e-mail segue sintaxe estrita e segura para cabeçalhos SMTP.
 */
export function isValidEmailStrict(email: unknown): email is string {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  return trimmed.length > 0 && trimmed.length <= 160 && STRICT_EMAIL_REGEX.test(trimmed);
}

/**
 * Avança uma data em `months` meses sem estouro de fim de mês (ex.: 31/jan + 1 mês -> 28/29 fev).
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
 * Gera um código de QR de ingresso de alta entropia, imune a previsibilidade ou colisões por prefixo de UID.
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
 * Avalia se o cabeçalho `Origin` da requisição é autorizado pela política CORS do CAMBLU.
 */
export function isAllowedCorsOrigin(origin: string | undefined, allowedOrigins: Set<string>): boolean {
  if (!origin) return true;
  if (allowedOrigins.has(origin)) return true;
  if (FIREBASE_PREVIEW_ORIGIN_REGEX.test(origin)) return true;
  if (LOCAL_DEV_ORIGIN_REGEX.test(origin)) return true;
  return false;
}

/**
 * Gera hash seguro de um PIN de 6 dígitos ou código de recuperação usando scrypt com salt aleatório por valor.
 */
export function hashPinScryptServer(pin: string): string {
  const saltHex = randomBytes(16).toString('hex');
  const derivedHex = scryptSync(`camblu-mulher:v2:${pin}`, saltHex, 32).toString('hex');
  return `scrypt:v1:${saltHex}:${derivedHex}`;
}

/**
 * Verifica um hash de PIN armazenado (`scrypt:v1:...` ou legado SHA-256) usando comparação em tempo constante.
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
 * Assina um token HMAC de curta duração comprovando o desbloqueio do PIN do CAMBLU Mulher no servidor.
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
 * Valida o token HMAC de desbloqueio contra o UID autenticado e o instante atual.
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

/**
 * Mascara um CPF para exibição pública (`***.123.456-**`), ocultando os dígitos identificadores extremos.
 */
export function maskCpfServer(rawCpf: unknown): string {
  const cpf = digitsOnlyServer(rawCpf);
  if (cpf.length !== 11) return '';
  return `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**`;
}

/**
 * Gera um código único de certificado com entropia adicional para evitar enumeração sequencial.
 */
export function generateEventCertificateCode(year = new Date().getFullYear()): string {
  const token = randomBytes(4).toString('hex').toUpperCase();
  return `CAMBLU-${year}-${token}`;
}

/**
 * Envolve um handler assíncrono do Express 4 para encaminhar rejeições ao middleware de erro via `next(err)`.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * Instrumenta métodos HTTP (`get`, `post`, `put`, `patch`, `delete`) de uma instância `app` ou `Router` do Express 4
 * para capturar automaticamente rejeições assíncronas em todos os handlers registrados.
 */
export function installAsyncErrorWrapper<T extends object>(target: T): T {
  const methods = ['get', 'post', 'put', 'patch', 'delete'] as const;
  const record = target as Record<string, (...args: unknown[]) => unknown>;
  for (const method of methods) {
    const original = record[method];
    if (typeof original !== 'function') continue;
    record[method] = function wrappedMethod(path: unknown, ...handlers: unknown[]) {
      // Preserva `app.get('setting')` de 1 argumento no Express
      if (method === 'get' && handlers.length === 0) {
        return original.call(this, path);
      }
      const wrappedHandlers = handlers.map((h) =>
        typeof h === 'function' ? asyncHandler(h as (req: Request, res: Response, next: NextFunction) => unknown) : h,
      );
      return original.call(this, path, ...wrappedHandlers);
    };
  }
  return target;
}

/**
 * Agrega quantidades por `(productId, size)` a partir de itens de pedido da Lojinha para leitura/baixa atômica.
 */
export function aggregateShopItemQuantities(
  items: Array<{ productId?: unknown; size?: unknown; quantity?: unknown }>,
): Array<{ productId: string; size: string; quantity: number }> {
  const aggregated = new Map<string, { productId: string; size: string; quantity: number }>();
  for (const item of items) {
    const productId = String(item?.productId || '').trim();
    const size = String(item?.size || '').trim();
    const qty = Number(item?.quantity || 0);
    if (!productId || !size || !Number.isFinite(qty) || qty <= 0) continue;
    const key = `${productId}::${size}`;
    const existing = aggregated.get(key);
    if (existing) {
      existing.quantity += qty;
    } else {
      aggregated.set(key, { productId, size, quantity: qty });
    }
  }
  return Array.from(aggregated.values());
}

/**
 * Remove quebras de linha e limita tamanho de strings usadas em cabeçalhos ou campos curtos.
 */
export function sanitizeHeaderString(v: unknown, maxLen = 140): string {
  return String(v || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Extrai e valida estritamente um identificador de planilha Google (`docs.google.com/spreadsheets/d/<id>`),
 * bloqueando hosts alternativos, credenciais em URL, redirecionamentos ou path traversal (prevenção de SSRF).
 */
export function extractSafeGoogleSpreadsheetId(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1500) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'docs.google.com') return null;
    if (parsed.username || parsed.password || parsed.port) return null;
    if (parsed.pathname.includes('..')) return null;
    const match = parsed.pathname.match(/^\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,120})(?:\/|$)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function hasUnsafeStoragePathSegments(decodedPath: string): boolean {
  if (!decodedPath || decodedPath.length > 500) return true;
  if (decodedPath.startsWith('/') || decodedPath.includes('\\') || decodedPath.includes('\0')) return true;
  const segments = decodedPath.split('/');
  return segments.some((seg) => !seg || seg === '.' || seg === '..');
}

/**
 * Extrai o caminho interno seguro (`public/...` ou `admin/...`) a partir de uma URL do bucket oficial
 * Firebase Storage do projeto, permitindo leitura direta via Admin SDK sem `fetch()` externo (elimina SSRF).
 */
export function extractSafeProductStoragePath(
  rawUrl: unknown,
  expectedBucket = 'camblu.firebasestorage.app',
): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1500) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.origin !== 'https://firebasestorage.googleapis.com') return null;
    if (parsed.username || parsed.password) return null;
    const match = parsed.pathname.match(/^\/v0\/b\/([^/]+)\/o\/([^?#]+)$/);
    if (!match || match[1] !== expectedBucket) return null;
    const decodedPath = decodeURIComponent(match[2]);
    if (hasUnsafeStoragePathSegments(decodedPath)) return null;
    if (!decodedPath.startsWith('public/') && !decodedPath.startsWith('admin/')) return null;
    return decodedPath;
  } catch {
    return null;
  }
}

/**
 * Valida uma URL de resumo de matrícula pertencente exclusivamente ao `uid` autenticado no bucket oficial
 * e devolve tanto a URL canônica quanto o `storagePath` seguro para leitura via Admin SDK.
 */
export function parseSafeEnrollmentPdfUrl(
  rawUrl: unknown,
  uid: string,
  expectedBucket = 'camblu.firebasestorage.app',
): { url: string; storagePath: string } | null {
  if (typeof rawUrl !== 'string' || !uid || hasUnsafeStoragePathSegments(uid)) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1500) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.origin !== 'https://firebasestorage.googleapis.com') return null;
    if (parsed.username || parsed.password) return null;
    const match = parsed.pathname.match(/^\/v0\/b\/([^/]+)\/o\/([^?#]+)$/);
    if (!match || match[1] !== expectedBucket) return null;
    const decodedPath = decodeURIComponent(match[2]);
    if (hasUnsafeStoragePathSegments(decodedPath)) return null;
    const segments = decodedPath.split('/');
    if (segments.length !== 3 || segments[0] !== 'enrollment-summaries' || segments[1] !== uid) {
      return null;
    }
    const fileName = segments[2];
    if (!/^[a-zA-Z0-9._-]{1,180}\.pdf$/i.test(fileName)) return null;
    return { url: parsed.toString(), storagePath: decodedPath };
  } catch {
    return null;
  }
}

/**
 * Valida se um parâmetro de rota corresponde a um ID seguro de documento Firestore
 * (sem barras, path traversal `.`/`..`, bytes nulos ou caracteres de controle).
 */
export function isValidFirestoreDocId(value: unknown, maxLen = 128): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return false;
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('/') || trimmed.includes('\\')) return false;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  if (/^__.*__$/.test(trimmed)) return false;
  return true;
}

/**
 * Remove cercas opcionais de bloco Markdown (```json ... ```) retornadas por modelos generativos
 * antes de executar `JSON.parse`.
 */
export function stripMarkdownCodeFence(raw: string): string {
  const trimmed = String(raw || '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * Erro HTTP controlado com mensagem segura para exibição ao cliente (4xx).
 */
export class AppHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'AppHttpError';
    this.status = status;
  }
}

/**
 * Extrai status e mensagem segura para respostas HTTP: erros `AppHttpError` (4xx) preservam
 * a mensagem de negócio; exceções internas inesperadas retornam `fallbackMessage` sem vazar detalhes internos.
 */
export function resolveSafeHttpError(
  err: unknown,
  fallbackMessage: string,
  defaultStatus = 500,
): { status: number; message: string } {
  if (err instanceof AppHttpError) {
    return { status: err.status, message: err.message };
  }
  return { status: defaultStatus, message: fallbackMessage };
}

/**
 * Middleware Express de cabeçalhos HTTP de segurança defensiva para todas as respostas da API.
 */
export const securityHeadersMiddleware: RequestHandler = (_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  next();
};
