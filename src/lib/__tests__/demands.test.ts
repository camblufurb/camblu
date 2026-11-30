import { describe, expect, it } from 'vitest';
import {
  buildPublicDiaryEntry,
  buildReceiptText,
  canUserEvaluate,
  canUserRequestRevision,
  canUserRespond,
  computeDemandsAdminSummary,
  formatProtocolNumber,
  generateAccessKeyClient,
  hashAccessKeyClient,
  MAX_DEMAND_ATTACHMENT_BYTES,
  normalizeAccessKey,
  normalizeDemand,
  normalizeProtocolNumber,
  redactTextForDiary,
  sortDemandsForAdmin,
  validateAttachmentFile,
} from '../demands';

import {
  generateAccessKeyServer,
  hashAccessKeyServer,
  sanitizeAttachmentFileName,
  sanitizeDemandForClient,
  verifyAccessKeyServer,
  verifyFileMagicBytes,
  normalizeStoredDemand,
} from '../../../functions/src/demands';

describe('demands server-side security helpers', () => {
  it('generates and verifies access keys using timingSafeEqual without leaking hash to client', () => {
    const key = generateAccessKeyServer();
    expect(key).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);

    const hash = hashAccessKeyServer('CAMBLU-2026-0042', key);
    expect(verifyAccessKeyServer('CAMBLU-2026-0042', key, hash)).toBe(true);
    expect(verifyAccessKeyServer('camblu-2026-0042', key.replace('-', '').toLowerCase(), hash)).toBe(true);
    expect(verifyAccessKeyServer('CAMBLU-2026-0042', '2222-3333', hash)).toBe(false);
    expect(verifyAccessKeyServer('CAMBLU-2026-0043', key, hash)).toBe(false);

    const normalized = normalizeStoredDemand('dem-sec-1', {
      protocolNumber: 'CAMBLU-2026-0042',
      accessKeyHash: hash,
      topic: 'CAMBLU Mulher',
      anonymous: true,
      message: 'Relato protegido',
      createdAt: '2026-11-30T10:00:00.000Z',
    });
    const safe = sanitizeDemandForClient(normalized) as Record<string, unknown>;
    expect('accessKeyHash' in safe).toBe(false);
    expect(safe.confidential).toBe(true);
  });

  it('verifies file magic bytes and sanitizes filenames against path traversal', () => {
    expect(verifyFileMagicBytes(Buffer.from('%PDF-1.7\n...'), 'application/pdf')).toBe(true);
    expect(verifyFileMagicBytes(Buffer.from('<html>evil</html>'), 'application/pdf')).toBe(false);
    expect(verifyFileMagicBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png')).toBe(true);
    expect(verifyFileMagicBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg')).toBe(true);
    expect(verifyFileMagicBytes(Buffer.from('RIFF\x00\x00\x00\x00WEBP'), 'image/webp')).toBe(true);
    expect(verifyFileMagicBytes(Buffer.from('RIFF\x00\x00\x00\x00AVI '), 'image/webp')).toBe(false);

    expect(sanitizeAttachmentFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeAttachmentFileName('relatorio\r\nfinal.pdf')).toBe('relatoriofinal.pdf');
  });
});

describe('demands eProc helpers', () => {
  it('formats and normalizes protocol numbers and access keys consistently', () => {
    expect(formatProtocolNumber(2026, 1)).toBe('CAMBLU-2026-0001');
    expect(formatProtocolNumber(2026, 142)).toBe('CAMBLU-2026-0142');
    expect(normalizeProtocolNumber('  camblu-2026-0007  ')).toBe('CAMBLU-2026-0007');
    expect(normalizeAccessKey('7k3m9p2q')).toBe('7K3M-9P2Q');
    expect(normalizeAccessKey(' 7k3m - 9p2q ')).toBe('7K3M-9P2Q');
  });

  it('generates unambiguous 8-char formatted access keys and deterministic hashes', async () => {
    const key = generateAccessKeyClient();
    expect(key).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);

    const h1 = await hashAccessKeyClient('CAMBLU-2026-0001', key);
    const h2 = await hashAccessKeyClient('camblu-2026-0001', key.replace('-', '').toLowerCase());
    const h3 = await hashAccessKeyClient('CAMBLU-2026-0001', 'AAAA-BBBB');
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it('normalizes legacy Firestore demands safely into full eProc dossiers', () => {
    const legacy = normalizeDemand({
      id: 'dem-abc123',
      topic: 'CAMBLU Mulher',
      anonymous: true,
      message: 'Relato antigo sem campos eProc',
      createdAt: '2026-10-10T12:00:00.000Z',
      dispatchedEmail: true,
    });

    expect(legacy.protocolNumber).toBe('CAMBLU-LEG-ABC123');
    expect(legacy.status).toBe('recebida');
    expect(legacy.trackingMode).toBe('anonymous');
    expect(legacy.confidential).toBe(true);
    expect(legacy.events).toHaveLength(1);
    expect(legacy.events[0].sequence).toBe(1);
    expect(legacy.events[0].type).toBe('abertura');
    expect(legacy.pendingRequestCount).toBe(0);
    expect(canUserRespond(legacy)).toBe(true);
    expect(canUserEvaluate(legacy)).toBe(false);
    expect(canUserRequestRevision(legacy)).toBe(false);
  });

  it('validates allowed attachments and rejects unsupported types or oversized files', () => {
    expect(validateAttachmentFile({ name: 'oficio.pdf', type: 'application/pdf', size: 1024 })).toEqual({
      ok: true,
      contentType: 'application/pdf',
    });
    expect(validateAttachmentFile({ name: 'foto.JPG', type: '', size: 2048 })).toEqual({
      ok: true,
      contentType: 'image/jpeg',
    });

    const badType = validateAttachmentFile({ name: 'script.html', type: 'text/html', size: 512 });
    expect(badType.ok).toBe(false);

    const tooBig = validateAttachmentFile({
      name: 'enorme.pdf',
      type: 'application/pdf',
      size: MAX_DEMAND_ATTACHMENT_BYTES + 1,
    });
    expect(tooBig.ok).toBe(false);
  });

  it('enforces evaluation and revision permissions based on finalized state', () => {
    const finalized = normalizeDemand({
      id: 'dem-fin',
      protocolNumber: 'CAMBLU-2026-0009',
      topic: 'Demanda de turma',
      status: 'finalizada',
      trackingMode: 'account',
      ownerUid: 'uid-1',
      anonymous: false,
      message: 'Pedido de ajuste',
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-02T10:00:00.000Z',
      dispatchedEmail: true,
    });

    expect(canUserRespond(finalized)).toBe(false);
    expect(canUserEvaluate(finalized)).toBe(true);
    expect(canUserRequestRevision(finalized)).toBe(true);

    const evaluated = {
      ...finalized,
      evaluation: { rating: 5, comment: 'Muito rápido!', submittedAt: '2026-11-02T11:00:00.000Z' },
    };
    expect(canUserEvaluate(evaluated)).toBe(false);
    expect(canUserRequestRevision(evaluated)).toBe(true);
  });

  it('computes admin KPIs and prioritizes reopened/responded/new processes', () => {
    const d1 = normalizeDemand({
      id: 'd1',
      protocolNumber: 'CAMBLU-2026-0001',
      topic: 'Dúvida',
      status: 'finalizada',
      message: 'A',
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-05T10:00:00.000Z',
      evaluation: { rating: 4, submittedAt: '2026-11-05T11:00:00.000Z' },
    });
    const d2 = normalizeDemand({
      id: 'd2',
      protocolNumber: 'CAMBLU-2026-0002',
      topic: 'CAMBLU Mulher',
      status: 'em_revisao',
      anonymous: true,
      message: 'B',
      createdAt: '2026-11-02T10:00:00.000Z',
      updatedAt: '2026-11-04T10:00:00.000Z',
    });
    const d3 = normalizeDemand({
      id: 'd3',
      protocolNumber: 'CAMBLU-2026-0003',
      topic: 'Demanda pessoal',
      status: 'aguardando_usuario',
      message: 'C',
      createdAt: '2026-11-03T10:00:00.000Z',
      updatedAt: '2026-11-03T12:00:00.000Z',
    });

    const summary = computeDemandsAdminSummary([d1, d2, d3]);
    expect(summary.total).toBe(3);
    expect(summary.emRevisao).toBe(1);
    expect(summary.aguardandoUsuario).toBe(1);
    expect(summary.finalizada).toBe(1);
    expect(summary.cambluMulher).toBe(1);
    expect(summary.needsAdminAction).toBe(1);
    expect(summary.averageRating).toBe(4);

    const sorted = sortDemandsForAdmin([d1, d3, d2]);
    expect(sorted.map((d) => d.id)).toEqual(['d2', 'd3', 'd1']);
  });

  it('builds a clean printable receipt text for anonymous protocols', () => {
    const txt = buildReceiptText({
      protocolNumber: 'CAMBLU-2026-0010',
      accessKey: '7K3M-9P2Q',
      topic: 'CAMBLU Mulher',
      subject: 'Relato sigiloso',
      createdAt: '2026-11-30T15:00:00.000Z',
      trackingMode: 'anonymous',
    });
    expect(txt).toContain('CAMBLU-2026-0010');
    expect(txt).toContain('7K3M-9P2Q');
    expect(txt).toContain('CAMBLU Mulher');
    expect(txt).toContain('Guarde sua Chave de Acesso');
  });

  it('redacts student names, emails, CPFs and phones with [REDACTED] for Official Diary', () => {
    const raw =
      'A aluna Marina Souza (marina.demo@furb.br, CPF 529.982.247-25, tel (47) 99988-7766) solicitou ajuste.';
    const redacted = redactTextForDiary(raw, ['Marina Souza', 'marina.demo@furb.br']);
    expect(redacted).not.toContain('Marina');
    expect(redacted).not.toContain('Souza');
    expect(redacted).not.toContain('marina.demo@furb.br');
    expect(redacted).not.toContain('529.982.247-25');
    expect(redacted).not.toContain('99988-7766');
    expect(redacted).toContain('[REDACTED]');

    const demand = normalizeDemand({
      id: 'dem-diary-1',
      protocolNumber: 'CAMBLU-2026-0099',
      topic: 'Demanda de turma',
      subject: 'Pedido de Marina Souza',
      senderName: 'Marina Souza',
      senderEmail: 'marina.demo@furb.br',
      status: 'finalizada',
      isPublic: true,
      message: 'Marina Souza pediu ajuste no laboratório.',
      createdAt: '2026-11-30T10:00:00.000Z',
    });
    const entry = buildPublicDiaryEntry(demand);
    expect('senderName' in entry).toBe(false);
    expect('senderEmail' in entry).toBe(false);
    expect('ownerUid' in entry).toBe(false);
    expect(entry.subject).toContain('[REDACTED]');
    expect(entry.publicDemandText).toContain('[REDACTED]');

    const institutional = redactTextForDiary(
      'O CAMBLU encaminhou à Coordenação, ao DCE, à Reitoria e à FURB a demanda de João Silva.',
      ['João Silva', 'CAMBLU', 'Coordenação DCE', 'Reitoria'],
    );
    expect(institutional).toContain('CAMBLU');
    expect(institutional).toContain('Coordenação');
    expect(institutional).toContain('DCE');
    expect(institutional).toContain('Reitoria');
    expect(institutional).toContain('FURB');
    expect(institutional).not.toContain('João Silva');
    expect(institutional).toContain('[REDACTED]');
  });
});
