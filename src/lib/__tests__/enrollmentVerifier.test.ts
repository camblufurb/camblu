import { describe, expect, it } from 'vitest';
import {
  GEMINI_ENROLLMENT_MODEL,
  isEnrollmentVerifiedActive,
  parseSemesterWindow,
  resolveSemesterWindow,
  resolveTodayBrt,
  verifyEnrollmentSummaryWithFlashLite,
} from '../../../functions/src/enrollmentVerifier';

describe('enrollmentVerifier (gemini-flash-lite-latest)', () => {
  it('computes semester deadline as last day of the last month of the semester in BRT', () => {
    const firstSem = resolveSemesterWindow(Date.parse('2026-03-15T15:00:00.000Z'));
    expect(firstSem.semester).toBe(1);
    expect(firstSem.semesterLabel).toBe('2026/1');
    expect(firstSem.validUntilIso).toBe(new Date('2026-06-30T23:59:59.999-03:00').toISOString());

    const secondSem = resolveSemesterWindow(Date.parse('2026-11-27T21:00:00.000Z'));
    expect(secondSem.semester).toBe(2);
    expect(secondSem.semesterLabel).toBe('2026/2');
    expect(secondSem.validUntilIso).toBe(new Date('2026-12-31T23:59:59.999-03:00').toISOString());
  });

  it('calls gemini-flash-lite-latest with inline PDF and approves active FURB Medicina enrollment', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : String(input);
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      calls.push({ url, body });
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      isFurb: true,
                      isMedicine: true,
                      isCurrentSemester: true,
                      isNameMatch: true,
                      detectedSemester: '2026/2',
                      reason: 'Matrícula ativa confirmada em Medicina na FURB para 2026/2.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const nowMs = Date.parse('2026-11-27T18:00:00.000Z');
    const result = await verifyEnrollmentSummaryWithFlashLite({
      pdfBase64: 'JVBERi0xLjQK',
      studentName: 'Marina Souza',
      nowMs,
      apiKey: 'test-gemini-key',
      fetchImpl: mockFetch,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain(`${GEMINI_ENROLLMENT_MODEL}:generateContent`);
    expect(result.verified).toBe(true);
    expect(result.isNameMatch).toBe(true);
    expect(result.semester).toBe('2026/2');
    expect(result.validUntil).toBe(new Date('2026-12-31T23:59:59.999-03:00').toISOString());
    expect(result.model).toBe(GEMINI_ENROLLMENT_MODEL);
  });

  it('rejects enrollment when course is not Medicina or semester does not match', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      isFurb: true,
                      isMedicine: false,
                      isCurrentSemester: true,
                      isNameMatch: true,
                      detectedSemester: '2026/2',
                      reason: 'Documento refere-se ao curso de Direito, não Medicina.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const result = await verifyEnrollmentSummaryWithFlashLite({
      pdfBase64: 'JVBERi0xLjQK',
      studentName: 'Marina Souza',
      nowMs: Date.parse('2026-11-27T18:00:00.000Z'),
      apiKey: 'test-gemini-key',
      fetchImpl: mockFetch,
    });

    expect(result.verified).toBe(false);
    expect(result.validUntil).toBeNull();
    expect(result.reason).toContain('Direito');
  });

  it('rejects enrollment when student name on PDF does not match profile name', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      isFurb: true,
                      isMedicine: true,
                      isCurrentSemester: true,
                      isNameMatch: false,
                      detectedSemester: '2026/2',
                      reason: 'O nome constante no resumo de matrícula pertence a outro estudante.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const result = await verifyEnrollmentSummaryWithFlashLite({
      pdfBase64: 'JVBERi0xLjQK',
      studentName: 'Marina Souza',
      nowMs: Date.parse('2026-11-27T18:00:00.000Z'),
      apiKey: 'test-gemini-key',
      fetchImpl: mockFetch,
    });

    expect(result.verified).toBe(false);
    expect(result.isNameMatch).toBe(false);
    expect(result.validUntil).toBeNull();
    expect(result.reason).toContain('outro estudante');
  });

  it('rejects enrollment immediately when profile studentName is missing', async () => {
    let called = false;
    const mockFetch: typeof fetch = async () => {
      called = true;
      throw new Error('Should not call Gemini when studentName is missing');
    };

    const result = await verifyEnrollmentSummaryWithFlashLite({
      pdfBase64: 'JVBERi0xLjQK',
      studentName: '   ',
      nowMs: Date.parse('2026-11-27T18:00:00.000Z'),
      apiKey: 'test-gemini-key',
      fetchImpl: mockFetch,
    });

    expect(called).toBe(false);
    expect(result.verified).toBe(false);
    expect(result.isNameMatch).toBe(false);
    expect(result.validUntil).toBeNull();
  });

  it('validates active window and expires after last day of semester', () => {
    const until = new Date('2026-12-31T23:59:59.999-03:00').toISOString();
    const record = {
      affiliation: 'FURB',
      enrollmentSummaryUrl: 'https://firebasestorage.googleapis.com/v0/b/camblu.firebasestorage.app/o/resumo.pdf',
      enrollmentVerified: true,
      enrollmentVerifiedUntil: until,
    };
    expect(isEnrollmentVerifiedActive(record, Date.parse('2026-12-31T12:00:00.000-03:00'))).toBe(true);
    expect(isEnrollmentVerifiedActive(record, Date.parse('2027-01-01T00:00:00.000-03:00'))).toBe(false);
  });

  it('sends today date in BRT context and accepts future semesters with the longest valid deadline', async () => {
    let sentPrompt = '';
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as {
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      sentPrompt = body.contents?.[0]?.parts?.[0]?.text || '';
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      isFurb: true,
                      isMedicine: true,
                      // Mesmo se o modelo marcar false por comparar estritamente com 2026/2, o servidor deve aprovar 2027/1!
                      isCurrentSemester: false,
                      isNameMatch: true,
                      detectedSemester: '2027/1',
                      reason: 'O semestre detectado é 2027/1 e o esperado é 2026/2.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const nowMs = Date.parse('2026-12-31T17:22:00.000Z');
    const today = resolveTodayBrt(nowMs);
    expect(today).toEqual({ iso: '2026-12-31', br: '31/12/2026' });

    const result = await verifyEnrollmentSummaryWithFlashLite({
      pdfBase64: 'JVBERi0xLjQK',
      studentName: 'Lara Maring Sansão',
      nowMs,
      apiKey: 'test-gemini-key',
      fetchImpl: mockFetch,
    });

    expect(sentPrompt).toContain('31/12/2026');
    expect(sentPrompt).toContain('2026-12-31');
    expect(result.verified).toBe(true);
    expect(result.isCurrentSemester).toBe(true);
    expect(result.semester).toBe('2027/1');
    expect(result.validUntil).toBe(new Date('2027-06-30T23:59:59.999-03:00').toISOString());
    expect(result.reason).toContain('2027/1');
    expect(result.reason).toContain('30/06/2027');
  });

  it('always rejects past semesters even if the model mistakenly marks them valid', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      isFurb: true,
                      isMedicine: true,
                      isCurrentSemester: true,
                      isNameMatch: true,
                      detectedSemester: '2026/1',
                      reason: 'Matrícula em 2026/1.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const result = await verifyEnrollmentSummaryWithFlashLite({
      pdfBase64: 'JVBERi0xLjQK',
      studentName: 'Lara Maring Sansão',
      nowMs: Date.parse('2026-12-31T17:22:00.000Z'),
      apiKey: 'test-gemini-key',
      fetchImpl: mockFetch,
    });

    expect(result.verified).toBe(false);
    expect(result.isCurrentSemester).toBe(false);
    expect(result.validUntil).toBeNull();
    expect(result.semester).toBe('2026/1');
  });

  it('parses varied Brazilian semester formats cleanly', () => {
    expect(parseSemesterWindow('2027/1')?.semesterLabel).toBe('2027/1');
    expect(parseSemesterWindow('2027-02')?.semesterLabel).toBe('2027/2');
    expect(parseSemesterWindow('1/2028')?.semesterLabel).toBe('2028/1');
    expect(parseSemesterWindow('2º semestre de 2027')?.semesterLabel).toBe('2027/2');
    expect(parseSemesterWindow('2026/2 e 2027/1')?.semesterLabel).toBe('2027/1');
    expect(parseSemesterWindow('semestre inválido')).toBeNull();
  });
});
