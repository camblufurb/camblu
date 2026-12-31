import http from 'node:http';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  claimPendingCertificatesByCpf,
  createCertificatesRouter,
  isSafeImportedCertificateStoragePath,
} from '../../../functions/src/certificatesRoutes';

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
  const makeRef = (col: string, id: string) => ({
    id,
    async get() {
      const data = ensure(col).get(id);
      return { id, exists: Boolean(data), ref: makeRef(col, id), data: () => (data ? { ...data } : undefined) };
    },
    async set(data: Record<string, unknown>, opts?: { merge?: boolean }) {
      const m = ensure(col);
      m.set(id, opts?.merge && m.has(id) ? { ...m.get(id), ...data } : { ...data });
    },
  });
  return {
    collection(col: string) {
      return {
        doc: (id: string) => makeRef(col, id),
        where: (field: string, op: string, val: unknown) => ({
          async get() {
            const entries = Array.from(ensure(col).entries()).filter(([, d]) =>
              op === '==' ? d[field] === val : false,
            );
            const docs = entries.map(([id, d]) => ({
              id,
              exists: true,
              ref: makeRef(col, id),
              data: () => ({ ...d }),
            }));
            return { empty: docs.length === 0, size: docs.length, docs };
          },
        }),
      };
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

describe('certificatesRoutes — vínculo por CPF e streaming privado', () => {
  it('valida estritamente caminhos de Storage de certificados importados', () => {
    expect(isSafeImportedCertificateStoragePath('imported-certificates/evt-xxiii-secimed/cert-1.pdf')).toBe(
      'imported-certificates/evt-xxiii-secimed/cert-1.pdf',
    );
    expect(isSafeImportedCertificateStoragePath('imported-certificates/evt-xxiii-secimed/cert-1.webp')).toBe(
      'imported-certificates/evt-xxiii-secimed/cert-1.webp',
    );
    expect(isSafeImportedCertificateStoragePath('imported-certificates/../secret/cert-1.pdf')).toBeNull();
    expect(isSafeImportedCertificateStoragePath('public/certificates/cert-1.pdf')).toBeNull();
    expect(isSafeImportedCertificateStoragePath('imported-certificates/evt-1/file.svg')).toBeNull();
  });

  it('vincula apenas certificados pendentes por CPF sem tocar em gestão ou contas já reivindicadas', async () => {
    const mockDb = makeMockDb({
      certificates: {
        'c-pending': {
          ownerUid: 'pending-cpf:52998224725',
          ownerCpf: '52998224725',
          certificateKind: 'event',
        },
        'c-empty-uid': {
          ownerUid: '',
          ownerCpf: '52998224725',
          certificateKind: 'event',
        },
        'c-other-user': {
          ownerUid: 'uid-existing-owner',
          ownerCpf: '52998224725',
          certificateKind: 'event',
        },
        'c-gestao': {
          ownerUid: 'pending-email:diretor@furb.br',
          ownerEmail: 'diretor@furb.br',
          ownerCpf: '52998224725',
          certificateKind: 'gestao',
        },
      },
    });

    const result = await claimPendingCertificatesByCpf({
      db: mockDb as unknown as Parameters<typeof claimPendingCertificatesByCpf>[0]['db'],
      uid: 'uid-marina',
      cleanCpf: '52998224725',
      safeEmail: 'marina@furb.br',
    });

    expect(result.claimedCount).toBe(2);
    const dumped = mockDb._dump('certificates');
    expect(dumped['c-pending']?.ownerUid).toBe('uid-marina');
    expect(dumped['c-empty-uid']?.ownerUid).toBe('uid-marina');
    expect(dumped['c-other-user']?.ownerUid).toBe('uid-existing-owner');
    expect(dumped['c-gestao']?.ownerUid).toBe('pending-email:diretor@furb.br');
  });

  it('protege PDF/prévia contra acesso sem login ou de terceiros e libera para titular/admin', async () => {
    const fakePdf = Buffer.from('%PDF-1.4\nfake');
    const fakeWebp = Buffer.from('RIFFfakeWEBP');

    const mockDb = makeMockDb({
      users: {
        'uid-owner': { uid: 'uid-owner', cpf: '52998224725' },
        'uid-stranger': { uid: 'uid-stranger', cpf: '39053344705' },
      },
      certificates: {
        'cert-sec-1': {
          id: 'cert-sec-1',
          code: 'CAMBLU-2026-SEC23-1234ABCD',
          ownerUid: 'pending-cpf:52998224725',
          ownerCpf: '52998224725',
          certificateKind: 'event',
          pdfStoragePath: 'imported-certificates/evt-xxiii-secimed/cert-sec-1.pdf',
          previewStoragePath: 'imported-certificates/evt-xxiii-secimed/cert-sec-1.webp',
        },
      },
    });

    const mockStorage = {
      bucket: () => ({
        file: (storagePath: string) => ({
          exists: async () => [
            storagePath === 'imported-certificates/evt-xxiii-secimed/cert-sec-1.pdf' ||
              storagePath === 'imported-certificates/evt-xxiii-secimed/cert-sec-1.webp',
          ],
          download: async () => [storagePath.endsWith('.pdf') ? fakePdf : fakeWebp],
        }),
      }),
    };

    let activeToken: { uid: string; email: string; email_verified: boolean } | null = null;
    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createCertificatesRouter({
        db: mockDb as unknown as Parameters<typeof createCertificatesRouter>[0]['db'],
        storageAdmin: mockStorage as unknown as Parameters<typeof createCertificatesRouter>[0]['storageAdmin'],
        storageBucket: 'camblu.firebasestorage.app',
        verifyBearerToken: async () => activeToken as never,
        enforceRateLimit: async () => true,
      }),
    );

    await withServer(app, async (baseUrl) => {
      // Sem login -> 401
      const unauth = await fetch(`${baseUrl}/api/certificates/cert-sec-1/pdf`);
      expect(unauth.status).toBe(401);

      // Terceiro -> 403
      activeToken = { uid: 'uid-stranger', email: 'other@furb.br', email_verified: true };
      const forbidden = await fetch(`${baseUrl}/api/certificates/cert-sec-1/pdf`);
      expect(forbidden.status).toBe(403);

      // Titular com CPF correspondente (mesmo antes do claim) -> 200 PDF + 200 WebP
      activeToken = { uid: 'uid-owner', email: 'marina@furb.br', email_verified: true };
      const ownerPdf = await fetch(`${baseUrl}/api/certificates/cert-sec-1/pdf`);
      expect(ownerPdf.status).toBe(200);
      expect(ownerPdf.headers.get('content-type')).toContain('application/pdf');
      expect(ownerPdf.headers.get('cache-control')).toContain('no-store');

      const ownerPreview = await fetch(`${baseUrl}/api/certificates/cert-sec-1/preview`);
      expect(ownerPreview.status).toBe(200);
      expect(ownerPreview.headers.get('content-type')).toContain('image/webp');

      // Reivindicação por CPF via endpoint autenticado
      const claimRes = await fetch(`${baseUrl}/api/certificates/claim-by-cpf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(claimRes.status).toBe(200);
      expect(await claimRes.json()).toEqual({ ok: true, claimedCount: 1 });
      expect(mockDb._dump('certificates')['cert-sec-1']?.ownerUid).toBe('uid-owner');

      // Admin também pode ler
      activeToken = { uid: 'uid-admin', email: 'camblufurb@gmail.com', email_verified: true };
      const adminPdf = await fetch(`${baseUrl}/api/certificates/cert-sec-1/pdf`);
      expect(adminPdf.status).toBe(200);
    });
  });
});
