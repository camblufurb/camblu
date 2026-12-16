import { createHash } from 'node:crypto';
import type { Auth, DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { Router, type Request, type Response } from 'express';
import type { GeminiAuthInput } from './geminiClient.js';
import { resolveAdminAccess } from './governance.js';
import {
  buildDeterministicInstitutionalFallback,
  formatAgendasWithFlashLite,
  type AgendaFormatItemInput,
} from './minutesFormatter.js';
import { digitsOnlyServer, isValidEmailStrict } from './securityHelpers.js';

function sanitizeLine(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function buildGestaoCertificateCode(gestaoYear: number, gestaoId: string, memberId: string): string {
  const safeYear = Number.isFinite(gestaoYear) && gestaoYear >= 1990 && gestaoYear <= 2100 ? gestaoYear : new Date().getFullYear();
  const digest = createHash('sha256')
    .update(`${gestaoId}:${memberId}`)
    .digest('hex')
    .slice(0, 6)
    .toUpperCase();
  return `CAMBLU-${safeYear}-GESTAO-${digest}`;
}

export interface IssueGestaoRecipientInput {
  memberId?: string;
  name?: string;
  cargo?: string;
  email?: string;
  presentCount?: number;
  abonadaCount?: number;
  justifiedCount?: number;
  absentCount?: number;
  totalMeetings?: number;
  totalHours?: number;
}

export function createMinutesRouter(deps: {
  db: Firestore;
  authAdmin: Auth;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  enforceRateLimit: (bucketKey: string, maxRequests: number, windowMs: number) => Promise<boolean>;
  getServerGeminiAuth: () => GeminiAuthInput;
  sendNotificationEmail?: (params: {
    to: string | string[];
    subject: string;
    text: string;
  }) => Promise<boolean>;
  resolveSiteOrigin?: (req: Request) => string;
}): Router {
  const {
    db,
    authAdmin,
    verifyBearerToken,
    enforceRateLimit,
    getServerGeminiAuth,
    sendNotificationEmail,
    resolveSiteOrigin,
  } = deps;

  const router = Router();

  // Transforms one or all meeting agenda items ("Arrumar todas") into formal institutional ata prose
  router.post('/minutes/format', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autorizada pode formatar pautas de ata.' });
      return;
    }

    const allowed = await enforceRateLimit(`minutesFormat_${decoded?.uid || 'admin'}`, 45, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Limite temporário de formatações atingido. Aguarde alguns instantes.' });
      return;
    }

    const body = (req.body || {}) as {
      meetingTitle?: string;
      gestaoName?: string;
      meetingDate?: string;
      items?: Array<{ id?: string; title?: string; notes?: string }>;
    };

    const rawItems = Array.isArray(body.items) ? body.items.slice(0, 30) : [];
    const cleanItems: AgendaFormatItemInput[] = rawItems
      .map((item) => ({
        id: sanitizeLine(item?.id, 80),
        title: sanitizeLine(item?.title, 240),
        notes: String(item?.notes ?? '').trim().slice(0, 6000),
      }))
      .filter((item) => Boolean(item.id && (item.notes || item.title)));

    if (cleanItems.length === 0) {
      res.status(400).json({ error: 'Adicione anotações na pauta antes de gerar o texto institucional.' });
      return;
    }

    try {
      const result = await formatAgendasWithFlashLite({
        meetingTitle: sanitizeLine(body.meetingTitle, 200),
        gestaoName: sanitizeLine(body.gestaoName, 160),
        meetingDate: sanitizeLine(body.meetingDate, 32),
        items: cleanItems,
        auth: getServerGeminiAuth(),
      });
      res.json({ ok: true, items: result.items, usedAi: result.usedAi });
    } catch (err) {
      console.warn('[CAMBLU-API] Fallback determinístico em POST /api/minutes/format', {
        message: (err as Error)?.message,
      });
      const fallbackItems = cleanItems.map((item) => ({
        id: item.id,
        formattedText: buildDeterministicInstitutionalFallback(item.title, item.notes),
      }));
      res.json({ ok: true, items: fallbackItems, usedAi: false });
    }
  });

  // Issues end-of-term management certificates based on meeting attendance and linked member emails
  router.post('/minutes/issue-certificates', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autorizada pode emitir certificados da gestão.' });
      return;
    }

    const body = (req.body || {}) as {
      gestaoId?: string;
      gestaoName?: string;
      gestaoYear?: number;
      hoursPerMeeting?: number;
      countJustifiedHours?: boolean;
      minAttendancePercent?: number;
      notifyByEmail?: boolean;
      recipients?: IssueGestaoRecipientInput[];
    };

    const gestaoId = sanitizeLine(body.gestaoId, 80).replace(/[^a-zA-Z0-9_-]/g, '');
    const gestaoName = sanitizeLine(body.gestaoName, 140);
    const gestaoYear = Number(body.gestaoYear) || new Date().getFullYear();
    const hoursPerMeeting = Math.round((Number(body.hoursPerMeeting) || 0) * 100) / 100;

    if (!gestaoId || !gestaoName) {
      res.status(400).json({ error: 'Identificação da gestão inválida para emissão dos certificados.' });
      return;
    }
    if (!Number.isFinite(hoursPerMeeting) || hoursPerMeeting <= 0 || hoursPerMeeting > 40) {
      res.status(400).json({ error: 'Defina uma carga horária por reunião válida (entre 0,25h e 40h).' });
      return;
    }

    const rawRecipients = Array.isArray(body.recipients) ? body.recipients.slice(0, 80) : [];
    if (rawRecipients.length === 0) {
      res.status(400).json({ error: 'Selecione ao menos um membro com e-mail vinculado e presença registrada.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const siteOrigin = resolveSiteOrigin ? resolveSiteOrigin(req) : 'https://camblu.web.app';
    const issuedCertificates: Array<Record<string, unknown>> = [];
    const skipped: Array<{ name: string; reason: string }> = [];
    let emailsDispatched = 0;

    try {
      for (const rec of rawRecipients) {
        const memberId = sanitizeLine(rec.memberId, 80).replace(/[^a-zA-Z0-9_-]/g, '');
        const cleanName = sanitizeLine(rec.name, 140);
        const cleanCargo = sanitizeLine(rec.cargo, 120) || 'Integrante de Gestão';
        const emailLower = sanitizeLine(rec.email, 160).toLowerCase();
        const totalHours = Math.round((Number(rec.totalHours) || 0) * 100) / 100;
        const presentCount = Math.max(0, Math.floor(Number(rec.presentCount) || 0));
        const abonadaCount = Math.max(0, Math.floor(Number(rec.abonadaCount) || 0));
        const totalMeetings = Math.max(0, Math.floor(Number(rec.totalMeetings) || 0));

        if (!memberId || cleanName.length < 2) {
          skipped.push({ name: cleanName || memberId || 'Membro', reason: 'Dados de identificação incompletos.' });
          continue;
        }
        if (!isValidEmailStrict(emailLower)) {
          skipped.push({ name: cleanName, reason: 'E-mail não vinculado ou inválido no cadastro da gestão.' });
          continue;
        }
        if (totalHours <= 0) {
          skipped.push({ name: cleanName, reason: 'Carga horária calculada igual a 0h.' });
          continue;
        }

        // Match existing platform user by email (Firestore `users` + Firebase Auth fallback)
        let resolvedUid = `pending-email:${emailLower}`;
        let resolvedCpf = '';

        const userQuerySnap = await db
          .collection('users')
          .where('email', '==', emailLower)
          .limit(1)
          .get();

        if (!userQuerySnap.empty) {
          const userDoc = userQuerySnap.docs[0];
          resolvedUid = userDoc.id;
          resolvedCpf = digitsOnlyServer(userDoc.data()?.cpf);
        } else {
          try {
            const authUser = await authAdmin.getUserByEmail(emailLower);
            if (authUser?.uid) {
              resolvedUid = authUser.uid;
              const userDocByUid = await db.collection('users').doc(authUser.uid).get();
              if (userDocByUid.exists) {
                resolvedCpf = digitsOnlyServer(userDocByUid.data()?.cpf);
              }
            }
          } catch {
            // User has not logged in yet; `ownerEmail` ensures immediate delivery once they sign in with Google
          }
        }

        const certId = `cert-gestao-${gestaoId}-${memberId}`;
        const code = buildGestaoCertificateCode(gestaoYear, gestaoId, memberId);
        const attendanceSummaryLabel =
          abonadaCount > 0
            ? `Gestão ${gestaoYear} · ${presentCount} presença(s) e ${abonadaCount} falta(s) abonada(s) em ${totalMeetings} reuniões (${hoursPerMeeting}h/reunião)`
            : `Gestão ${gestaoYear} · Presença em ${presentCount} de ${totalMeetings} reuniões (${hoursPerMeeting}h/reunião)`;

        const certDoc = {
          id: certId,
          code,
          ticketId: `gestao-${gestaoId}-${memberId}`,
          eventId: `gestao-${gestaoId}`,
          eventTitle: `${gestaoName} (${gestaoYear}) — ${cleanCargo}`,
          eventDateLabel: attendanceSummaryLabel,
          ownerUid: resolvedUid,
          ownerName: cleanName,
          ownerCpf: resolvedCpf,
          ownerEmail: emailLower,
          memberCargo: cleanCargo,
          certificateKind: 'gestao' as const,
          meetingsPresentCount: presentCount + abonadaCount,
          meetingsTotalCount: totalMeetings,
          hoursPerMeeting,
          totalHours,
          issuedAt: nowIso,
        };

        await db.collection('certificates').doc(certId).set(certDoc, { merge: true });
        issuedCertificates.push(certDoc);

        if (body.notifyByEmail !== false && sendNotificationEmail) {
          const sent = await sendNotificationEmail({
            to: emailLower,
            subject: `Certificado de Gestão CAMBLU disponível (${totalHours}h) — ${gestaoName}`,
            text: [
              `Olá, ${cleanName}!`,
              '',
              `Seu certificado oficial de participação na ${gestaoName} (${gestaoYear}) do CAMBLU — Medicina FURB foi emitido na plataforma.`,
              '',
              `- Cargo: ${cleanCargo}`,
              `- Presenças contabilizadas: ${presentCount} de ${totalMeetings} reuniões`,
              `- Carga horária total: ${totalHours} horas (${hoursPerMeeting}h por reunião)`,
              `- Código de autenticidade: ${code}`,
              '',
              `Acesse sua área de certificados entrando com este mesmo e-mail (${emailLower}):`,
              `${siteOrigin}/certificados`,
              '',
              `Link público de validação:`,
              `${siteOrigin}/certificados/validar/${encodeURIComponent(code)}`,
              '',
              'Atenciosamente,',
              'Centro Acadêmico de Medicina de Blumenau — CAMBLU (FURB)',
            ].join('\n'),
          });
          if (sent) emailsDispatched += 1;
        }
      }

      await db
        .collection('gestaoPrivateMeta')
        .doc(gestaoId)
        .set(
          {
            id: gestaoId,
            gestaoId,
            hoursPerMeeting,
            countJustifiedHours: Boolean(body.countJustifiedHours),
            minAttendancePercent: Number(body.minAttendancePercent) || 0,
            certificatesIssuedAt: nowIso,
            updatedAt: nowIso,
          },
          { merge: true },
        );

      res.json({
        ok: true,
        issuedCount: issuedCertificates.length,
        emailsDispatched,
        skipped,
        certificates: issuedCertificates,
        issuedAt: nowIso,
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/minutes/issue-certificates', {
        gestaoId,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível concluir a emissão dos certificados da gestão.' });
    }
  });

  return router;
}
