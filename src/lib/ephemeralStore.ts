/**
 * Cofre efêmero em memória (heap JS) para estado sensível de demonstração/fallback local.
 *
 * Evita gravar dados pessoais (CPF, e-mails), certificados ou relatos sigilosos (CAMBLU Mulher)
 * em texto claro no `localStorage`/`sessionStorage` em computadores compartilhados.
 * Quando `globalThis.localStorage` existe (navegador ou mocks isolados de testes), escopa o mapa
 * por referência via `WeakMap` para garantir isolamento automático entre suítes de teste.
 */
const scopedStores = new WeakMap<object, Map<string, unknown>>();
const fallbackStore = new Map<string, unknown>();

function resolveActiveMap(): Map<string, unknown> {
  try {
    const scopeToken =
      typeof globalThis !== 'undefined' &&
      globalThis.localStorage &&
      typeof globalThis.localStorage === 'object'
        ? (globalThis.localStorage as object)
        : null;
    if (!scopeToken) return fallbackStore;
    let map = scopedStores.get(scopeToken);
    if (!map) {
      map = new Map<string, unknown>();
      scopedStores.set(scopeToken, map);
    }
    return map;
  } catch {
    return fallbackStore;
  }
}

export function readEphemeralValue<T>(key: string): T | undefined {
  const val = resolveActiveMap().get(key);
  if (val === undefined) return undefined;
  return structuredClone(val) as T;
}

export function writeEphemeralValue<T>(key: string, value: T): void {
  resolveActiveMap().set(key, structuredClone(value));
}

export function removeEphemeralValue(key: string): void {
  resolveActiveMap().delete(key);
}
