const DEFAULT_TOKEN_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

function getWebCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new Error('CSPRNG (Web Crypto API) indisponível neste ambiente.');
  }
  return c;
}

/**
 * Gera um inteiro aleatório criptograficamente seguro e sem viés de módulo no intervalo `[minInclusive, maxExclusive)`.
 */
export function cryptoRandomInt(minInclusive: number, maxExclusive: number): number {
  const min = Math.trunc(minInclusive);
  const max = Math.trunc(maxExclusive);
  const span = max - min;
  if (!Number.isSafeInteger(span) || span <= 0 || span > 0x1_0000_0000) {
    throw new RangeError('Intervalo inválido para cryptoRandomInt.');
  }
  if (span === 1) return min;

  const webCrypto = getWebCrypto();
  const limit = 0x1_0000_0000 - (0x1_0000_0000 % span);
  const buf = new Uint32Array(1);
  let sample = 0;
  do {
    webCrypto.getRandomValues(buf);
    sample = buf[0];
  } while (sample >= limit);

  return min + (sample % span);
}

/**
 * Gera um sufixo/identificador curto criptograficamente seguro sem viés de módulo.
 */
export function cryptoRandomToken(length = 6, alphabet = DEFAULT_TOKEN_ALPHABET): string {
  if (length <= 0 || !alphabet.length) return '';
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += alphabet[cryptoRandomInt(0, alphabet.length)];
  }
  return out;
}
