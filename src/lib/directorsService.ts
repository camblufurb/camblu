import { ADMIN_EMAIL, API_BASE_URL, getAuthHeaders, isFirebaseConfigured } from './firebase';
import type { BoardDirector } from '../types/domain';

export const DEMO_DIRECTORS_STORAGE = 'camblu.demo.boardDirectors.v1';

export function readDemoDirectors(): BoardDirector[] {
  try {
    const raw = localStorage.getItem(DEMO_DIRECTORS_STORAGE);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as BoardDirector[];
    return Array.isArray(parsed)
      ? parsed.map((d) => ({ ...d, email: String(d.email || '').trim().toLowerCase() })).filter((d) => d.email)
      : [];
  } catch {
    return [];
  }
}

function writeDemoDirectors(list: BoardDirector[]): void {
  try {
    localStorage.setItem(DEMO_DIRECTORS_STORAGE, JSON.stringify(list));
  } catch {
    // ignore storage errors
  }
}

export async function listBoardDirectors(): Promise<{
  primaryAdminEmail: string;
  directors: BoardDirector[];
}> {
  if (!isFirebaseConfigured) {
    return { primaryAdminEmail: ADMIN_EMAIL, directors: readDemoDirectors() };
  }
  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/admin/directors`, { method: 'GET', headers });
  const payload = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    primaryAdminEmail?: string;
    directors?: BoardDirector[];
  } | null;
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `Falha ao listar diretores (HTTP ${res.status}).`);
  }
  return {
    primaryAdminEmail: payload.primaryAdminEmail || ADMIN_EMAIL,
    directors: payload.directors || [],
  };
}

export async function saveBoardDirector(input: {
  email: string;
  name: string;
  cargo?: string;
  active?: boolean;
  cambluMulherAccess?: boolean;
}): Promise<BoardDirector> {
  const emailLower = input.email.trim().toLowerCase();
  if (!isFirebaseConfigured) {
    const nowIso = new Date().toISOString();
    const current = readDemoDirectors();
    const existing = current.find((d) => d.email === emailLower);
    const nextDoc: BoardDirector = {
      email: emailLower,
      name: input.name.trim(),
      ...(input.cargo?.trim() ? { cargo: input.cargo.trim() } : {}),
      active: input.active !== false,
      cambluMulherAccess: Boolean(input.cambluMulherAccess),
      addedAt: existing?.addedAt || nowIso,
      addedByEmail: existing?.addedByEmail || ADMIN_EMAIL,
      updatedAt: nowIso,
      updatedByEmail: ADMIN_EMAIL,
    };
    const nextList = existing
      ? current.map((d) => (d.email === emailLower ? nextDoc : d))
      : [...current, nextDoc].sort((a, b) => a.email.localeCompare(b.email));
    writeDemoDirectors(nextList);
    return nextDoc;
  }

  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/admin/directors`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      email: emailLower,
      name: input.name.trim(),
      cargo: input.cargo?.trim() || '',
      active: input.active !== false,
      cambluMulherAccess: Boolean(input.cambluMulherAccess),
    }),
  });
  const payload = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    director?: BoardDirector;
  } | null;
  if (!res.ok || !payload?.ok || !payload.director) {
    throw new Error(payload?.error || `Falha ao salvar diretor (HTTP ${res.status}).`);
  }
  return payload.director;
}

export async function updateBoardDirectorPermissions(
  email: string,
  patch: Partial<Pick<BoardDirector, 'active' | 'cambluMulherAccess' | 'name' | 'cargo'>>,
): Promise<BoardDirector> {
  const emailLower = email.trim().toLowerCase();
  if (!isFirebaseConfigured) {
    const nowIso = new Date().toISOString();
    const current = readDemoDirectors();
    const target = current.find((d) => d.email === emailLower);
    if (!target) throw new Error('Diretor não encontrado.');
    const updated: BoardDirector = {
      ...target,
      ...patch,
      updatedAt: nowIso,
      updatedByEmail: ADMIN_EMAIL,
    };
    writeDemoDirectors(current.map((d) => (d.email === emailLower ? updated : d)));
    return updated;
  }

  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/admin/directors/${encodeURIComponent(emailLower)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(patch),
  });
  const payload = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    director?: BoardDirector;
  } | null;
  if (!res.ok || !payload?.ok || !payload.director) {
    throw new Error(payload?.error || `Falha ao atualizar permissões (HTTP ${res.status}).`);
  }
  return payload.director;
}

export async function removeBoardDirector(email: string): Promise<void> {
  const emailLower = email.trim().toLowerCase();
  if (!isFirebaseConfigured) {
    const next = readDemoDirectors().filter((d) => d.email !== emailLower);
    writeDemoDirectors(next);
    return;
  }

  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/admin/directors/${encodeURIComponent(emailLower)}`, {
    method: 'DELETE',
    headers,
  });
  const payload = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `Falha ao remover diretor (HTTP ${res.status}).`);
  }
}

export async function backfillCpfIndexAdmin(): Promise<{ indexedCount: number }> {
  if (!isFirebaseConfigured) {
    return { indexedCount: 0 };
  }
  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/admin/backfill-cpf-index`, {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  const payload = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    indexedCount?: number;
  } | null;
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `Falha ao sincronizar índice de CPFs (HTTP ${res.status}).`);
  }
  return { indexedCount: Number(payload.indexedCount || 0) };
}
