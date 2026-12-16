import { digitsOnly, isValidCpf, isValidEmailStrict } from './validators';
import type { GestaoMember, GestaoMemberPrivateInfo } from '../types/domain';

export const GESTAO_BULK_TEMPLATE_MESSAGE = [
  'Olá, pessoal! Para atualizarmos o cadastro da gestão no portal do CAMBLU (atas, certificados e acessos), por favor respondam esta mensagem informando seus dados no formato exato abaixo (uma linha por pessoa):',
  '',
  'Nome Completo, CPF, email@gmail.com',
  '',
  'Exemplo:',
  'Maria Eduarda Silva, 123.456.789-00, maria.silva@gmail.com',
].join('\n');

export interface ParsedBulkGestaoEntry {
  name: string;
  cpf: string;
  email: string;
}

export interface ValidatedBulkGestaoEntry extends ParsedBulkGestaoEntry {
  cpfValid: boolean;
  emailValid: boolean;
  matchedMemberId?: string;
  action: 'update' | 'add';
  issues: string[];
}

export function normalizeGestaoNameKey(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripChatPrefix(line: string): string {
  return line
    .replace(/^\[?\d{1,2}[:h]\d{2}(?:,\s*\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)?\]?\s*[-–]?\s*[^:]{1,45}:\s*/i, '')
    .replace(/^[-*•\d.)]+\s+/, '')
    .trim();
}

/**
 * Extracts `Nome Completo, CPF, email` entries from pasted group messages.
 */
export function parseBulkGestaoMembersText(rawText: string): ParsedBulkGestaoEntry[] {
  const lines = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((ln) => stripChatPrefix(ln))
    .filter(Boolean);

  const extracted: ParsedBulkGestaoEntry[] = [];

  for (const line of lines) {
    // Ignore obvious template/example echoes
    if (/^nome completo,\s*cpf,\s*e-?mail/i.test(line)) continue;
    if (/^exemplo:?$/i.test(line)) continue;

    // Strategy 1: comma / semicolon / pipe / tab separated ("Nome Completo, CPF, email")
    const parts = line
      .split(/[,;|\t]+/)
      .map((p) => p.trim())
      .filter(Boolean);

    if (parts.length >= 2) {
      let email = '';
      let cpf = '';
      const nameParts: string[] = [];

      for (const part of parts) {
        const emailMatch = part.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
        const digitSeq = digitsOnly(part);
        if (!email && emailMatch) {
          email = emailMatch[0].toLowerCase();
        } else if (!cpf && digitSeq.length >= 10 && digitSeq.length <= 14 && /^[\d.\-/\s]+$/.test(part)) {
          cpf = digitSeq.slice(0, 11);
        } else {
          nameParts.push(part);
        }
      }

      const name = nameParts.join(' ').replace(/\s+/g, ' ').trim();
      if (name || cpf || email) {
        extracted.push({ name, cpf, email });
        continue;
      }
    }

    // Strategy 2: unstructured single line containing email and/or 11-digit CPF
    const emailMatch = line.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    const cpfMatch = line.match(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/);
    if (emailMatch || cpfMatch) {
      let remaining = line;
      if (emailMatch) remaining = remaining.replace(emailMatch[0], ' ');
      if (cpfMatch) remaining = remaining.replace(cpfMatch[0], ' ');
      const cleanName = remaining
        .replace(/[,;|]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      extracted.push({
        name: cleanName,
        cpf: cpfMatch ? digitsOnly(cpfMatch[0]).slice(0, 11) : '',
        email: emailMatch ? emailMatch[0].toLowerCase() : '',
      });
    }
  }

  return extracted;
}

/**
 * Matches parsed entries against existing management members and validates CPF/email locally.
 */
export function validateBulkEntriesLocally(
  entries: ParsedBulkGestaoEntry[],
  existingMembers: GestaoMember[],
  membersMeta: Record<string, GestaoMemberPrivateInfo> = {},
): ValidatedBulkGestaoEntry[] {
  const seenEmails = new Set<string>();
  const seenCpfs = new Set<string>();
  const seenNames = new Set<string>();
  const out: ValidatedBulkGestaoEntry[] = [];

  for (const raw of entries) {
    const name = raw.name.replace(/\s+/g, ' ').trim().slice(0, 140);
    const cpf = digitsOnly(raw.cpf).slice(0, 11);
    const email = raw.email.trim().toLowerCase().slice(0, 160);
    if (!name && !cpf && !email) continue;

    const cpfValid = isValidCpf(cpf);
    const emailValid = isValidEmailStrict(email);
    const issues: string[] = [];

    if (name.length < 3 || !name.includes(' ')) {
      issues.push('Verifique o nome completo');
    }
    if (!cpfValid) {
      issues.push(cpf ? 'CPF inválido' : 'CPF ausente');
    }
    if (!emailValid) {
      issues.push(email ? 'E-mail inválido' : 'E-mail ausente');
    }

    const nameKey = normalizeGestaoNameKey(name);
    if ((email && seenEmails.has(email)) || (cpf && seenCpfs.has(cpf)) || (nameKey && seenNames.has(nameKey))) {
      issues.push('Possível duplicata na lista');
    }
    if (email) seenEmails.add(email);
    if (cpf) seenCpfs.add(cpf);
    if (nameKey) seenNames.add(nameKey);

    let matchedMemberId: string | undefined;
    if (email) {
      const byEmail = existingMembers.find((m) => (membersMeta[m.id]?.email || '').trim().toLowerCase() === email);
      if (byEmail) matchedMemberId = byEmail.id;
    }
    if (!matchedMemberId && cpf.length === 11) {
      const byCpf = existingMembers.find((m) => digitsOnly(membersMeta[m.id]?.cpf || '') === cpf);
      if (byCpf) matchedMemberId = byCpf.id;
    }
    if (!matchedMemberId && nameKey.length >= 4) {
      const byName = existingMembers.find((m) => normalizeGestaoNameKey(m.name) === nameKey);
      if (byName) matchedMemberId = byName.id;
    }

    out.push({
      name,
      cpf,
      email,
      cpfValid,
      emailValid,
      ...(matchedMemberId ? { matchedMemberId } : {}),
      action: matchedMemberId ? 'update' : 'add',
      issues,
    });
  }

  return out;
}
