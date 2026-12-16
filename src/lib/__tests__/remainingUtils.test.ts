import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../firebase', () => ({
  ADMIN_EMAIL: 'camblufurb@gmail.com',
  API_BASE_URL: '/api',
  isFirebaseConfigured: false,
  auth: null,
  db: null,
  storage: null,
  getAuthHeaders: vi.fn(async () => ({ 'Content-Type': 'application/json' })),
}));
import { buildSafeInstagramUrl, getCanonicalSiteOrigin, safeExternalUrl } from '../validators';
import { stripUndefinedDeep } from '../objectUtils';
import { extractErrorDetails } from '../logger';
import { dataUrlToBlob, uploadPublicImageFile } from '../storageUpload';
import { persistAdminSignatureDataUrl, persistPublishedAtaPdf } from '../signatureImageUtils';
import { computeRetentionExpiryIso, exportDemandProcessPdf } from '../demandPdfExporter';
import {
  listBoardDirectors,
  removeBoardDirector,
  revokePreviousGestaoDirectors,
  saveBoardDirector,
} from '../directorsService';
import {
  clearMulherUnlockToken,
  fetchDemandAttachmentBlob,
  lookupDemandByProtocol,
  mergeDemandsAdmin,
  readLocalDemands,
  readMulherUnlockToken,
  respondToDemand,
  saveMulherUnlockToken,
} from '../demandsService';
import type { DemandSubmission } from '../../types/domain';

function installMockWebStorage() {
  const localMap = new Map<string, string>();
  const sessionMap = new Map<string, string>();
  const makeStorage = (map: Map<string, string>) => ({
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  });
  Object.defineProperty(globalThis, 'localStorage', { value: makeStorage(localMap), configurable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: makeStorage(sessionMap), configurable: true });
}

describe('Cobertura dos utilitários restantes em src/lib/ e novos endurecimentos', () => {
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  });

  it('stripUndefinedDeep remove campos undefined recursivamente preservando valores válidos', () => {
    const cleaned = stripUndefinedDeep({
      name: 'CAMBLU',
      empty: undefined,
      nested: { a: 1, b: undefined, list: [1, { x: undefined, y: 'ok' }] },
    });
    expect(cleaned).toEqual({
      name: 'CAMBLU',
      nested: { a: 1, list: [1, { y: 'ok' }] },
    });
  });

  it('extractErrorDetails mascara PII conhecida no contexto de log', () => {
    const details = extractErrorDetails('TestOrigin', new Error('boom'), {
      email: 'aluno@furb.br',
      cpf: '52998224725',
      phone: '47999998888',
      action: 'save',
    });
    expect(details.origin).toBe('TestOrigin');
    expect(details.message).toBe('boom');
    expect(details.context).toEqual({
      email: '[REDACTED]',
      cpf: '[REDACTED]',
      phone: '[REDACTED]',
      action: 'save',
    });
  });

  it('safeExternalUrl bloqueia protocol-relative (//) e buildSafeInstagramUrl restringe host oficial', () => {
    expect(safeExternalUrl('//evil.example/phish')).toBe('#');
    expect(safeExternalUrl('/transparencia')).toBe('/transparencia');
    expect(buildSafeInstagramUrl('https://evil.example/camblu')).toBe('#');
    expect(buildSafeInstagramUrl('https://www.instagram.com/camblufurb/')).toBe('https://www.instagram.com/camblufurb/');
    expect(getCanonicalSiteOrigin()).toBe('https://camblu.org');
  });

  it('storageUpload converte dataUrl e bloqueia MIME inválido ou arquivo maior que 10 MB', async () => {
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const blob = dataUrlToBlob(tinyPng);
    expect(blob.type).toBe('image/png');
    expect(blob.size).toBeGreaterThan(0);

    const badFile = new File(['hello'], 'script.svg', { type: 'image/svg+xml' });
    await expect(uploadPublicImageFile(badFile, 'shop', 'p1')).rejects.toThrow(/Formato de imagem/i);

    const bigFile = new File([new Uint8Array(10 * 1024 * 1024 + 5)], 'huge.jpg', { type: 'image/jpeg' });
    await expect(uploadPublicImageFile(bigFile, 'shop', 'p1')).rejects.toThrow(/10 MB/i);
  });

  it('signatureImageUtils opera em modo demonstração sem Firebase retornando fallbacks seguros', async () => {
    const res = await persistAdminSignatureDataUrl('data:image/png;base64,AA==', 'gestao-2026', 'gm-1');
    expect(res).toEqual({ signatureUrl: 'data:image/png;base64,AA==' });

    const ataPdf = await persistPublishedAtaPdf(new Uint8Array([1, 2, 3]), 'minute-1', 'ata-1');
    expect(ataPdf.storagePath).toBeUndefined();
    expect(ataPdf.pdfUrl.startsWith('data:application/pdf;base64,')).toBe(true);
  });

  it('demandPdfExporter calcula expiração de retenção e gera PDF válido dos autos', async () => {
    expect(computeRetentionExpiryIso(null)).toBeNull();
    expect(computeRetentionExpiryIso('2026-10-01T12:00:00.000Z')).toBe('2026-10-31T12:00:00.000Z');

    const sampleDemand: DemandSubmission = {
      id: 'dem-1',
      protocolNumber: 'CAMBLU-2026-0001',
      topic: 'Dúvida',
      subject: 'Ar-condicionado bloco J',
      status: 'em_analise',
      trackingMode: 'anonymous',
      anonymous: true,
      confidential: false,
      userAllowsPublic: false,
      isPublic: false,
      message: 'Solicitação de manutenção preventiva.',
      events: [
        {
          id: 'evt-1',
          sequence: 1,
          type: 'abertura',
          authorRole: 'solicitante',
          authorLabel: 'Solicitante (Anônimo)',
          title: 'Protocolo Aberto',
          message: 'Solicitação de manutenção preventiva.',
          resultingStatus: 'recebida',
          createdAt: '2026-10-01T12:00:00.000Z',
        },
      ],
      pendingRequestCount: 0,
      revisionCount: 0,
      dispatchedEmail: false,
      createdAt: '2026-10-01T12:00:00.000Z',
      updatedAt: '2026-10-01T12:00:00.000Z',
    };

    const out = await exportDemandProcessPdf({ demand: sampleDemand, includeAuth: false });
    expect(out.fileName).toContain('CAMBLU-2026-0001');
    expect(out.blob.type).toBe('application/pdf');
    expect(out.blob.size).toBeGreaterThan(500);
  });

  it('directorsService gerencia diretoria e revogação em massa no modo demonstração', async () => {
    installMockWebStorage();
    const saved = await saveBoardDirector({
      email: 'dir@furb.br',
      name: 'Diretora Teste',
      cargo: 'Presidência',
      active: true,
      cambluMulherAccess: true,
    });
    expect(saved.email).toBe('dir@furb.br');

    const listed = await listBoardDirectors();
    expect(listed.directors).toHaveLength(1);

    const revoked = await revokePreviousGestaoDirectors('gestao-2027-abc');
    expect(revoked.revokedCount).toBe(1);
    expect(revoked.revokedEmails).toEqual(['dir@furb.br']);

    await removeBoardDirector('dir@furb.br');
    expect((await listBoardDirectors()).directors).toHaveLength(0);
  });

  it('demandsService bloqueia downloadUrl com esquema javascript: e persiste token Mulher em sessionStorage', async () => {
    installMockWebStorage();
    saveMulherUnlockToken('uid.9999999999.abcdef');
    expect(readMulherUnlockToken()).toBe('uid.9999999999.abcdef');
    clearMulherUnlockToken();
    expect(readMulherUnlockToken()).toBeNull();
    expect(Array.isArray(readLocalDemands())).toBe(true);

    await expect(
      fetchDemandAttachmentBlob({
        demandId: 'dem-1',
        includeAuth: false,
        attachment: {
          id: 'att-1',
          fileName: 'xss.pdf',
          contentType: 'application/pdf',
          sizeBytes: 100,
          uploadedAt: '2026-10-01T12:00:00.000Z',
          uploadedBy: 'solicitante',
          downloadUrl: 'javascript:alert(1)',
        },
      }),
    ).rejects.toThrow(/Endereço inválido/i);
  });

  it('mergeDemandsAdmin unifica múltiplas demandas mantendo acesso compartilhado para todos os solicitantes', async () => {
    installMockWebStorage();
    const d1: DemandSubmission = {
      id: 'dem-t',
      protocolNumber: 'CAMBLU-2026-0101',
      topic: 'Demanda de turma',
      subject: 'Horário de Semiologia',
      status: 'recebida',
      trackingMode: 'account',
      ownerUid: 'uid-alice',
      senderName: 'Alice',
      senderEmail: 'alice@furb.br',
      anonymous: false,
      confidential: false,
      message: 'Relato Alice',
      events: [
        {
          id: 'ev-a1',
          sequence: 1,
          type: 'abertura',
          authorRole: 'solicitante',
          authorLabel: 'Alice',
          title: 'Abertura',
          message: 'Relato Alice',
          createdAt: '2026-12-01T10:00:00.000Z',
        },
      ],
      pendingRequestCount: 0,
      revisionCount: 0,
      dispatchedEmail: false,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
    };
    const d2: DemandSubmission = {
      id: 'dem-s',
      protocolNumber: 'CAMBLU-2026-0102',
      topic: 'Demanda de turma',
      subject: 'Choque de horário Semiologia',
      status: 'recebida',
      trackingMode: 'account',
      ownerUid: 'uid-bob',
      senderName: 'Bob',
      senderEmail: 'bob@furb.br',
      anonymous: false,
      confidential: false,
      message: 'Relato Bob',
      events: [
        {
          id: 'ev-b1',
          sequence: 1,
          type: 'abertura',
          authorRole: 'solicitante',
          authorLabel: 'Bob',
          title: 'Abertura',
          message: 'Relato Bob',
          createdAt: '2026-12-02T10:00:00.000Z',
        },
      ],
      pendingRequestCount: 0,
      revisionCount: 0,
      dispatchedEmail: false,
      createdAt: '2026-12-02T10:00:00.000Z',
      updatedAt: '2026-12-02T10:00:00.000Z',
    };

    const merged = await mergeDemandsAdmin({
      target: d1,
      sources: [d2],
      unifiedSubject: 'Horário Unificado de Semiologia',
    });

    expect(merged.demand.id).toBe('dem-t');
    expect(merged.demand.participantUids).toEqual(['uid-alice', 'uid-bob']);
    expect(merged.demand.mergedProtocols).toEqual(['CAMBLU-2026-0102']);
    expect(merged.demand.events.length).toBeGreaterThanOrEqual(3);

    const lookedUpByBob = await lookupDemandByProtocol({
      protocolNumber: 'CAMBLU-2026-0102',
      currentUser: {
        uid: 'uid-bob',
        name: 'Bob',
        email: 'bob@furb.br',
        cpf: '',
        phone: '',
        affiliation: 'FURB',
        isCalouro: false,
        membershipTier: 'none',
        membershipActive: false,
        role: 'student',
        profileCompleted: true,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      knownDemands: [merged.demand],
    });
    expect(lookedUpByBob.id).toBe('dem-t');
    expect(lookedUpByBob.senderName).toBe('[REDACTED]');
    expect(lookedUpByBob.senderEmail).toBeNull();
    expect(lookedUpByBob.events[0].authorLabel).toBe('[REDACTED]');

    const updatedWithRequest = await respondToDemand({
      demand: lookedUpByBob,
      message: 'Solicitamos incluir cópia da ata da reunião.',
      entryKind: 'solicitacao',
      eventTitle: 'Pedido de cópia da ata',
      includeAuth: false,
    });
    const lastEv = updatedWithRequest.events[updatedWithRequest.events.length - 1];
    expect(lastEv.title).toBe('Pedido de cópia da ata');
    expect(lastEv.authorLabel).toBe('[REDACTED]');
    expect(lastEv.message).toBe('Solicitamos incluir cópia da ata da reunião.');
  });
});
