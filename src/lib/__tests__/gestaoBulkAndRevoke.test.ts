import { describe, expect, it, vi } from 'vitest';
import {
  GESTAO_BULK_TEMPLATE_MESSAGE,
  parseBulkGestaoMembersText,
  validateBulkEntriesLocally,
} from '../gestaoBulkParser';
import {
  GEMINI_BULK_VALIDATOR_MODEL,
  validateBulkGestaoExtractionWithAi,
} from '../../../functions/src/gestaoBulkValidator';
import type { GestaoMember, GestaoMemberPrivateInfo } from '../../types/domain';

const SAMPLE_MEMBERS: GestaoMember[] = [
  {
    id: 'gm-1',
    name: 'João Pedro Almeida',
    cargo: 'Presidente',
    photoUrl: '/demo.png',
    shape: 'circle',
  },
  {
    id: 'gm-2',
    name: 'Ana Carolina Souza',
    cargo: 'Tesoureiro(a)',
    photoUrl: '/demo.png',
    shape: 'squircle',
  },
];

const SAMPLE_META: Record<string, GestaoMemberPrivateInfo> = {
  'gm-1': {
    memberId: 'gm-1',
    email: 'joao.almeida@gmail.com',
  },
};

describe('Atualização em massa da gestão e validação via gemini-3.5-flash-lite', () => {
  it('extrai Nome Completo, CPF e email de respostas coladas do WhatsApp', () => {
    const pasted = [
      '[19:42, 15/12/2026] João Pedro: João Pedro Almeida, 529.982.247-25, joao.almeida@gmail.com',
      '2. Ana Carolina Souza; 39053344705; ana.carolina@gmail.com',
      'Maria Eduarda Silveira, 11144477735, maria.eduarda@gmail.com',
    ].join('\n');

    const parsed = parseBulkGestaoMembersText(pasted);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual({
      name: 'João Pedro Almeida',
      cpf: '52998224725',
      email: 'joao.almeida@gmail.com',
    });
    expect(parsed[1]).toEqual({
      name: 'Ana Carolina Souza',
      cpf: '39053344705',
      email: 'ana.carolina@gmail.com',
    });
    expect(parsed[2]).toEqual({
      name: 'Maria Eduarda Silveira',
      cpf: '11144477735',
      email: 'maria.eduarda@gmail.com',
    });

    const validated = validateBulkEntriesLocally(parsed, SAMPLE_MEMBERS, SAMPLE_META);
    expect(validated[0].action).toBe('update');
    expect(validated[0].matchedMemberId).toBe('gm-1');
    expect(validated[0].cpfValid).toBe(true);
    expect(validated[0].emailValid).toBe(true);

    // Matched by normalized name when email/CPF were not saved yet
    expect(validated[1].action).toBe('update');
    expect(validated[1].matchedMemberId).toBe('gm-2');

    // New member not yet in the management term
    expect(validated[2].action).toBe('add');
    expect(validated[2].matchedMemberId).toBeUndefined();
    expect(validated[2].cpfValid).toBe(true);
  });

  it('valida e refina extração usando gemini-helium (LOW) no backend', async () => {
    const requestedUrls: string[] = [];
    const requestedBodies: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requestedUrls.push(String(url));
      requestedBodies.push(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      entries: [
                        {
                          name: 'João Pedro Almeida',
                          cpf: '52998224725',
                          email: 'joao.almeida@gmail.com',
                          matchedMemberId: 'gm-1',
                        },
                        {
                          name: 'Lucas Henrique Costa',
                          cpf: '12345678900', // invalid CPF checksum caught deterministically
                          email: 'lucas.costa@gmail.com',
                          matchedMemberId: null,
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const result = await validateBulkGestaoExtractionWithAi({
      rawText: 'João Pedro Almeida, 529.982.247-25, joao.almeida@gmail.com\nLucas Henrique Costa, 12345678900, lucas.costa@gmail.com',
      draftEntries: [
        { name: 'João Pedro Almeida', cpf: '52998224725', email: 'joao.almeida@gmail.com' },
      ],
      existingMembers: SAMPLE_MEMBERS.map((m) => ({
        id: m.id,
        name: m.name,
        cargo: m.cargo,
        email: SAMPLE_META[m.id]?.email,
      })),
      auth: 'test-api-key',
      fetchImpl: mockFetch,
    });

    expect(GEMINI_BULK_VALIDATOR_MODEL).toBe('gemini-helium');
    expect(requestedUrls[0]).toContain('gemini-helium:generateContent');
    expect(JSON.parse(requestedBodies[0]).generationConfig.thinkingConfig).toEqual({
      thinkingLevel: 'LOW',
    });
    expect(result.usedAi).toBe(true);
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0].action).toBe('update');
    expect(result.entries[0].cpfValid).toBe(true);
    expect(result.entries[1].action).toBe('add');
    expect(result.entries[1].cpfValid).toBe(false);
    expect(result.entries[1].issues).toContain('CPF inválido (dígitos verificadores)');
  });

  it('mantém a mensagem padrão institucional atualizada com orientação de e-mail Google', () => {
    expect(GESTAO_BULK_TEMPLATE_MESSAGE).toBe(
      [
        'Olá, gestão!! Para cadastrar vocês na plataforma preciso desses dados, escritos exatamente desse jeito (1 pessoa por linha e cada info separada por ,). O email precisa ser o email do Google de vocês.',
        '  Nome Completo, CPF, email@gmail.com',
      ].join('\n'),
    );
  });
});
