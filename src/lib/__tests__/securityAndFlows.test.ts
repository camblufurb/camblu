import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addMonthsClamped,
  createMulherUnlockToken,
  generateHighEntropyTicketQrCode,
  hashPinScryptServer,
  isAllowedCorsOrigin,
  isValidCpfServer,
  isValidEmailStrict,
  verifyMulherUnlockToken,
  verifyPinHashServer,
} from '../../../functions/src/securityHelpers';
import { isEnrollmentVerifiedActive } from '../../../functions/src/enrollmentVerifier';
import { redactServerText } from '../../../functions/src/demands';
import { PRIMARY_ADMIN_EMAIL, resolveAdminAccess } from '../../../functions/src/governance';
import { isValidAiRefStoragePath } from '../../../functions/src/aiRefStorage';
import { maskCpf, safeExternalUrl } from '../validators';

vi.mock('../firebase', () => ({
  API_BASE_URL: '/api',
  isFirebaseConfigured: true,
  getAuthHeaders: vi.fn(async () => ({
    'Content-Type': 'application/json',
    Authorization: 'Bearer test-token',
  })),
}));

import { validateTicketQrCheckin } from '../adminCheckin';

describe('securityHelpers & hardened server utilities', () => {
  it('validates Brazilian CPFs with official mod-11 check digits', () => {
    expect(isValidCpfServer('529.982.247-25')).toBe(true);
    expect(isValidCpfServer('11111111111')).toBe(false);
    expect(isValidCpfServer('52998224726')).toBe(false);
    expect(isValidCpfServer('12345')).toBe(false);
  });

  it('validates single-address emails and blocks CRLF/comment headers', () => {
    expect(isValidEmailStrict('student@furb.br')).toBe(true);
    expect(isValidEmailStrict('evil@furb.br\r\nBcc: victim@example.com')).toBe(false);
    expect(isValidEmailStrict('invalid-email')).toBe(false);
  });

  it('advances dates without month rollover overflow (Jan 31 + 1m -> Feb 28/29)', () => {
    const jan31 = new Date('2026-01-31T15:00:00.000Z');
    const nextNonLeap = addMonthsClamped(jan31, 1);
    expect(nextNonLeap.toISOString().slice(0, 10)).toBe('2026-02-28');

    const leapJan31 = new Date('2024-01-31T15:00:00.000Z');
    const nextLeap = addMonthsClamped(leapJan31, 1);
    expect(nextLeap.toISOString().slice(0, 10)).toBe('2024-02-29');
  });

  it('generates distinct high-entropy QR codes per call', () => {
    const first = generateHighEntropyTicketQrCode('secimed-2026', 0);
    const second = generateHighEntropyTicketQrCode('secimed-2026', 0);
    expect(first).toMatch(/^CAMBLU-SECIMED--1-[0-9A-F]{12}$/);
    expect(first).not.toBe(second);
  });

  it('hashes PINs with scrypt and detects legacy SHA-256 hashes requiring upgrade', () => {
    const scryptHash = hashPinScryptServer('482910');
    expect(scryptHash.startsWith('scrypt:v1:')).toBe(true);
    expect(verifyPinHashServer('482910', scryptHash)).toEqual({ valid: true, needsUpgrade: false });
    expect(verifyPinHashServer('000000', scryptHash)).toEqual({ valid: false, needsUpgrade: false });

    const fakeLegacySha = 'a'.repeat(64);
    const legacyMatch = verifyPinHashServer('123456', fakeLegacySha, () => fakeLegacySha);
    expect(legacyMatch).toEqual({ valid: true, needsUpgrade: true });
  });

  it('signs and verifies time-limited CAMBLU Mulher unlock tokens', () => {
    const secret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const now = 1_700_000_000_000;
    const token = createMulherUnlockToken('admin-uid-1', secret, now, 60_000);
    expect(verifyMulherUnlockToken(token, 'admin-uid-1', secret, now + 10_000)).toBe(true);
    expect(verifyMulherUnlockToken(token, 'other-uid', secret, now + 10_000)).toBe(false);
    expect(verifyMulherUnlockToken(token, 'admin-uid-1', secret, now + 120_000)).toBe(false);
    expect(verifyMulherUnlockToken(`${token}tampered`, 'admin-uid-1', secret, now + 10_000)).toBe(false);
    const flipped = token.slice(0, -1) + (token.endsWith('0') ? '1' : '0');
    expect(verifyMulherUnlockToken(flipped, 'admin-uid-1', secret, now + 10_000)).toBe(false);
  });

  it('enforces CORS allowlist while permitting Firebase preview channels and localhost', () => {
    const allowed = new Set(['https://camblu.org', 'https://camblu.web.app']);
    expect(isAllowedCorsOrigin(undefined, allowed)).toBe(true);
    expect(isAllowedCorsOrigin('https://camblu.org', allowed)).toBe(true);
    expect(isAllowedCorsOrigin('https://camblu--pr-42-abc123.web.app', allowed)).toBe(true);
    expect(isAllowedCorsOrigin('http://localhost:5173', allowed)).toBe(true);
    expect(isAllowedCorsOrigin('https://evil.example.com', allowed)).toBe(false);
  });

  it('aligns FURB enrollment check between backend and web verifier', () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(
      isEnrollmentVerifiedActive({
        affiliation: undefined,
        enrollmentSummaryUrl: 'https://firebasestorage.googleapis.com/v0/b/camblu.firebasestorage.app/o/resumo.pdf',
        enrollmentVerified: true,
        enrollmentVerifiedUntil: future,
      }),
    ).toBe(false);
  });

  it('redacts Matrícula, RG, CEP, and @handles deterministically alongside CPF/email', () => {
    const raw = 'Sou @joaomedeiros, matrícula 1234567, RG 4.567.890, CEP 89012-900, email a@b.com.';
    const redacted = redactServerText(raw, []);
    expect(redacted).not.toContain('@joaomedeiros');
    expect(redacted).not.toContain('1234567');
    expect(redacted).not.toContain('4.567.890');
    expect(redacted).not.toContain('89012-900');
    expect(redacted).not.toContain('a@b.com');
  });

  it('masks CPF cleanly and blocks dangerous URL schemes', () => {
    expect(maskCpf('52998224725')).toBe('***.982.247-**');
    expect(safeExternalUrl('https://docs.google.com/forms/123')).toBe('https://docs.google.com/forms/123');
    expect(safeExternalUrl('javascript:alert(1)')).toBe('#');
    expect(safeExternalUrl('data:text/html,<script>alert(1)</script>')).toBe('#');
  });
});

describe('validateTicketQrCheckin server-authoritative behavior', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const baseInput = () => ({
    rawCode: 'CAMBLU-EVT-1-AABBCCDDEEFF',
    expectedEventId: 'evt-1',
    events: [],
    tickets: [
      {
        id: 'tkt-1',
        eventId: 'evt-1',
        eventSlug: 'secimed-2026',
        eventTitle: 'SECIMED 2026',
        lotId: 'lot-1',
        lotName: '1º Lote',
        ownerUid: 'u-1',
        ownerName: 'Estudante Teste',
        ownerEmail: 'teste@furb.br',
        ownerCpf: '52998224725',
        paidCents: 0,
        status: 'valid' as const,
        qrInstances: [
          {
            definitionId: 'def-1',
            label: 'Credenciamento',
            dateTime: '2026-10-10T08:00',
            qrCode: 'CAMBLU-EVT-1-AABBCCDDEEFF',
            certificateHours: 8,
            checkedInAt: null,
          },
        ],
        transferHistory: [],
        purchasedAt: '2026-10-01T10:00:00.000Z',
      },
    ],
    certificates: [],
    updateTicket: vi.fn(async () => undefined),
    upsertCertificate: vi.fn(async () => undefined),
  });

  it('returns wrong_event on HTTP 409 wrong_event without mutating local ticket state', async () => {
    const input = baseInput();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ code: 'wrong_event', error: 'QR de outro evento.' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    const res = await validateTicketQrCheckin(input);
    expect(res.status).toBe('wrong_event');
    expect(res.message).toContain('QR de outro evento');
    expect(input.updateTicket).not.toHaveBeenCalled();
  });

  it('returns already on HTTP 409 duplicate checkin and not_found on HTTP 404', async () => {
    const input409 = baseInput();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error: 'Já validado no servidor.' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const alreadyRes = await validateTicketQrCheckin(input409);
    expect(alreadyRes.status).toBe('already');
    expect(input409.updateTicket).not.toHaveBeenCalled();

    const input404 = baseInput();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error: 'QR não encontrado.' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const notFoundRes = await validateTicketQrCheckin(input404);
    expect(notFoundRes.status).toBe('not_found');
    expect(input404.updateTicket).not.toHaveBeenCalled();
  });

  it('fails closed on network error instead of falling back to local check-in', async () => {
    const input = baseInput();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('Network offline');
      }),
    );

    const res = await validateTicketQrCheckin(input);
    expect(res.status).toBe('not_found');
    expect(res.message).toContain('Sem conexão');
    expect(input.updateTicket).not.toHaveBeenCalled();
    expect(input.upsertCertificate).not.toHaveBeenCalled();
  });
});

describe('boardDirectors RBAC & Storage ai-ref path guards', () => {
  it('resolves primary admin vs active/inactive director and isolated CAMBLU Mulher access', async () => {
    const mockDbWith = (docData: Record<string, unknown> | null) =>
      ({
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: Boolean(docData),
              data: () => docData || undefined,
            }),
          }),
        }),
      }) as unknown as Parameters<typeof resolveAdminAccess>[0];

    const primaryRes = await resolveAdminAccess(mockDbWith(null), {
      email: PRIMARY_ADMIN_EMAIL.toUpperCase(),
      email_verified: true,
    } as Parameters<typeof resolveAdminAccess>[1]);
    expect(primaryRes).toMatchObject({
      isAdmin: true,
      isPrimaryAdmin: true,
      canAccessCambluMulher: true,
    });

    const regularDirRes = await resolveAdminAccess(
      mockDbWith({ active: true, cambluMulherAccess: false, name: 'Diretor Financeiro' }),
      { email: 'diretor@furb.br', email_verified: true } as Parameters<typeof resolveAdminAccess>[1],
    );
    expect(regularDirRes).toMatchObject({
      isAdmin: true,
      isPrimaryAdmin: false,
      canAccessCambluMulher: false,
    });

    const mulherDirRes = await resolveAdminAccess(
      mockDbWith({ active: true, cambluMulherAccess: true, name: 'Diretora Mulher' }),
      { email: 'mulher@furb.br', email_verified: true } as Parameters<typeof resolveAdminAccess>[1],
    );
    expect(mulherDirRes).toMatchObject({
      isAdmin: true,
      isPrimaryAdmin: false,
      canAccessCambluMulher: true,
    });

    const pausedDirRes = await resolveAdminAccess(
      mockDbWith({ active: false, cambluMulherAccess: true }),
      { email: 'pausada@furb.br', email_verified: true } as Parameters<typeof resolveAdminAccess>[1],
    );
    expect(pausedDirRes.isAdmin).toBe(false);
    expect(pausedDirRes.canAccessCambluMulher).toBe(false);

    const unverifiedRes = await resolveAdminAccess(
      mockDbWith({ active: true, cambluMulherAccess: true }),
      { email: 'mulher@furb.br', email_verified: false } as Parameters<typeof resolveAdminAccess>[1],
    );
    expect(unverifiedRes.isAdmin).toBe(false);
  });

  it('permits only sanitized admin/ai-ref image paths and rejects traversal', () => {
    expect(isValidAiRefStoragePath('admin/ai-ref/arvore.jpg')).toBe(true);
    expect(isValidAiRefStoragePath('admin/ai-ref/bloco-J1.webp')).toBe(true);
    expect(isValidAiRefStoragePath('public/products/p1.jpg')).toBe(false);
    expect(isValidAiRefStoragePath('admin/ai-ref/../secret.json')).toBe(false);
    expect(isValidAiRefStoragePath('admin/ai-ref/payload.svg')).toBe(false);
  });
});
