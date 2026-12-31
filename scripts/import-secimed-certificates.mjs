#!/usr/bin/env node
/**
 * Importa certificados recortados (PDF + prévia WebP com QR Code de validação já embutido)
 * para o Firebase Storage privado (`imported-certificates/<eventId>/`) e Firestore (`certificates/`),
 * vinculando automaticamente ao `uid` existente quando o CPF já está cadastrado, ou gravando
 * `pending-cpf:<cpf>` para vínculo automático assim que o usuário criar/completar sua conta.
 *
 * Uso:
 *   node scripts/import-secimed-certificates.mjs --manifest <caminho/manifest.json> [--event-id evt-xxiii-secimed] [--dry-run] [--skip-existing-files]
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const bucketName = process.env.STORAGE_BUCKET || 'camblu.firebasestorage.app';

function readArg(flag, fallback = '') {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return fallback;
}

const manifestArg = readArg('--manifest');
const eventIdArg = readArg('--event-id', 'evt-xxiii-secimed').trim();
const isDryRun = process.argv.includes('--dry-run');
const skipExistingFiles = process.argv.includes('--skip-existing-files');

if (!manifestArg) {
  console.error('Erro: informe --manifest <caminho/manifest.json>.');
  process.exit(1);
}
if (!/^[a-zA-Z0-9_-]{1,80}$/.test(eventIdArg)) {
  console.error('Erro: --event-id inválido (use apenas letras, números, _ e -).');
  process.exit(1);
}

const manifestPath = path.resolve(manifestArg);
if (!existsSync(manifestPath)) {
  console.error(`Erro: manifest não encontrado em ${manifestPath}`);
  process.exit(1);
}

const manifestDir = path.dirname(manifestPath);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const entries = Array.isArray(manifest.certificates) ? manifest.certificates : [];

function digitsOnly(v) {
  return String(v || '').replace(/\D+/g, '');
}

function isValidCpf(raw) {
  const cpf = digitsOnly(raw);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i += 1) sum += Number(cpf[i]) * (10 - i);
  let r = (sum * 10) % 11;
  if (r === 10) r = 0;
  if (r !== Number(cpf[9])) return false;
  sum = 0;
  for (let i = 0; i < 10; i += 1) sum += Number(cpf[i]) * (11 - i);
  r = (sum * 10) % 11;
  if (r === 10) r = 0;
  return r === Number(cpf[10]);
}

function maskCpf(raw) {
  const d = digitsOnly(raw);
  if (d.length !== 11) return 'INVALIDO';
  return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
}

const readyEntries = [];
const skippedEntries = [];
for (const entry of entries) {
  const cpf = digitsOnly(entry.cpf);
  if (entry.skip === true) {
    skippedEntries.push({
      id: entry.id,
      reason: 'Página duplicada ignorada (skip: true).',
    });
    continue;
  }
  if (entry.needsReview === true) {
    skippedEntries.push({
      id: entry.id,
      reason: entry.reviewReason || 'Marcado para revisão manual antes da importação.',
    });
    continue;
  }
  if (!isValidCpf(cpf)) {
    skippedEntries.push({
      id: entry.id,
      reason: `CPF inválido (${maskCpf(cpf)}).`,
    });
    continue;
  }
  const pdfFull = path.resolve(manifestDir, entry.pdfFile);
  if (!existsSync(pdfFull)) {
    skippedEntries.push({ id: entry.id, reason: `PDF ausente: ${entry.pdfFile}` });
    continue;
  }
  const previewFull = entry.previewFile ? path.resolve(manifestDir, entry.previewFile) : null;
  if (previewFull && !existsSync(previewFull)) {
    skippedEntries.push({ id: entry.id, reason: `Prévia ausente: ${entry.previewFile}` });
    continue;
  }
  readyEntries.push({ ...entry, cpf, pdfFull, previewFull });
}

console.log(`Manifest: ${manifestPath}`);
console.log(`Evento alvo: ${eventIdArg} | Prontos: ${readyEntries.length} | Ignorados/Revisão: ${skippedEntries.length}`);
for (const s of skippedEntries) {
  console.log(`  [SKIP] ${s.id}: ${s.reason}`);
}

if (isDryRun) {
  console.log('--dry-run ativo: nenhum upload ou escrita foi realizada no Firebase.');
  process.exit(0);
}

const require = createRequire(path.join(projectRoot, 'functions', 'package.json'));
const { applicationDefault, getApps, initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');

if (getApps().length === 0) {
  initializeApp({
    credential: applicationDefault(),
    projectId: process.env.GCLOUD_PROJECT || 'camblu',
    storageBucket: bucketName,
  });
}

const db = getFirestore();
const bucket = getStorage().bucket(bucketName);

// Carrega mapa CPF -> UID existente (cpfIndex + fallback users)
const cpfToUid = new Map();
const [cpfIndexSnap, usersSnap] = await Promise.all([
  db.collection('cpfIndex').get(),
  db.collection('users').get(),
]);
for (const docSnap of usersSnap.docs) {
  const c = digitsOnly(docSnap.data()?.cpf);
  if (c.length === 11 && !cpfToUid.has(c)) {
    cpfToUid.set(c, docSnap.id);
  }
}
for (const docSnap of cpfIndexSnap.docs) {
  const c = digitsOnly(docSnap.id);
  const uid = docSnap.data()?.uid;
  if (c.length === 11 && typeof uid === 'string' && uid.trim()) {
    cpfToUid.set(c, uid.trim());
  }
}

let linkedNow = 0;
let pendingCpf = 0;
let uploadedFiles = 0;
const nowIso = new Date().toISOString();
const pendingFirestoreWrites = [];

for (let i = 0; i < readyEntries.length; i += 1) {
  const entry = readyEntries[i];
  const certId = String(entry.id).trim();
  const pdfStoragePath = `imported-certificates/${eventIdArg}/${certId}.pdf`;
  const previewStoragePath = entry.previewFull
    ? `imported-certificates/${eventIdArg}/${certId}.webp`
    : undefined;

  const pdfFileRef = bucket.file(pdfStoragePath);
  let uploadPdf = true;
  if (skipExistingFiles) {
    const [exists] = await pdfFileRef.exists();
    uploadPdf = !exists;
  }
  if (uploadPdf) {
    await pdfFileRef.save(readFileSync(entry.pdfFull), {
      resumable: false,
      contentType: 'application/pdf',
      metadata: {
        cacheControl: 'private, no-store',
      },
    });
    uploadedFiles += 1;
  }

  if (entry.previewFull && previewStoragePath) {
    const previewFileRef = bucket.file(previewStoragePath);
    let uploadPreview = true;
    if (skipExistingFiles) {
      const [exists] = await previewFileRef.exists();
      uploadPreview = !exists;
    }
    if (uploadPreview) {
      await previewFileRef.save(readFileSync(entry.previewFull), {
        resumable: false,
        contentType: 'image/webp',
        metadata: {
          cacheControl: 'private, no-store',
        },
      });
      uploadedFiles += 1;
    }
  }

  const matchedUid = cpfToUid.get(entry.cpf);
  if (matchedUid) linkedNow += 1;
  else pendingCpf += 1;

  const docData = {
    id: certId,
    code: String(entry.code).trim(),
    ticketId: `imported-${certId}`,
    eventId: eventIdArg,
    eventTitle: String(entry.eventTitle || manifest.eventTitle || 'XXIII SECIMED — Semana Científica de Medicina FURB'),
    eventDateLabel: String(entry.eventDateLabel || manifest.eventDateLabel || '17 a 21 de agosto de 2026'),
    ownerUid: matchedUid || `pending-cpf:${entry.cpf}`,
    ownerName: String(entry.ownerName || 'Participante').trim(),
    ownerCpf: entry.cpf,
    certificateKind: 'event',
    roleLabel: entry.roleLabel ? String(entry.roleLabel).trim() : undefined,
    workTitle: entry.workTitle ? String(entry.workTitle).trim() : undefined,
    workDoi: entry.workDoi ? String(entry.workDoi).trim() : undefined,
    totalHours: Number(entry.totalHours) || 0,
    issuedAt: String(entry.issuedAt || manifest.issuedAt || nowIso),
    pdfStoragePath,
    previewStoragePath,
    sourceFile: String(entry.sourceFile || ''),
    sourcePage: Number(entry.sourcePage) || 0,
    importedAt: nowIso,
  };

  for (const key of Object.keys(docData)) {
    if (docData[key] === undefined) delete docData[key];
  }

  pendingFirestoreWrites.push({ certId, docData });
  if ((i + 1) % 20 === 0 || i + 1 === readyEntries.length) {
    console.log(`Progresso upload: ${i + 1}/${readyEntries.length}`);
  }
}

for (let i = 0; i < pendingFirestoreWrites.length; i += 400) {
  const chunk = pendingFirestoreWrites.slice(i, i + 400);
  const batch = db.batch();
  for (const item of chunk) {
    batch.set(db.collection('certificates').doc(item.certId), item.docData, { merge: true });
  }
  await batch.commit();
}

console.log(
  `Importação concluída: ${pendingFirestoreWrites.length} certificado(s) gravados (${linkedNow} vinculado(s) imediatamente a contas existentes, ${pendingCpf} pendente(s) por CPF, ${uploadedFiles} arquivo(s) enviados).`,
);
