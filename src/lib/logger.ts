interface StructuredError {
  origin: string;
  name: string;
  code?: string;
  message: string;
  context?: Record<string, unknown>;
  stack?: string;
  raw: unknown;
}

let globalLoggingInstalled = false;

const SENSITIVE_LOG_KEYS = new Set(['email', 'cpf', 'accessKey', 'phone', 'ownerCpf', 'ownerEmail']);

function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (depth > 3 || value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogValue(item, depth + 1));
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    clean[k] = SENSITIVE_LOG_KEYS.has(k) ? '[REDACTED]' : sanitizeLogValue(v, depth + 1);
  }
  return clean;
}

export function extractErrorDetails(
  origin: string,
  err: unknown,
  context?: Record<string, unknown>,
): StructuredError {
  const safeContext = context ? (sanitizeLogValue(context) as Record<string, unknown>) : undefined;
  if (err && typeof err === 'object') {
    const e = err as { name?: unknown; code?: unknown; message?: unknown; stack?: unknown };
    return {
      origin,
      name: typeof e.name === 'string' ? e.name : 'Error',
      code: typeof e.code === 'string' || typeof e.code === 'number' ? String(e.code) : undefined,
      message: typeof e.message === 'string' ? e.message : String(err),
      context: safeContext,
      stack: typeof e.stack === 'string' ? e.stack : undefined,
      raw: err,
    };
  }
  return {
    origin,
    name: typeof err,
    message: String(err),
    context: safeContext,
    raw: err,
  };
}

export function logInfo(scope: string, message: string, details?: unknown): void {
  if (typeof import.meta !== 'undefined' && import.meta.env && !import.meta.env.DEV) {
    return;
  }
  if (details !== undefined) {
    console.info(`[CAMBLU:${scope}] ${message}`, sanitizeLogValue(details));
  } else {
    console.info(`[CAMBLU:${scope}] ${message}`);
  }
}

export function logWarn(scope: string, message: string, details?: unknown): void {
  if (details !== undefined) {
    console.warn(`[CAMBLU:${scope}] ${message}`, sanitizeLogValue(details));
  } else {
    console.warn(`[CAMBLU:${scope}] ${message}`);
  }
}

export function logError(
  scope: string,
  origin: string,
  err: unknown,
  context?: Record<string, unknown>,
): void {
  const info = extractErrorDetails(origin, err, context);
  console.error(`[CAMBLU:${scope}] Erro em "${origin}": ${info.message}`, info);
}

/**
 * Instala ouvintes em `window` uma única vez para que erros de execução não tratados e promessas
 * rejeitadas exponham arquivo, linha e pilha de origem no console de desenvolvimento.
 */
export function installGlobalErrorLogging(): void {
  if (typeof window === 'undefined' || globalLoggingInstalled) return;
  globalLoggingInstalled = true;

  window.addEventListener('error', (event) => {
    const source = event.filename
      ? `${event.filename}:${event.lineno}:${event.colno}`
      : 'window.onerror';
    logError('Global', source, event.error ?? event.message, {
      type: 'error',
      lineno: event.lineno,
      colno: event.colno,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    logError('Global', 'window.unhandledrejection', event.reason, {
      type: 'unhandledrejection',
    });
  });
}
