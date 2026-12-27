#!/usr/bin/env node
/**
 * Migra dados estáticos/pouco editados para o Firebase Storage com backup automático:
 *  1. Sobe os 35 brasões de public/ligas/*.webp para gs://<bucket>/public/ligas/<id>.webp
 *  2. Grava o catálogo completo de Ligas Acadêmicas em gs://<bucket>/catalog/ligas.json (+ backup)
 *  3. Arquiva gestões passadas do Firestore em gs://<bucket>/catalog/gestoes-archive.json (+ backup),
 *     mantendo APENAS a gestão mais recente no Firestore
 *  4. Sincroniza currentBalanceCents de transparencyMeta/config -> transparencyMeta/public
 *
 * Uso:
 *   node scripts/migrate-catalog-to-storage.mjs [--dry-run]
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const bucketName = process.env.STORAGE_BUCKET || 'camblu.firebasestorage.app';
const isDryRun = process.argv.includes('--dry-run');

const require = createRequire(path.join(projectRoot, 'functions', 'package.json'));
const { applicationDefault, getApps, initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');

const LIGAS_CATALOG_PATH = 'catalog/ligas.json';
const GESTOES_ARCHIVE_PATH = 'catalog/gestoes-archive.json';

function parseSeedLigas() {
  const src = readFileSync(path.join(projectRoot, 'src', 'data', 'ligas.ts'), 'utf8');
  const match = src.match(/export const LIGAS_SEED:\s*LigaAcademica\[\]\s*=\s*(\[[\s\S]*?\]);/);
  if (!match) throw new Error('Não foi possível localizar LIGAS_SEED em src/data/ligas.ts');
  // Avalia apenas o literal do array de seed local do repositório
  // eslint-disable-next-line no-new-func
  return new Function(`return (${match[1]});`)();
}

function extractTermTimestamp(term) {
  if (term.createdAt) {
    const parsed = Date.parse(term.createdAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  const m = String(term.id || '').match(/^gestao-\d{4}-([a-z0-9]+)$/i);
  if (m?.[1]) {
    const decoded = Number.parseInt(m[1], 36);
    if (Number.isFinite(decoded)) return decoded;
  }
  return 0;
}

function sortGestoesDesc(terms) {
  return [...terms].sort((a, b) => {
    if (b.year !== a.year) return b.year - a.year;
    const diff = extractTermTimestamp(b) - extractTermTimestamp(a);
    if (diff !== 0) return diff;
    return String(b.id).localeCompare(String(a.id));
  });
}

async function readExistingEnvelope(bucket, objectPath) {
  try {
    const [bytes] = await bucket.file(objectPath).download();
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (Array.isArray(parsed.items)) return parsed;
    return null;
  } catch (err) {
    if (err?.code === 404 || err?.code === '404') return null;
    throw err;
  }
}

async function saveCatalogWithBackup(bucket, objectPath, backupPrefix, items) {
  const prev = await readExistingEnvelope(bucket, objectPath);
  const nowIso = new Date().toISOString();
  const safeStamp = nowIso.replace(/[:.]/g, '-');

  if (prev && Array.isArray(prev.items) && prev.items.length > 0) {
    const backupPath = `${backupPrefix}/${safeStamp}-v${prev.version || 1}.json`;
    if (!isDryRun) {
      await bucket.file(backupPath).save(JSON.stringify(prev, null, 2), {
        resumable: false,
        contentType: 'application/json; charset=utf-8',
        metadata: { cacheControl: 'private, max-age=31536000' },
      });
    }
    console.log(`  ↺ Backup salvo em gs://${bucketName}/${backupPath}`);
  }

  const envelope = {
    schemaVersion: 1,
    version: (prev?.version || 0) + 1,
    updatedAt: nowIso,
    updatedBy: 'scripts/migrate-catalog-to-storage.mjs',
    count: items.length,
    items,
  };

  if (!isDryRun) {
    await bucket.file(objectPath).save(JSON.stringify(envelope, null, 2), {
      resumable: false,
      contentType: 'application/json; charset=utf-8',
      metadata: { cacheControl: 'public, max-age=60, stale-while-revalidate=300' },
    });
  }
  return envelope;
}

if (getApps().length === 0) {
  initializeApp({
    credential: applicationDefault(),
    projectId: 'camblu',
    storageBucket: bucketName,
  });
}

const db = getFirestore();
const bucket = getStorage().bucket(bucketName);

console.log(isDryRun ? '=== DRY-RUN (nenhuma gravação será feita) ===' : '=== Iniciando migração para Firebase Storage ===');

// 1 & 2. Ligas + logos no Storage
const seedLigas = parseSeedLigas();
const firestoreLigasSnap = await db.collection('ligas').get();
const firestoreById = new Map(firestoreLigasSnap.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));

const finalLigas = [];
for (const seed of seedLigas) {
  const fsDoc = firestoreById.get(seed.id) || {};
  const localLogoPath = path.join(projectRoot, 'public', 'ligas', `${seed.id}.webp`);
  let logoUrl = `/ligas/${seed.id}.webp`;

  if (existsSync(localLogoPath)) {
    const destPath = `public/ligas/${seed.id}.webp`;
    const token = randomUUID();
    if (!isDryRun) {
      const bytes = readFileSync(localLogoPath);
      await bucket.file(destPath).save(bytes, {
        resumable: false,
        contentType: 'image/webp',
        metadata: {
          cacheControl: 'public, max-age=31536000',
          metadata: {
            firebaseStorageDownloadTokens: token,
          },
        },
      });
    }
    logoUrl = `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encodeURIComponent(destPath)}?alt=media&token=${token}`;
  }

  finalLigas.push({
    ...seed,
    ...fsDoc,
    id: seed.id,
    acronym: fsDoc.acronym || seed.acronym,
    name: fsDoc.name || seed.name,
    area: fsDoc.area || seed.area,
    instagramHandle: fsDoc.instagramHandle || seed.instagramHandle,
    instagramUrl: fsDoc.instagramUrl || seed.instagramUrl,
    shape: fsDoc.shape || seed.shape,
    logoUrl,
  });
}

// Preserva eventuais ligas extras cadastradas no Firestore que não estejam no seed
for (const [id, fsDoc] of firestoreById.entries()) {
  if (!finalLigas.some((l) => l.id === id)) {
    finalLigas.push(fsDoc);
  }
}
finalLigas.sort((a, b) => String(a.acronym).localeCompare(String(b.acronym), 'pt-BR'));

const ligasEnv = await saveCatalogWithBackup(bucket, LIGAS_CATALOG_PATH, 'catalog-backups/ligas', finalLigas);
console.log(`✓ ${ligasEnv.count} ligas gravadas em gs://${bucketName}/${LIGAS_CATALOG_PATH} (v${ligasEnv.version})`);

// 3. Arquivar gestões passadas mantendo apenas a mais recente no Firestore
const gestoesSnap = await db.collection('gestoes').get();
const firestoreGestoes = sortGestoesDesc(gestoesSnap.docs.map((d) => ({ id: d.id, ...d.data() })));

if (firestoreGestoes.length > 1) {
  const [latestGestao, ...pastGestoes] = firestoreGestoes;
  const existingArchive = await readExistingEnvelope(bucket, GESTOES_ARCHIVE_PATH);
  const archiveById = new Map();
  for (const item of existingArchive?.items || []) {
    archiveById.set(item.id, item);
  }
  for (const past of pastGestoes) {
    archiveById.set(past.id, past);
  }
  archiveById.delete(latestGestao.id);

  const archiveItems = sortGestoesDesc(Array.from(archiveById.values()));
  const gestoesEnv = await saveCatalogWithBackup(
    bucket,
    GESTOES_ARCHIVE_PATH,
    'catalog-backups/gestoes-archive',
    archiveItems,
  );
  console.log(
    `✓ ${gestoesEnv.count} gestão(ões) passada(s) arquivada(s) em gs://${bucketName}/${GESTOES_ARCHIVE_PATH} (mantida no Firestore: ${latestGestao.id})`,
  );

  if (!isDryRun) {
    // Verifica leitura no Storage antes de remover do Firestore
    const verified = await readExistingEnvelope(bucket, GESTOES_ARCHIVE_PATH);
    if (!verified || verified.items.length < pastGestoes.length) {
      throw new Error('Falha na verificação pós-escrita de gestoes-archive.json; Firestore preservado.');
    }
    const batch = db.batch();
    for (const past of pastGestoes) {
      batch.delete(db.collection('gestoes').doc(past.id));
    }
    await batch.commit();
    console.log(`✓ Removidos do Firestore apenas os documentos arquivados: ${pastGestoes.map((p) => p.id).join(', ')}`);
  }
} else {
  console.log(`ℹ Apenas ${firestoreGestoes.length} gestão no Firestore (${firestoreGestoes[0]?.id || 'nenhuma'}); nada a arquivar.`);
}

// 4. Sincronizar saldo público (transparencyMeta/config -> transparencyMeta/public)
const configSnap = await db.collection('transparencyMeta').doc('config').get();
if (configSnap.exists) {
  const cfg = configSnap.data() || {};
  if (typeof cfg.currentBalanceCents === 'number' && Number.isFinite(cfg.currentBalanceCents)) {
    const rounded = Math.round(cfg.currentBalanceCents);
    if (!isDryRun) {
      await db.collection('transparencyMeta').doc('public').set(
        {
          currentBalanceCents: rounded,
          ...(typeof cfg.updatedAt === 'string' ? { updatedAt: cfg.updatedAt } : {}),
        },
        { merge: true },
      );
    }
    console.log(`✓ Saldo atual sincronizado para transparencyMeta/public: R$ ${(rounded / 100).toFixed(2)}`);
  } else {
    console.log('ℹ transparencyMeta/config não possui currentBalanceCents numérico.');
  }
} else {
  console.log('ℹ transparencyMeta/config não encontrado.');
}

console.log('Concluído!');
