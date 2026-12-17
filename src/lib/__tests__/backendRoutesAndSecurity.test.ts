import http from 'node:http';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const express: any = require('../../../functions/node_modules/express');
import { createGovernanceRouter } from '../../../functions/src/governance';
import { createMinutesRouter } from '../../../functions/src/minutesRoutes';
import {
  buildServerPublicDiaryEntry,
  sanitizeDemandForClient,
  type ServerDemandDoc,
} from '../../../functions/src/demands';
import {
  aggregateShopItemQuantities,
  createMulherUnlockToken,
  generateEventCertificateCode,
  hashPinScryptServer,
  installAsyncErrorWrapper,
  maskCpfServer,
  verifyMulherUnlockToken,
  verifyPinHashServer,
} from '../../../functions/src/securityHelpers';

function makeMockFirestore(initialCollections: Record<string, Record<string, Record<string, unknown>>> = {}) {
  const store = new Map<string, Map<string, Record<string, unknown>>>();
  for (const [col, docs] of Object.entries(initialCollections)) {
    const colMap = new Map<string, Record<string, unknown>>();
    for (const [id, data] of Object.entries(docs)) {
      colMap.set(id, { ...data });
    }
    store.set(col, colMap);
  }

  const ensureCol = (colName: string) => {
    let m = store.get(colName);
    if (!m) {
      m = new Map();
      store.set(colName, m);
    }
    return m;
  };

  const makeDocRef = (colName: string, docId: string) => ({
    id: docId,
    async get() {
      const data = ensureCol(colName).get(docId);
      return {
        id: docId,
        exists: Boolean(data),
        ref: makeDocRef(colName, docId),
        data: () => (data ? { ...data } : undefined),
      };
    },
    async set(data: Record<string, unknown>, opts?: { merge?: boolean }) {
      const col = ensureCol(colName);
      const clean = Object.fromEntries(
        Object.entries(data).filter(([, v]) => !(v && typeof v === 'object' && v.constructor?.name === 'DeleteTransform')),
      );
      if (opts?.merge && col.has(docId)) {
        col.set(docId, { ...col.get(docId), ...clean });
      } else {
        col.set(docId, { ...clean });
      }
    },
    async delete() {
      ensureCol(colName).delete(docId);
    },
  });

  const makeQuery = (colName: string, filters: Array<{ field: string; op: string; val: unknown }> = [], lim?: number) => ({
    where(field: string, op: string, val: unknown) {
      return makeQuery(colName, [...filters, { field, op, val }], lim);
    },
    limit(n: number) {
      return makeQuery(colName, filters, n);
    },
    async get() {
      const col = ensureCol(colName);
      let entries = Array.from(col.entries()).filter(([, d]) =>
        filters.every((f) => (f.op === '==' ? d[f.field] === f.val : true)),
      );
      if (typeof lim === 'number') entries = entries.slice(0, lim);
      const docs = entries.map(([id, d]) => ({
        id,
        exists: true,
        ref: makeDocRef(colName, id),
        data: () => ({ ...d }),
      }));
      return {
        empty: docs.length === 0,
        size: docs.length,
        docs,
      };
    },
  });

  return {
    collection(colName: string) {
      return {
        doc: (docId: string) => makeDocRef(colName, docId),
        where: (field: string, op: string, val: unknown) => makeQuery(colName, [{ field, op, val }]),
        async get() {
          return makeQuery(colName).get();
        },
      };
    },
    batch() {
      const ops: Array<() => Promise<void>> = [];
      return {
        set(ref: { set: (d: Record<string, unknown>, o?: { merge?: boolean }) => Promise<void> }, data: Record<string, unknown>, opts?: { merge?: boolean }) {
          ops.push(() => ref.set(data, opts));
        },
        async commit() {
          for (const op of ops) await op();
        },
      };
    },
    _dump(colName: string) {
      return Object.fromEntries(ensureCol(colName).entries());
    },
  };
}

async function withExpressServer<T>(
  app: http.RequestListener,
  run: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

describe('Helpers de segurança e transações no backend', () => {
  it('agrega corretamente itens duplicados da Lojinha para transação Stripe sem intercalar leituras/escritas', () => {
    const agg = aggregateShopItemQuantities([
      { productId: 'prod-1', size: 'M', quantity: 2 },
      { productId: 'prod-1', size: 'M', quantity: 3 },
      { productId: 'prod-1', size: 'G', quantity: 1 },
      { productId: 'prod-2', size: 'U', quantity: 2 },
    ]);
    expect(agg).toEqual([
      { productId: 'prod-1', size: 'M', quantity: 5 },
      { productId: 'prod-1', size: 'G', quantity: 1 },
      { productId: 'prod-2', size: 'U', quantity: 2 },
    ]);
  });

  it('mascara CPF público e gera códigos únicos de certificado de alta entropia', () => {
    expect(maskCpfServer('529.982.247-25')).toBe('***.982.247-**');
    expect(maskCpfServer('')).toBe('');
    const code1 = generateEventCertificateCode(2026);
    const code2 = generateEventCertificateCode(2026);
    expect(code1).toMatch(/^CAMBLU-2026-[0-9A-F]{8}$/);
    expect(code1).not.toBe(code2);
  });

  it('valida hash scrypt de PIN e token HMAC do CAMBLU Mulher', () => {
    const hash = hashPinScryptServer('246810');
    expect(verifyPinHashServer('246810', hash)).toEqual({ valid: true, needsUpgrade: false });
    expect(verifyPinHashServer('000000', hash)).toEqual({ valid: false, needsUpgrade: false });

    const token = createMulherUnlockToken('uid-abc', '0123456789abcdef0123456789abcdef', 1_000_000, 60_000);
    expect(verifyMulherUnlockToken(token, 'uid-abc', '0123456789abcdef0123456789abcdef', 1_010_000)).toBe(true);
    expect(verifyMulherUnlockToken(token, 'uid-other', '0123456789abcdef0123456789abcdef', 1_010_000)).toBe(false);
    expect(verifyMulherUnlockToken(token, 'uid-abc', '0123456789abcdef0123456789abcdef', 2_000_000)).toBe(false);
  });

  it('installAsyncErrorWrapper captura rejeições assíncronas no Express 4 e envia ao middleware de erro', async () => {
    const app = installAsyncErrorWrapper(express());
    app.get('/boom', async () => {
      throw new Error('Falha assíncrona controlada');
    });
    app.use((err: unknown, _req: unknown, res: { status: (c: number) => { json: (b: unknown) => void } }, _next: unknown) => {
      res.status(500).json({ error: (err as Error).message });
    });

    await withExpressServer(app, async (baseUrl) => {
      const resp = await fetch(`${baseUrl}/boom`);
      expect(resp.status).toBe(500);
      expect(await resp.json()).toEqual({ error: 'Falha assíncrona controlada' });
    });
  });
});

describe('Rotas HTTP Express de Governança e Atas (/api)', () => {
  it('provisiona acesso padrão /back no sync-claims para membro da última gestão e respeita revogação prévia', async () => {
    const mockDb = makeMockFirestore({
      gestoes: {
        'gestao-2025-old': {
          id: 'gestao-2025-old',
          year: 2025,
          members: [{ id: 'gm-old', name: 'Antiga Diretora', cargo: 'Presidência' }],
        },
        'gestao-2026-new': {
          id: 'gestao-2026-new',
          year: 2026,
          members: [
            { id: 'gm-1', name: 'Nova Diretora', cargo: 'Tesouraria' },
            { id: 'gm-2', name: 'Diretor Revogado', cargo: 'Eventos' },
          ],
        },
      },
      gestaoPrivateMeta: {
        'gestao-2026-new': {
          membersMeta: {
            'gm-1': { email: 'nova@gmail.com' },
            'gm-2': { email: 'revogado@gmail.com' },
          },
        },
      },
      boardDirectors: {
        'revogado@gmail.com': {
          email: 'revogado@gmail.com',
          name: 'Diretor Revogado',
          active: false,
          cambluMulherAccess: false,
        },
      },
    });

    const claimsAssigned: Array<{ uid: string; claims: Record<string, unknown> }> = [];
    const mockAuth = {
      async getUserByEmail(email: string) {
        return { uid: `uid-${email}`, customClaims: {} };
      },
      async setCustomUserClaims(uid: string, claims: Record<string, unknown>) {
        claimsAssigned.push({ uid, claims });
      },
      async revokeRefreshTokens() {
        return undefined;
      },
    };

    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createGovernanceRouter({
        db: mockDb as unknown as Parameters<typeof createGovernanceRouter>[0]['db'],
        authAdmin: mockAuth as unknown as Parameters<typeof createGovernanceRouter>[0]['authAdmin'],
        enforceRateLimit: async () => true,
        verifyBearerToken: async (req) => {
          const auth = req.headers.authorization || '';
          const email = auth.replace('Bearer ', '').trim();
          return email
            ? ({ uid: `uid-${email}`, email, email_verified: true, name: email } as never)
            : null;
        },
      }),
    );

    await withExpressServer(app, async (baseUrl) => {
      // Membro da última gestão sem doc em boardDirectors -> acesso ligado por padrão
      const resNew = await fetch(`${baseUrl}/api/auth/sync-claims`, {
        method: 'POST',
        headers: { Authorization: 'Bearer nova@gmail.com' },
      });
      expect(resNew.status).toBe(200);
      const bodyNew = (await resNew.json()) as { isAdmin: boolean; canAccessCambluMulher: boolean; claimsUpdated: boolean };
      expect(bodyNew.isAdmin).toBe(true);
      expect(bodyNew.canAccessCambluMulher).toBe(false);
      expect(bodyNew.claimsUpdated).toBe(true);
      expect(mockDb._dump('boardDirectors')['nova@gmail.com']?.active).toBe(true);

      // Membro explicitamente revogado (active: false) continua bloqueado
      const resRevoked = await fetch(`${baseUrl}/api/auth/sync-claims`, {
        method: 'POST',
        headers: { Authorization: 'Bearer revogado@gmail.com' },
      });
      expect(resRevoked.status).toBe(200);
      const bodyRevoked = (await resRevoked.json()) as { isAdmin: boolean };
      expect(bodyRevoked.isAdmin).toBe(false);
    });
  });

  it('emite certificados de gestão em lote e dispara e-mails em chunks limitados via /minutes/issue-certificates', async () => {
    const mockDb = makeMockFirestore({
      users: {
        'u-1': { uid: 'u-1', email: 'membro1@furb.br', cpf: '52998224725' },
      },
    });
    const sentEmails: string[] = [];

    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createMinutesRouter({
        db: mockDb as unknown as Parameters<typeof createMinutesRouter>[0]['db'],
        authAdmin: {
          getUserByEmail: async () => {
            throw { code: 'auth/user-not-found' };
          },
        } as unknown as Parameters<typeof createMinutesRouter>[0]['authAdmin'],
        verifyBearerToken: async () =>
          ({ uid: 'admin-1', email: 'camblufurb@gmail.com', email_verified: true } as never),
        enforceRateLimit: async () => true,
        getServerGeminiAuth: () => 'fake-key',
        sendNotificationEmail: async ({ to }) => {
          sentEmails.push(String(to));
          return true;
        },
      }),
    );

    await withExpressServer(app, async (baseUrl) => {
      const recipients = Array.from({ length: 7 }, (_, i) => ({
        memberId: `gm-${i + 1}`,
        name: `Membro ${i + 1}`,
        cargo: 'Diretoria',
        email: i === 0 ? 'membro1@furb.br' : `membro${i + 1}@furb.br`,
        presentCount: 5,
        totalMeetings: 5,
        totalHours: 10,
      }));

      const resp = await fetch(`${baseUrl}/api/minutes/issue-certificates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gestaoId: 'gestao-2026',
          gestaoName: 'Gestão Teste',
          gestaoYear: 2026,
          hoursPerMeeting: 2,
          recipients,
        }),
      });
      expect(resp.status).toBe(200);
      const data = (await resp.json()) as { issuedCount: number; emailsDispatched: number };
      expect(data.issuedCount).toBe(7);
      expect(data.emailsDispatched).toBe(7);
      expect(sentEmails).toHaveLength(7);
    });
  });

  it('POST /api/minutes/signature-bytes valida permissão admin, previne path traversal e retorna PNG da assinatura', async () => {
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let callerIsAdmin = true;

    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createMinutesRouter({
        db: {
          collection: () => ({
            doc: () => ({
              get: async () => ({ exists: false, data: () => ({}) }),
            }),
          }),
        } as unknown as Parameters<typeof createMinutesRouter>[0]['db'],
        authAdmin: {} as unknown as Parameters<typeof createMinutesRouter>[0]['authAdmin'],
        verifyBearerToken: async () =>
          callerIsAdmin
            ? ({ uid: 'admin-1', email: 'camblufurb@gmail.com', email_verified: true } as never)
            : ({ uid: 'user-1', email: 'aluno@furb.br', email_verified: true } as never),
        enforceRateLimit: async () => true,
        getServerGeminiAuth: () => 'fake-key',
        downloadStorageFile: async (storagePath) => {
          if (storagePath === 'admin/gestao-signatures/gestao-2027/gm-1.png') {
            return fakePng;
          }
          return null;
        },
      }),
    );

    await withExpressServer(app, async (baseUrl) => {
      const okByPath = await fetch(`${baseUrl}/api/minutes/signature-bytes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ storagePath: 'admin/gestao-signatures/gestao-2027/gm-1.png' }),
      });
      expect(okByPath.status).toBe(200);
      expect(okByPath.headers.get('content-type')).toContain('image/png');
      const buf = new Uint8Array(await okByPath.arrayBuffer());
      expect(Array.from(buf)).toEqual(Array.from(fakePng));

      const okByUrl = await fetch(`${baseUrl}/api/minutes/signature-bytes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signatureUrl:
            'https://firebasestorage.googleapis.com/v0/b/camblu.firebasestorage.app/o/admin%2Fgestao-signatures%2Fgestao-2027%2Fgm-1.png?alt=media',
        }),
      });
      expect(okByUrl.status).toBe(200);

      const badTraversal = await fetch(`${baseUrl}/api/minutes/signature-bytes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ storagePath: 'admin/gestao-signatures/../secret/gm-1.png' }),
      });
      expect(badTraversal.status).toBe(400);

      callerIsAdmin = false;
      const forbidden = await fetch(`${baseUrl}/api/minutes/signature-bytes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ storagePath: 'admin/gestao-signatures/gestao-2027/gm-1.png' }),
      });
      expect(forbidden.status).toBe(403);
    });
  });

  it('sanitizeDemandForClient redige nomes/identificações em processos unificados para solicitantes mantendo conteúdo legível (Proteção 1)', () => {
    const unifiedDoc: ServerDemandDoc = {
      id: 'dem-unified',
      protocolNumber: 'CAMBLU-2026-0900',
      accessKey: 'ABCD-1234-EFGH',
      topic: 'Demanda de turma',
      subject: 'Choque de horário — relato de Maria Silva',
      status: 'em_analise',
      trackingMode: 'account',
      ownerUid: 'uid-maria',
      participantUids: ['uid-maria', 'uid-joao'],
      participantEmails: ['maria@furb.br', 'joao@furb.br'],
      mergedProtocols: ['CAMBLU-2026-0901'],
      mergedSourceIds: ['dem-src-1'],
      senderName: 'Maria Silva',
      senderEmail: 'maria@furb.br',
      turma: 'MED 2026',
      anonymous: false,
      confidential: false,
      userAllowsPublic: false,
      isPublic: false,
      message: 'Contato: maria@furb.br ou (47) 99999-8888 sobre aulas de Semiologia.',
      events: [
        {
          id: 'ev-1',
          sequence: 1,
          type: 'abertura',
          authorRole: 'solicitante',
          authorLabel: 'Maria Silva',
          title: 'Abertura — Maria Silva',
          message: 'Precisamos ajustar o laboratório.',
          createdAt: '2026-12-10T10:00:00.000Z',
        },
        {
          id: 'ev-2',
          sequence: 2,
          type: 'atualizacao',
          authorRole: 'diretoria',
          authorLabel: 'Diretoria CAMBLU',
          title: 'Encaminhado à coordenação',
          message: 'Pauta em análise com o colegiado.',
          createdAt: '2026-12-11T10:00:00.000Z',
        },
      ],
      pendingRequestCount: 0,
      revisionCount: 0,
      dispatchedEmail: false,
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-11T10:00:00.000Z',
    };

    const forRequester = sanitizeDemandForClient(unifiedDoc, 'requester');
    expect(forRequester.sharedWithViewer).toBe(true);
    expect(forRequester.ownerUid).toBeNull();
    expect(forRequester.senderName).toBe('[REDACTED]');
    expect(forRequester.senderEmail).toBeNull();
    expect('participantEmails' in forRequester).toBe(false);
    expect('participantUids' in forRequester).toBe(false);
    expect('accessKey' in forRequester).toBe(false);
    expect(forRequester.message).not.toContain('maria@furb.br');
    expect(forRequester.message).toContain('[REDACTED]');
    expect(forRequester.message).toContain('aulas de Semiologia.');
    expect(forRequester.events[0].authorLabel).toBe('[REDACTED]');
    expect(forRequester.events[0].message).toBe('Precisamos ajustar o laboratório.');
    expect(forRequester.events[1].authorLabel).toBe('Diretoria CAMBLU');

    const forAdmin = sanitizeDemandForClient(unifiedDoc, 'admin');
    expect(forAdmin.accessKey).toBe('ABCD-1234-EFGH');
    expect(forAdmin.senderName).toBe('Maria Silva');
    expect(forAdmin.senderEmail).toBe('maria@furb.br');
    expect(forAdmin.participantUids).toEqual(['uid-maria', 'uid-joao']);
    expect(forAdmin.events[0].authorLabel).toBe('Maria Silva');

    const singleUserDoc: ServerDemandDoc = {
      ...unifiedDoc,
      mergedProtocols: undefined,
      mergedSourceIds: undefined,
      participantUids: ['uid-maria'],
      participantEmails: ['maria@furb.br'],
    };
    const singleForRequester = sanitizeDemandForClient(singleUserDoc, 'requester');
    expect(singleForRequester.events[0].authorLabel).toBe('[REDACTED]');
    expect(singleForRequester.events[1].authorLabel).toBe('Diretoria CAMBLU');
  });

  it('buildServerPublicDiaryEntry inclui autos completos do processo com [REDACTED] em todos os eventos publicados', () => {
    const doc: ServerDemandDoc = {
      id: 'dem-diary-full',
      protocolNumber: 'CAMBLU-2026-0950',
      topic: 'Demanda de turma',
      subject: 'Solicitação de Carlos Alberto',
      status: 'finalizada',
      trackingMode: 'account',
      ownerUid: 'uid-carlos',
      senderName: 'Carlos Alberto',
      senderEmail: 'carlos.alberto@furb.br',
      turma: '64',
      anonymous: false,
      confidential: false,
      userAllowsPublic: true,
      isPublic: true,
      message: 'Carlos Alberto (carlos.alberto@furb.br) pediu ajuste no cronograma.',
      events: [
        {
          id: 'ev-1',
          sequence: 1,
          type: 'abertura',
          authorRole: 'solicitante',
          authorLabel: 'Carlos Alberto',
          title: 'Abertura — Carlos Alberto',
          message: 'Contato: (47) 98888-7777 para confirmar.',
          createdAt: '2026-12-10T10:00:00.000Z',
        },
        {
          id: 'ev-2',
          sequence: 2,
          type: 'finalizacao',
          authorRole: 'diretoria',
          authorLabel: 'Diretoria CAMBLU',
          title: 'Despacho final',
          message: 'Aprovado junto à Coordenação para a Turma 64.',
          createdAt: '2026-12-12T15:00:00.000Z',
        },
      ],
      pendingRequestCount: 0,
      revisionCount: 0,
      dispatchedEmail: false,
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-12T15:00:00.000Z',
      closedAt: '2026-12-12T15:00:00.000Z',
    };

    const diary = buildServerPublicDiaryEntry(doc);
    expect(diary.subject).toBe('Solicitação de [REDACTED]');
    expect(diary.events).toHaveLength(2);
    expect(diary.events?.[0].authorLabel).toBe('[REDACTED]');
    expect(diary.events?.[0].title).toBe('Abertura — [REDACTED]');
    expect(diary.events?.[0].message).toContain('[REDACTED]');
    expect(diary.events?.[0].message).not.toContain('98888-7777');
    expect(diary.events?.[1].authorLabel).toBe('Diretoria CAMBLU');
    expect(diary.events?.[1].message).toContain('Coordenação');
  });
});
