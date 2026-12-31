import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = path.resolve(__dirname, '../../..');
const firestoreRules = fs.readFileSync(path.join(ROOT_DIR, 'firestore.rules'), 'utf8');
const storageRules = fs.readFileSync(path.join(ROOT_DIR, 'storage.rules'), 'utf8');

describe('Contrato de Segurança das Regras do Firebase (Firestore & Storage)', () => {
  it('protege coleções sensíveis com bloqueio padrão e regras fechadas para dados internos', () => {
    expect(firestoreRules).toContain("match /{document=**} {\n      allow read, write: if false;");
    expect(firestoreRules).toContain("match /confidentialDemands/{demandId} {\n      allow read, write: if false;");
    expect(firestoreRules).toContain("match /cpfIndex/{cpf} {\n      allow read, write: if false;");
    expect(firestoreRules).toContain("match /systemCounters/{counterId} {\n      allow read, write: if false;");
    expect(firestoreRules).toContain("match /systemSecrets/{secretId} {\n      allow read, write: if false;");
    expect(firestoreRules).toContain("match /boardDirectors/{directorEmail}");
    expect(firestoreRules).toContain("allow write: if false;");
  });

  it('verifica presença segura de ownerEmail em certificates e restringe leitura direta de demandas unificadas (Proteção 2)', () => {
    expect(firestoreRules).toContain("'ownerEmail' in resource.data");
    expect(firestoreRules).toContain('resource.data.ownerEmail == request.auth.token.email.lower()');
    expect(firestoreRules).toContain("!('mergedProtocols' in resource.data) || resource.data.mergedProtocols.size() == 0");
    expect(firestoreRules).not.toContain('request.auth.uid in resource.data.participantUids');
  });

  it('restringe upload de resumo de matrícula no Storage a nome de arquivo fixo e PDF <= 10 MB', () => {
    expect(storageRules).toContain('match /enrollment-summaries/{uid}/resumo-matricula.pdf');
    expect(storageRules).not.toContain('match /enrollment-summaries/{uid}/{fileName}');
    expect(storageRules).toContain("request.resource.contentType == 'application/pdf'");
    expect(storageRules).toContain('match /demand-attachments/{allPaths=**}');
    expect(storageRules).toContain('match /imported-certificates/{allPaths=**}');
  });

  it('valida clubConfig/plans sem operador ternário inválido em Firestore Rules', () => {
    expect(firestoreRules).toContain('match /clubConfig/plans');
    expect(firestoreRules).toContain('allow create, update: if isAdmin() && isValidClubConfig();');
    expect(firestoreRules).not.toContain('? 9 : 8');
  });

  it('protege catálogos no Storage (ligas e gestões passadas) contra sobrescrita/exclusão pelo cliente', () => {
    expect(storageRules).toContain('match /catalog/{fileName}');
    expect(storageRules).toContain('match /catalog-backups/{allPaths=**}');
    expect(storageRules).toContain("!allPaths.matches('^ligas/.*')");
    expect(firestoreRules).toContain("match /ligas/{id} {\n      allow read: if true;\n      allow write: if false;");
    expect(firestoreRules).toContain("match /gestoes/{id} {\n      allow read: if true;\n      allow create, update: if isAdmin();\n      allow delete: if false;");
  });
});
