import http from 'node:http';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { createProfileRouter } from '../../../functions/src/profileRoutes';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const express: any = require('../../../functions/node_modules/express');

function makeMockDb(initial: Record<string, Record<string, Record<string, unknown>>> = {}) {
  const store = new Map<string, Map<string, Record<string, unknown>>>();
  for (const [col, docs] of Object.entries(initial)) {
    const m = new Map<string, Record<string, unknown>>();
    for (const [id, data] of Object.entries(docs)) {
      m.set(id, { ...data });
    }
    store.set(col, m);
  }
  const ensure = (col: string) => {
    let m = store.get(col);
    if (!m) {
      m = new Map();
      store.set(col, m);
    }
    return m;
  };
  const stripDelete = (obj: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(obj).filter(([, v]) => !(v && typeof v === 'object' && v.constructor?.name === 'DeleteTransform')),
    );
  const makeRef = (col: string, id: string) => ({
    id,
    async get() {
      const data = ensure(col).get(id);
      return { id, exists: Boolean(data), ref: makeRef(col, id), data: () => (data ? { ...data } : undefined) };
    },
    async set(data: Record<string, unknown>, opts?: { merge?: boolean }) {
      const m = ensure(col);
      const clean = stripDelete(data);
      m.set(id, opts?.merge && m.has(id) ? { ...m.get(id), ...clean } : { ...clean });
    },
    async update(data: Record<string, unknown>) {
      const m = ensure(col);
      const prev = m.get(id) || {};
      const next = { ...prev };
      for (const [k, v] of Object.entries(data)) {
        if (v && typeof v === 'object' && v.constructor?.name === 'DeleteTransform') {
          delete next[k];
        } else {
          next[k] = v;
        }
      }
      m.set(id, next);
    },
    async delete() {
      ensure(col).delete(id);
    },
  });
  const makeQuery = (col: string, filters: Array<{ field: string; op: string; val: unknown }>, lim?: number) => ({
    limit(n: number) {
      return makeQuery(col, filters, n);
    },
    async get() {
      let entries = Array.from(ensure(col).entries()).filter(([, d]) =>
        filters.every((f) => (f.op === '==' ? d[f.field] === f.val : false)),
      );
      if (typeof lim === 'number') entries = entries.slice(0, lim);
      const docs = entries.map(([id, d]) => ({
        id,
        exists: true,
        ref: makeRef(col, id),
        data: () => ({ ...d }),
      }));
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  });
  return {
    collection(col: string) {
      return {
        doc: (id: string) => makeRef(col, id),
        where: (field: string, op: string, val: unknown) => makeQuery(col, [{ field, op, val }]),
      };
    },
    async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const tx = {
        get: async (target: { get: () => Promise<unknown> }) => target.get(),
        set: (ref: { set: (d: Record<string, unknown>, o?: { merge?: boolean }) => Promise<void> }, d: Record<string, unknown>, o?: { merge?: boolean }) =>
          void ref.set(d, o),
        update: (ref: { update: (d: Record<string, unknown>) => Promise<void> }, d: Record<string, unknown>) =>
          void ref.update(d),
        delete: (ref: { delete: () => Promise<void> }) => void ref.delete(),
      };
      return fn(tx);
    },
    batch() {
      const ops: Array<() => Promise<void>> = [];
      return {
        set(ref: { set: (d: Record<string, unknown>, o?: { merge?: boolean }) => Promise<void> }, d: Record<string, unknown>, o?: { merge?: boolean }) {
          ops.push(() => ref.set(d, o));
        },
        async commit() {
          for (const op of ops) await op();
        },
      };
    },
    _dump(col: string) {
      return Object.fromEntries(ensure(col).entries());
    },
  };
}

async function withServer<T>(app: http.RequestListener, fn: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

describe('POST /api/profile/save — cadastro incremental em sessões separadas', () => {
  const buildApp = (mockDb: ReturnType<typeof makeMockDb>) => {
    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createProfileRouter({
        db: mockDb as unknown as Parameters<typeof createProfileRouter>[0]['db'],
        verifyBearerToken: async () =>
          ({
            uid: 'u-1',
            email: 'aluna@furb.br',
            email_verified: true,
            name: 'Marina Teste',
          }) as never,
        enforceRateLimit: async () => true,
        isSafeEnrollmentPdfUrl: (url) => (typeof url === 'string' && url.includes('resumo-matricula.pdf') ? url : undefined),
      }),
    );
    return app;
  };

  it('permite salvar apenas CPF (vinculando certificados pendentes), depois telefone, depois turma', async () => {
    const mockDb = makeMockDb({
      users: {
        'u-1': {
          uid: 'u-1',
          name: 'Marina Teste',
          email: 'aluna@furb.br',
          cpf: '',
          phone: '',
          affiliation: 'FURB',
          turma: '',
          enrollmentSummaryUrl: 'https://firebasestorage.googleapis.com/v0/b/camblu.firebasestorage.app/o/enrollment-summaries%2Fu-1%2Fresumo-matricula.pdf?alt=media&token=abc',
          enrollmentVerified: true,
          profileCompleted: false,
        },
      },
      certificates: {
        'cert-sec-1': {
          id: 'cert-sec-1',
          ownerUid: 'pending-cpf:52998224725',
          ownerCpf: '52998224725',
          certificateKind: 'event',
        },
        'cert-gestao-1': {
          id: 'cert-gestao-1',
          ownerUid: 'pending-email:aluna@furb.br',
          ownerEmail: 'aluna@furb.br',
          ownerCpf: '52998224725',
          certificateKind: 'gestao',
        },
      },
    });

    await withServer(buildApp(mockDb), async (baseUrl) => {
      // Sessão 1: apenas CPF — deve reservar cpfIndex, vincular certificado e preservar enrollmentVerified
      const r1 = await fetch(`${baseUrl}/api/profile/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cpf: '52998224725' }),
      });
      expect(r1.status).toBe(200);
      const b1 = (await r1.json()) as {
        ok: boolean;
        claimedCertificatesCount: number;
        missingFields: string[];
        profile: { cpf: string; profileCompleted: boolean; enrollmentVerified: boolean };
      };
      expect(b1.ok).toBe(true);
      expect(b1.profile.cpf).toBe('52998224725');
      expect(b1.profile.profileCompleted).toBe(false);
      expect(b1.profile.enrollmentVerified).toBe(true);
      expect(b1.claimedCertificatesCount).toBe(1);
      expect(b1.missingFields).toEqual(['WhatsApp', 'turma']);
      expect(mockDb._dump('cpfIndex')['52998224725']?.uid).toBe('u-1');
      expect(mockDb._dump('certificates')['cert-sec-1']?.ownerUid).toBe('u-1');

      // Sessão 2: apenas telefone — deve preservar CPF já salvo
      const r2 = await fetch(`${baseUrl}/api/profile/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '47999887766' }),
      });
      expect(r2.status).toBe(200);
      const b2 = (await r2.json()) as {
        missingFields: string[];
        profile: { cpf: string; phone: string; profileCompleted: boolean };
      };
      expect(b2.profile.cpf).toBe('52998224725');
      expect(b2.profile.phone).toBe('47999887766');
      expect(b2.profile.profileCompleted).toBe(false);
      expect(b2.missingFields).toEqual(['turma']);

      // Sessão 3: apenas turma — agora conclui cadastro!
      const r3 = await fetch(`${baseUrl}/api/profile/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ turma: '63' }),
      });
      expect(r3.status).toBe(200);
      const b3 = (await r3.json()) as {
        missingFields: string[];
        profile: { cpf: string; phone: string; turma: string; profileCompleted: boolean };
      };
      expect(b3.profile.profileCompleted).toBe(true);
      expect(b3.missingFields).toEqual([]);
      expect(b3.profile.turma).toBe('63');

      // Trocar um CPF já salvo por outro deve resetar enrollmentVerified
      const r4 = await fetch(`${baseUrl}/api/profile/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cpf: '39053344705' }),
      });
      expect(r4.status).toBe(200);
      const b4 = (await r4.json()) as {
        profile: { cpf: string; enrollmentVerified: boolean };
      };
      expect(b4.profile.cpf).toBe('39053344705');
      expect(b4.profile.enrollmentVerified).toBe(false);
    });
  });

  it('rejeita CPF/WhatsApp inválidos quando preenchidos e não apaga ownerCpf de gestão ao salvar sem CPF', async () => {
    const mockDb = makeMockDb({
      users: {
        'u-1': {
          uid: 'u-1',
          name: 'Marina Teste',
          email: 'aluna@furb.br',
          cpf: '',
          phone: '',
          affiliation: 'FURB',
          turma: '',
          profileCompleted: false,
        },
      },
      certificates: {
        'cert-gestao-1': {
          id: 'cert-gestao-1',
          ownerUid: 'pending-email:aluna@furb.br',
          ownerEmail: 'aluna@furb.br',
          ownerCpf: '52998224725',
          certificateKind: 'gestao',
        },
      },
    });

    await withServer(buildApp(mockDb), async (baseUrl) => {
      const badCpf = await fetch(`${baseUrl}/api/profile/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cpf: '11111111111' }),
      });
      expect(badCpf.status).toBe(400);

      const badPhone = await fetch(`${baseUrl}/api/profile/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '1234' }),
      });
      expect(badPhone.status).toBe(400);

      const onlyPhone = await fetch(`${baseUrl}/api/profile/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '47991112233' }),
      });
      expect(onlyPhone.status).toBe(200);
      expect(mockDb._dump('certificates')['cert-gestao-1']?.ownerUid).toBe('u-1');
      expect(mockDb._dump('certificates')['cert-gestao-1']?.ownerCpf).toBe('52998224725');
    });
  });
});
