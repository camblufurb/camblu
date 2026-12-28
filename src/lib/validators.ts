export function digitsOnly(value: string): string {
  return value.replace(/\D+/g, '');
}

export function isValidCpf(rawCpf: string): boolean {
  const cpf = digitsOnly(rawCpf);
  if (cpf.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(cpf)) return false;

  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(cpf[i]) * (10 - i);
  }
  let remainder = (sum * 10) % 11;
  if (remainder === 10) remainder = 0;
  if (remainder !== Number(cpf[9])) return false;

  sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += Number(cpf[i]) * (11 - i);
  }
  remainder = (sum * 10) % 11;
  if (remainder === 10) remainder = 0;
  return remainder === Number(cpf[10]);
}

export function formatCpf(rawCpf: string): string {
  const d = digitsOnly(rawCpf).slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

/**
 * Mascara os dígitos do CPF (`***.456.789-**`) para exibições públicas de validação.
 */
export function maskCpf(rawCpf: string): string {
  const d = digitsOnly(rawCpf);
  if (d.length < 11) return '***.***.***-**';
  return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
}

/**
 * Valida URLs externas antes de renderizar atributos `href`, bloqueando esquemas `javascript:`, `data:` ou caracteres de controle.
 */
export function safeExternalUrl(url: string | null | undefined, fallback = '#'): string {
  if (typeof url !== 'string') return fallback;
  const trimmed = url.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return fallback;
  if (trimmed.startsWith('#')) {
    return /^#[a-zA-Z0-9._:-]*$/.test(trimmed) ? trimmed : fallback;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
    return trimmed;
  }
  if (!/^(https?:|mailto:|tel:)/i.test(trimmed)) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return fallback;
    if (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'mailto:' ||
      parsed.protocol === 'tel:'
    ) {
      return trimmed;
    }
  } catch {
    return fallback;
  }
  return fallback;
}

/**
 * Reconstrói uma URL oficial do Google Sheets (`https://docs.google.com/spreadsheets/d/<id>`)
 * a partir do identificador validado, quebrando qualquer fluxo direto de texto DOM para `href`.
 */
export function safeGoogleSpreadsheetUrl(url: string | null | undefined): string | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 1500) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'docs.google.com') return null;
    if (parsed.username || parsed.password || parsed.port) return null;
    const match = parsed.pathname.match(/^\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,120})(?:\/|$)/);
    if (!match) return null;
    return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(match[1])}`;
  } catch {
    return null;
  }
}

const ALLOWED_INSTAGRAM_HOSTS = new Set(['instagram.com', 'www.instagram.com', 'instagr.am', 'www.instagr.am']);

/**
 * Normaliza com segurança um arroba ou URL de perfil do Instagram, bloqueando hosts de terceiros e esquemas inseguros.
 */
export function buildSafeInstagramUrl(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '#';
  const trimmed = raw.trim();
  if (!trimmed) return '#';
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) return '#';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && ALLOWED_INSTAGRAM_HOSTS.has(parsed.hostname.toLowerCase())) {
        return trimmed;
      }
      return '#';
    } catch {
      return '#';
    }
  }
  const cleanHandle = trimmed
    .replace(/^@+/, '')
    .replace(/[^a-zA-Z0-9._]/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 60);
  return cleanHandle ? `https://www.instagram.com/${cleanHandle}/` : '#';
}

export const CANONICAL_SITE_ORIGIN = 'https://camblu.org';

const PRODUCTION_ALIAS_HOSTS = new Set([
  'camblu.org',
  'www.camblu.org',
  'camblu.web.app',
  'camblu.firebaseapp.com',
]);

/**
 * Retorna o domínio canônico centralizado (`https://camblu.org`) em qualquer host oficial de produção,
 * preservando a origem local durante desenvolvimento (`localhost` / `127.0.0.1`) ou canais de prévia.
 */
export function getCanonicalSiteOrigin(): string {
  if (typeof window === 'undefined') return CANONICAL_SITE_ORIGIN;
  const host = window.location.hostname.toLowerCase();
  if (PRODUCTION_ALIAS_HOSTS.has(host)) {
    return CANONICAL_SITE_ORIGIN;
  }
  return window.location.origin || CANONICAL_SITE_ORIGIN;
}

/**
 * Verifica se uma URL de redirecionamento do Stripe Checkout usa `https:` em uma origem oficial do Stripe ou do portal.
 */
export function isSafeCheckoutRedirectUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'checkout.stripe.com' || host.endsWith('.stripe.com');
  } catch {
    return false;
  }
}

/**
 * Soma meses sem estourar o dia do mês (ex.: 31 de jan + 1 mês -> 28/29 de fev).
 */
export function addMonthsClamped(baseDate: Date, months: number): Date {
  const year = baseDate.getUTCFullYear();
  const month = baseDate.getUTCMonth();
  const day = baseDate.getUTCDate();
  const next = new Date(
    Date.UTC(year, month + months, 1, baseDate.getUTCHours(), baseDate.getUTCMinutes(), baseDate.getUTCSeconds(), baseDate.getUTCMilliseconds()),
  );
  const maxDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(day, maxDay));
  return next;
}

export function formatPhoneBr(rawPhone: string): string {
  const d = digitsOnly(rawPhone).slice(0, 11);
  if (d.length <= 2) return d;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

/**
 * Valida se um e-mail seguro para cabeçalhos segue a sintaxe padrão de endereço único.
 */
export function isValidEmailStrict(email: string): boolean {
  const trimmed = String(email || '').trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 160 &&
    /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(trimmed)
  );
}

export function buildWhatsappUrl(rawPhone: string, message?: string): string {
  const d = digitsOnly(rawPhone);
  const withCountry = d.startsWith('55') && d.length >= 12 ? d : `55${d}`;
  const base = `https://wa.me/${withCountry}`;
  return message ? `${base}?text=${encodeURIComponent(message)}` : base;
}

export function formatBrlFromCents(cents: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(cents / 100);
}

export function isDigitsOnlyString(value: string): boolean {
  return /^\d+$/.test(value.trim());
}

export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
