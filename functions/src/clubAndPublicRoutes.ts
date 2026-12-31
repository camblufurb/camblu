import { Router, type Request, type Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import type { Storage } from 'firebase-admin/storage';
import {
  verifyClubComparisonWithGemini,
  type ComparisonRowInput,
  type PlanSummaryForComparison,
} from './clubComparisonVerifier.js';
import {
  isEnrollmentVerifiedActive,
  verifyEnrollmentSummaryWithFlashLite,
} from './enrollmentVerifier.js';
import type { GeminiAuthInput } from './geminiClient.js';
import { resolveAdminAccess } from './governance.js';
import {
  getMembershipTierCode,
  MEMBERSHIP_TIER_NAME_MAP,
  type MembershipTier,
} from './pricing.js';
import {
  createAiHeavyRouteRateLimiter,
  createAuthMutationRateLimiter,
  createPublicReadRateLimiter,
  getClientIp,
  type EnforceRateLimitFn,
} from './rateLimiters.js';
import {
  addMonthsClamped,
  digitsOnlyServer,
  installAsyncErrorWrapper,
  isValidCpfServer,
  isValidFirestoreDocId,
  maskCpfServer,
  parseSafeEnrollmentPdfUrl,
} from './securityHelpers.js';
import { escapeHtml, PUBLIC_ROUTE_SEO_LIST } from './seo.js';

export function createClubAndPublicRouter(deps: {
  db: Firestore;
  storageAdmin: Storage;
  storageBucket: string;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  enforceRateLimit: EnforceRateLimitFn;
  getServerGeminiAuth: () => GeminiAuthInput;
  resolveSiteOrigin: (req: Request) => string;
}): Router {
  const {
    db,
    storageAdmin,
    storageBucket,
    verifyBearerToken,
    enforceRateLimit,
    getServerGeminiAuth,
    resolveSiteOrigin,
  } = deps;
  const router = installAsyncErrorWrapper(Router());
  const publicReadLimiter = createPublicReadRateLimiter();
  const authMutationLimiter = createAuthMutationRateLimiter();
  const aiHeavyLimiter = createAiHeavyRouteRateLimiter();

  router.post('/api/club/verify-comparison', aiHeavyLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autorizada pode verificar a tabela do Clube.' });
      return;
    }

    const allowed = await enforceRateLimit(`clubVerifyCompare_${decoded?.uid || 'admin'}`, 35, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Limite temporário de verificações atingido. Aguarde alguns instantes.' });
      return;
    }

    const body = (req.body || {}) as {
      plans?: Record<'comum' | 'raro' | 'epico' | 'lendario', PlanSummaryForComparison>;
      deterministicRows?: ComparisonRowInput[];
    };

    if (!body.plans || !Array.isArray(body.deterministicRows)) {
      res.status(400).json({ error: 'Informe os planos e as linhas determinísticas para verificação.' });
      return;
    }

    try {
      const geminiAuth = getServerGeminiAuth();
      const result = await verifyClubComparisonWithGemini({
        plans: body.plans,
        deterministicRows: body.deterministicRows,
        apiKey: geminiAuth,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      console.warn('[CAMBLU-API] Fallback determinístico em /api/club/verify-comparison', {
        message: (err as Error)?.message,
      });
      res.json({
        ok: true,
        rows: body.deterministicRows.slice(0, 30),
        verifiedByAi: false,
        summary: 'Mantida a tabela determinística padrão.',
      });
    }
  });

  router.post('/api/profile/verify-enrollment', authMutationLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Faça login para verificar seu resumo de matrícula.' });
      return;
    }

    const uid = decoded.uid;
    const allowed = await enforceRateLimit(`verifyEnroll_${uid}`, 5, 15 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({
        error: 'Muitas tentativas seguidas de verificação de matrícula. Aguarde alguns minutos e tente novamente.',
      });
      return;
    }

    try {
      const userRef = db.collection('users').doc(uid);
      const snap = await userRef.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Perfil de usuário não encontrado.' });
        return;
      }

      const u = snap.data() || {};
      if (u.affiliation === 'externo') {
        res.status(400).json({ error: 'A verificação de matrícula se aplica apenas a acadêmicos da FURB.' });
        return;
      }

      const parsedPdf = parseSafeEnrollmentPdfUrl(u.enrollmentSummaryUrl, uid, storageBucket);
      if (!parsedPdf) {
        res.status(400).json({ error: 'Envie o PDF do resumo de matrícula antes de iniciar a verificação.' });
        return;
      }

      // Lê o PDF diretamente do Firebase Storage Admin SDK usando o storagePath validado (sem fetch() externo)
      const file = storageAdmin.bucket(storageBucket).file(parsedPdf.storagePath);
      const [exists] = await file.exists();
      if (!exists) {
        res.status(404).json({ error: 'Arquivo PDF do resumo de matrícula não encontrado no armazenamento.' });
        return;
      }
      const [metadata] = await file.getMetadata();
      const sizeBytes = Number(metadata?.size || 0);
      if (sizeBytes <= 0 || sizeBytes > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'O PDF enviado está vazio ou excede o limite de 10 MB.' });
        return;
      }
      const [buf] = await file.download();
      if (buf.length === 0 || buf.length > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'O PDF enviado está vazio ou excede o limite de 10 MB.' });
        return;
      }

      const studentName = typeof u.name === 'string' ? u.name.trim() : '';
      if (!studentName) {
        res.status(400).json({ error: 'Informe seu nome completo no perfil antes de verificar o resumo de matrícula.' });
        return;
      }

      const geminiAuth = getServerGeminiAuth();
      const result = await verifyEnrollmentSummaryWithFlashLite({
        pdfBase64: buf.toString('base64'),
        studentName,
        apiKey: geminiAuth,
      });

      const nowIso = new Date().toISOString();
      await userRef.update({
        enrollmentVerified: result.verified,
        enrollmentVerifiedAt: nowIso,
        enrollmentVerifiedUntil: result.verified && result.validUntil ? result.validUntil : FieldValue.delete(),
        enrollmentVerificationSemester: result.semester,
        enrollmentVerificationReason: result.reason,
        updatedAt: nowIso,
      });

      res.json({
        ok: true,
        verified: result.verified,
        isFurb: result.isFurb,
        isMedicine: result.isMedicine,
        isCurrentSemester: result.isCurrentSemester,
        isNameMatch: result.isNameMatch,
        semester: result.semester,
        validUntil: result.validUntil,
        verifiedAt: nowIso,
        reason: result.reason,
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em /api/profile/verify-enrollment', {
        origin: 'functions -> /api/profile/verify-enrollment',
        uid,
        message: (err as Error)?.message,
        stack: (err as Error)?.stack,
      });
      res.status(502).json({
        error: 'Não foi possível verificar o resumo de matrícula no momento.',
      });
    }
  });

  router.get('/sitemap.xml', publicReadLimiter, async (req: Request, res: Response) => {
    const siteOrigin = resolveSiteOrigin(req);
    const today = new Date().toISOString().slice(0, 10);

    try {
      const [eventsSnap, productsSnap] = await Promise.all([
        db.collection('events').where('published', '==', true).get(),
        db.collection('products').where('active', '==', true).get(),
      ]);

      const urls: Array<{ loc: string; changefreq: string; priority: string; lastmod?: string }> =
        PUBLIC_ROUTE_SEO_LIST.filter((entry) => entry.indexable).map((entry) => ({
          loc: entry.path === '/' ? `${siteOrigin}/` : `${siteOrigin}${entry.path}`,
          changefreq: entry.changefreq,
          priority: entry.priority,
          lastmod: today,
        }));

      eventsSnap.docs.forEach((docSnap) => {
        const d = docSnap.data();
        const slug = String(d.slug || docSnap.id).trim();
        if (!slug) return;
        urls.push({
          loc: `${siteOrigin}/eventos/${encodeURIComponent(slug)}`,
          changefreq: 'weekly',
          priority: '0.8',
          lastmod: typeof d.updatedAt === 'string' ? d.updatedAt.slice(0, 10) : today,
        });
      });

      productsSnap.docs.forEach((docSnap) => {
        const d = docSnap.data();
        const slug = String(d.slug || docSnap.id).trim();
        if (!slug) return;
        urls.push({
          loc: `${siteOrigin}/lojinha/${encodeURIComponent(slug)}`,
          changefreq: 'weekly',
          priority: '0.8',
          lastmod: typeof d.updatedAt === 'string' ? d.updatedAt.slice(0, 10) : today,
        });
      });

      const xmlBody = urls
        .map(
          (u) =>
            `  <url><loc>${escapeHtml(u.loc)}</loc><lastmod>${escapeHtml(
              u.lastmod || today,
            )}</lastmod><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`,
        )
        .join('\n');

      res.set('Content-Type', 'application/xml; charset=utf-8');
      res.set('Cache-Control', 'public, max-age=300, s-maxage=900');
      res.status(200).send(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${xmlBody}\n</urlset>`,
      );
    } catch (err) {
      console.error('[CAMBLU-API] Erro ao gerar /sitemap.xml', {
        origin: 'functions -> /sitemap.xml',
        message: (err as Error)?.message,
        stack: (err as Error)?.stack,
      });
      res.status(500).type('text/plain').send('Erro ao gerar sitemap.xml');
    }
  });

  // API aberta do Clube CAMBLU (`GET /api/clube/status`)
  router.get('/api/clube/status', publicReadLimiter, async (req: Request, res: Response) => {
    const allowed = await enforceRateLimit(`clubeStatus_${getClientIp(req)}`, 60, 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas consultas em sequência. Aguarde um minuto e tente novamente.' });
      return;
    }

    const rawCpf = typeof req.query.cpf === 'string' ? digitsOnlyServer(req.query.cpf) : '';
    const rawEmail = typeof req.query.email === 'string' ? req.query.email.trim().toLowerCase() : '';

    if (!rawCpf && !rawEmail) {
      res.status(400).json({ error: 'Informe cpf ou email na query.' });
      return;
    }
    if (rawCpf && !isValidCpfServer(rawCpf)) {
      res.status(400).json({ error: 'CPF inválido informado na consulta.' });
      return;
    }

    try {
      const snap = rawCpf
        ? await db.collection('users').where('cpf', '==', rawCpf).limit(2).get()
        : await db.collection('users').where('email', '==', rawEmail).limit(1).get();

      res.set('Cache-Control', 'no-store');

      if (snap.empty) {
        res.json({ active: false, tier: 'none', tierCode: 0, validUntil: null });
        return;
      }

      if (rawCpf && snap.size > 1) {
        console.warn('[CAMBLU-API] CPF duplicado detectado em /api/clube/status', {
          docCount: snap.size,
        });
      }

      const chosenDoc =
        rawCpf && snap.size > 1
          ? snap.docs.find((docSnap) => docSnap.data()?.enrollmentVerified === true) || snap.docs[0]
          : snap.docs[0];
      const u = chosenDoc.data();
      const validUntil = u.membershipValidUntil || null;
      const stillValid = Boolean(
        u.membershipActive && (!validUntil || new Date(validUntil).getTime() > Date.now()),
      );
      const activeTier = (stillValid ? u.membershipTier || 'none' : 'none') as MembershipTier;
      const tierCode = getMembershipTierCode(activeTier, stillValid);

      res.json({
        active: tierCode > 0,
        tier: tierCode > 0 ? activeTier : 'none',
        tierCode,
        validUntil,
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro ao consultar status do Clube', {
        origin: 'functions -> /api/clube/status',
        message: (err as Error)?.message,
        stack: (err as Error)?.stack,
      });
      res.status(500).json({ error: 'Não foi possível consultar o status da assinatura.' });
    }
  });

  // Progresso público agregado da Promoção por Turma (sem expor PII)
  router.get('/api/clube/promocao/:id', publicReadLimiter, async (req: Request, res: Response) => {
    const allowed = await enforceRateLimit(`clubePromo_${getClientIp(req)}`, 60, 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas consultas à promoção em sequência. Aguarde um instante.' });
      return;
    }

    const promoId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!isValidFirestoreDocId(promoId, 120)) {
      res.status(400).json({ error: 'Identificador da promoção inválido.' });
      return;
    }

    try {
      const promoSnap = await db.collection('clubPromotions').doc(promoId).get();
      if (!promoSnap.exists) {
        res.status(404).json({ error: 'Promoção não encontrada.' });
        return;
      }

      const promo = promoSnap.data() as {
        title?: string;
        startDate?: string;
        goalCount?: number;
        turmas?: string[];
        prizeName?: string;
        isTshirtPrize?: boolean;
      };

      const turmas = Array.isArray(promo.turmas)
        ? promo.turmas.map((t) => String(t).trim()).filter(Boolean)
        : [];
      const goalCount = Math.max(1, Number(promo.goalCount || 1));
      const startBoundaryStr = promo.startDate
        ? /^\d{4}-\d{2}-\d{2}$/.test(promo.startDate.trim())
          ? `${promo.startDate.trim()}T00:00:00`
          : promo.startDate
        : '';
      const startBoundary = startBoundaryStr ? new Date(startBoundaryStr) : null;
      const startMs = startBoundary && !Number.isNaN(startBoundary.getTime()) ? startBoundary.getTime() : 0;

      const counts = new Map<string, number>();
      for (const t of turmas) counts.set(t, 0);

      if (turmas.length > 0) {
        const usersSnap = await db
          .collection('users')
          .where('membershipActive', '==', true)
          .get();

        for (const docSnap of usersSnap.docs) {
          const u = docSnap.data();
          if (u.affiliation !== 'FURB' || !u.turma) continue;
          const cleanTurma = String(u.turma).trim();
          if (!counts.has(cleanTurma)) continue;

          const validUntil = u.membershipValidUntil ? new Date(u.membershipValidUntil).getTime() : null;
          if (validUntil && validUntil <= Date.now()) continue;
          if (!u.membershipTier || u.membershipTier === 'none') continue;

          let subMs = 0;
          if (u.membershipSubscribedAt) {
            const d = new Date(u.membershipSubscribedAt).getTime();
            if (!Number.isNaN(d)) subMs = d;
          } else if (u.membershipValidUntil) {
            const d = new Date(u.membershipValidUntil);
            if (!Number.isNaN(d.getTime())) {
              subMs = addMonthsClamped(d, -(u.membershipCycle === 'semestral' ? 6 : 1)).getTime();
            }
          } else if (u.updatedAt) {
            const d = new Date(u.updatedAt).getTime();
            if (!Number.isNaN(d)) subMs = d;
          }

          if (startMs > 0 && subMs < startMs) continue;
          counts.set(cleanTurma, (counts.get(cleanTurma) || 0) + 1);
        }
      }

      const leaderboard = Array.from(counts.entries())
        .map(([turma, count]) => ({
          turma,
          count,
          goalCount,
          percent: Math.min(100, Math.round((count / goalCount) * 100)),
          goalReached: count >= goalCount,
        }))
        .sort((a, b) => {
          if (b.count !== a.count) return b.count - a.count;
          return a.turma.localeCompare(b.turma, 'pt-BR', { numeric: true });
        });

      res.set('Cache-Control', 'public, max-age=60, s-maxage=60');
      res.json({
        promotion: {
          id: promoSnap.id,
          title: promo.title || 'Promoção por Turma',
          startDate: promo.startDate || '',
          goalCount,
          turmas,
          prizeName: promo.prizeName || '',
          isTshirtPrize: Boolean(promo.isTshirtPrize),
        },
        leaderboard,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro ao consultar promoção por turma', {
        origin: 'functions -> /api/clube/promocao/:id',
        promoId,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível carregar o progresso da promoção.' });
    }
  });

  // Validação pública de Carteirinha de Estudante via UID (QR Code)
  router.get('/api/clube/cartao/verify', publicReadLimiter, async (req: Request, res: Response) => {
    const allowed = await enforceRateLimit(`cartaoVerify_${getClientIp(req)}`, 45, 60 * 1000);
    if (!allowed) {
      res.status(429).json({ valid: false, error: 'Limite temporário de verificações atingido. Aguarde um instante.' });
      return;
    }

    const uid = typeof req.query.uid === 'string' ? req.query.uid.trim() : '';
    if (!isValidFirestoreDocId(uid, 128)) {
      res.status(400).json({ valid: false, error: 'Informe o identificador da carteirinha.' });
      return;
    }

    try {
      const snap = await db.collection('users').doc(uid).get();
      res.set('Cache-Control', 'no-store');

      if (!snap.exists) {
        res.status(404).json({
          found: false,
          valid: false,
          active: false,
          tier: 'none',
          tierCode: 0,
          tierName: MEMBERSHIP_TIER_NAME_MAP.none,
          reason: 'Carteirinha de estudante não encontrada.',
          verifiedAt: new Date().toISOString(),
        });
        return;
      }

      const u = snap.data() || {};
      const validUntil = u.membershipValidUntil || null;
      const stillValid = Boolean(
        u.membershipActive && (!validUntil || new Date(validUntil).getTime() > Date.now()),
      );
      const rawTier = (u.membershipTier || 'none') as MembershipTier;
      const tierCode = getMembershipTierCode(rawTier, stillValid);
      const active = tierCode > 0;
      const activeTier: MembershipTier = active ? rawTier : 'none';
      const affiliation = u.affiliation === 'externo' ? 'externo' : 'FURB';
      const isFurbStudent = affiliation === 'FURB';
      const safePdfUrl = isFurbStudent
        ? parseSafeEnrollmentPdfUrl(u.enrollmentSummaryUrl, uid, storageBucket)?.url
        : undefined;
      const enrollmentVerified = isFurbStudent
        ? isEnrollmentVerifiedActive({
            affiliation,
            enrollmentSummaryUrl: safePdfUrl,
            enrollmentVerified: u.enrollmentVerified === true,
            enrollmentVerifiedUntil:
              typeof u.enrollmentVerifiedUntil === 'string' ? u.enrollmentVerifiedUntil : null,
          })
        : false;
      const tierName = MEMBERSHIP_TIER_NAME_MAP[activeTier] || MEMBERSHIP_TIER_NAME_MAP.none;

      if (!active) {
        res.json({
          found: true,
          valid: false,
          active: false,
          tier: 'none',
          tierCode: 0,
          tierName: MEMBERSHIP_TIER_NAME_MAP.none,
          validUntil,
          uid,
          name: '',
          cpf: '',
          affiliation,
          institution: isFurbStudent ? 'FURB' : 'Externo (sem vínculo FURB)',
          course: isFurbStudent ? 'Medicina' : 'Visitante / Externo',
          turma: '',
          enrollmentVerified: false,
          profileCompleted: Boolean(u.profileCompleted),
          reason:
            'Assinatura do Clube CAMBLU inativa ou expirada. A Carteirinha de Estudante é liberada a partir do Plano Comum.',
          verifiedAt: new Date().toISOString(),
        });
        return;
      }

      const unverifiedFurbReason =
        isFurbStudent && !enrollmentVerified
          ? u.enrollmentVerifiedUntil && new Date(String(u.enrollmentVerifiedUntil)).getTime() <= Date.now()
            ? 'Verificação do resumo de matrícula expirada para este semestre. Envie um novo resumo em Meu Perfil.'
            : 'Resumo de matrícula em Medicina (FURB) ainda não validado para o semestre atual.'
          : undefined;

      res.json({
        found: true,
        valid: isFurbStudent && enrollmentVerified,
        active: true,
        tier: activeTier,
        tierCode,
        tierName,
        validUntil,
        uid,
        name: String(u.name || ''),
        cpf: maskCpfServer(u.cpf),
        photoURL: typeof u.photoURL === 'string' && u.photoURL.trim() ? u.photoURL.trim() : undefined,
        affiliation,
        institution: isFurbStudent ? 'FURB' : 'Externo (sem vínculo FURB)',
        course: isFurbStudent ? 'Medicina' : 'Visitante / Externo',
        turma: isFurbStudent && u.turma ? String(u.turma).trim() : '',
        enrollmentSummaryUrl: enrollmentVerified ? safePdfUrl : undefined,
        enrollmentVerified,
        enrollmentVerifiedUntil:
          typeof u.enrollmentVerifiedUntil === 'string' ? u.enrollmentVerifiedUntil : null,
        enrollmentVerificationSemester:
          typeof u.enrollmentVerificationSemester === 'string'
            ? u.enrollmentVerificationSemester
            : undefined,
        profileCompleted: Boolean(u.profileCompleted),
        reason: isFurbStudent
          ? unverifiedFurbReason
          : 'Cartão de membro externo ativo no Clube CAMBLU (não vinculado ao curso de Medicina FURB).',
        verifiedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro ao validar carteirinha de estudante', {
        origin: 'functions -> /api/clube/cartao/verify',
        uid,
        message: (err as Error)?.message,
        stack: (err as Error)?.stack,
      });
      res.status(500).json({ valid: false, error: 'Erro ao validar autenticidade da carteirinha.' });
    }
  });

  // Verificação pública de certificado sem vazamento de CPF completo
  router.get('/api/certificates/verify', publicReadLimiter, async (req: Request, res: Response) => {
    const allowed = await enforceRateLimit(`certVerify_${getClientIp(req)}`, 45, 60 * 1000);
    if (!allowed) {
      res.status(429).json({ valid: false, error: 'Limite temporário de verificações atingido. Aguarde um instante.' });
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    if (!code || code.length > 120) {
      res.status(400).json({ error: 'Informe o código do certificado.' });
      return;
    }

    try {
      const snap = await db.collection('certificates').where('code', '==', code).limit(1).get();
      res.set('Cache-Control', 'no-store');
      if (snap.empty) {
        res.status(404).json({ valid: false });
        return;
      }

      const c = snap.docs[0].data();
      const maskedCpf = maskCpfServer(c.ownerCpf) || '***';
      res.json({
        valid: true,
        code: c.code,
        ownerName: c.ownerName,
        maskedCpf,
        memberCargo: c.memberCargo || undefined,
        certificateKind: c.certificateKind || 'event',
        eventTitle: c.eventTitle,
        eventDateLabel: c.eventDateLabel,
        totalHours: c.totalHours,
        issuedAt: c.issuedAt,
        roleLabel: c.roleLabel || undefined,
        workTitle: c.workTitle || undefined,
        workDoi: c.workDoi || undefined,
        hasOriginalPdf: Boolean(c.pdfStoragePath),
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em /api/certificates/verify', {
        origin: 'functions -> /api/certificates/verify',
        code,
        message: (err as Error)?.message,
      });
      res.status(500).json({ valid: false, error: 'Não foi possível verificar o certificado.' });
    }
  });

  return router;
}
