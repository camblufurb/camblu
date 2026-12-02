#!/usr/bin/env node
import { createRequire } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const sourceDir = path.join(projectRoot, 'assets', 'ai-ref');
const bucketName = process.env.STORAGE_BUCKET || 'camblu.firebasestorage.app';

const require = createRequire(path.join(projectRoot, 'functions', 'package.json'));
const { applicationDefault, getApps, initializeApp } = require('firebase-admin/app');
const { getStorage } = require('firebase-admin/storage');

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
};

if (getApps().length === 0) {
  initializeApp({
    credential: applicationDefault(),
    storageBucket: bucketName,
  });
}

const bucket = getStorage().bucket(bucketName);
const files = readdirSync(sourceDir).filter((name) => {
  const ext = path.extname(name).toLowerCase();
  return Boolean(MIME_BY_EXT[ext]);
});

if (files.length === 0) {
  console.log('Nenhuma imagem encontrada em assets/ai-ref/.');
  process.exit(0);
}

console.log(`Enviando ${files.length} foto(s) de assets/ai-ref/ para gs://${bucketName}/admin/ai-ref/...`);
for (const name of files) {
  const ext = path.extname(name).toLowerCase();
  const safeName = `${path.basename(name, ext).replace(/[^a-zA-Z0-9._-]+/g, '-')}${ext}`;
  const destination = `admin/ai-ref/${safeName}`;
  const content = readFileSync(path.join(sourceDir, name));
  await bucket.file(destination).save(content, {
    resumable: false,
    contentType: MIME_BY_EXT[ext],
    metadata: {
      cacheControl: 'private, max-age=86400',
    },
  });
  console.log(`  ✓ ${destination} (${(content.length / (1024 * 1024)).toFixed(2)} MB)`);
}
console.log('Upload concluído com sucesso.');
