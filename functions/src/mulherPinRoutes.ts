import { createHash, randomInt } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import type { SendTransactionalEmailParams } from './emailService.js';
import { resolveAdminAccess } from './governance.js';
import {
  clearPinFailures,
  createStrictPinAndLookupLimiter,
  getPinLockStatus,
  recordPinFailure,
  type EnforceRateLimitFn,
} from './rateLimiters.js';
import {
  createMulherUnlockToken,
  hashPinScryptServer,
  installAsyncErrorWrapper,
  isValidEmailStrict,
  verifyPinHashServer,
} from './securityHelpers.js';

function legacyHashMulherPinSha256(pin: string): string {
  return createHash('sha256').update(`camblu-mulher-pin:v1:${pin}`).digest('hex');
}

function hashMulherPinServer(pin: string): string {
  return hashPinScryptServer(pin);
}

function verifyMulherPinHash(pin: string, storedHash: unknown): { valid: boolean; needsUpgrade: boolean } {
  return verifyPinHashServer(pin, storedHash, legacyHashMulherPinSha256);
}

export function createMulherPinRouter(deps: {
  db: Firestore;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  enforceRateLimit: EnforceRateLimitFn;
  getMulherSigningKeyHex: () => Promise<string>;
  sendDemandEmail: (params: SendTransactionalEmailParams) => Promise<boolean>;
}): Router {
  const { db, verifyBearerToken, enforceRateLimit, getMulherSigningKeyHex, sendDemandEmail } = deps;
  const router = installAsyncErrorWrapper(Router());

  router.use('/demands/mulher-pin', createStrictPinAndLookupLimiter());

  router.get('/demands/mulher-pin/status', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!decoded || !access.isAdmin || !access.canAccessCambluMulher) {
      res.status(403).json({ error: 'Apenas as diretoras autorizadas para o CAMBLU Mulher podem consultar o PIN.' });
      return;
    }

    const allowed = await enforceRateLimit(`mulherPinStatus_${decoded.uid}`, 60, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas consultas seguidas. Aguarde alguns instantes.' });
      return;
    }

    try {
      const snap = await db.collection('systemSecrets').doc('cambluMulherPin').get();
      const configured = Boolean(snap.exists && typeof snap.data()?.pinHash === 'string');
      res.json({ ok: true, configured });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em GET /api/demands/mulher-pin/status', err);
      res.status(500).json({ error: 'Não foi possível verificar o status do PIN.' });
    }
  });

  router.post('/demands/mulher-pin/setup', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!decoded || !access.isAdmin || !access.canAccessCambluMulher) {
      res.status(403).json({ error: 'Apenas as diretoras autorizadas para o CAMBLU Mulher podem alterar o PIN.' });
      return;
    }

    const lockKey = `mulherPinLock_${decoded.uid}`;
    const lockStatus = await getPinLockStatus(db, lockKey);
    if (lockStatus.locked) {
      res.status(429).json({
        error: `Muitas tentativas incorretas de PIN. Aguarde ${lockStatus.retryMinutes} minuto(s) antes de tentar novamente.`,
      });
      return;
    }

    const { pin, currentPin } = (req.body || {}) as { pin?: string; currentPin?: string };
    const cleanPin = String(pin || '').trim();
    if (!/^\d{6}$/.test(cleanPin)) {
      res.status(400).json({ error: 'O PIN deve conter exatamente 6 dígitos numéricos.' });
      return;
    }

    try {
      const ref = db.collection('systemSecrets').doc('cambluMulherPin');
      const snap = await ref.get();
      const existingHash = snap.exists ? snap.data()?.pinHash : null;

      if (existingHash) {
        const cleanCurrent = String(currentPin || '').trim();
        const verified = /^\d{6}$/.test(cleanCurrent) && verifyMulherPinHash(cleanCurrent, existingHash).valid;
        if (!verified) {
          await recordPinFailure(db, lockKey);
          res.status(403).json({ error: 'PIN atual incorreto.' });
          return;
        }
      }

      await clearPinFailures(db, lockKey);
      await ref.set(
        {
          pinHash: hashMulherPinServer(cleanPin),
          updatedAt: new Date().toISOString(),
          recoveryCodeHash: FieldValue.delete(),
          recoveryExpiresAt: FieldValue.delete(),
          recoveryRequestedForEmail: FieldValue.delete(),
        },
        { merge: true },
      );

      const signingKey = await getMulherSigningKeyHex();
      const unlockToken = createMulherUnlockToken(decoded.uid, signingKey);
      res.json({ ok: true, configured: true, unlockToken });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/mulher-pin/setup', err);
      res.status(500).json({ error: 'Não foi possível salvar o PIN do CAMBLU Mulher.' });
    }
  });

  router.post('/demands/mulher-pin/verify', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!decoded || !access.isAdmin || !access.canAccessCambluMulher) {
      res.status(403).json({ error: 'Acesso restrito às diretoras autorizadas para o CAMBLU Mulher.' });
      return;
    }

    const lockKey = `mulherPinLock_${decoded.uid}`;
    const lockStatus = await getPinLockStatus(db, lockKey);
    if (lockStatus.locked) {
      res.status(429).json({
        error: `Muitas tentativas incorretas de PIN. Aguarde ${lockStatus.retryMinutes} minuto(s) e tente novamente.`,
      });
      return;
    }

    const { pin } = (req.body || {}) as { pin?: string };
    const cleanPin = String(pin || '').trim();
    if (!/^\d{6}$/.test(cleanPin)) {
      res.status(400).json({ error: 'Informe um PIN de 6 dígitos numéricos.' });
      return;
    }

    try {
      const ref = db.collection('systemSecrets').doc('cambluMulherPin');
      const snap = await ref.get();
      const existingHash = snap.exists ? snap.data()?.pinHash : null;
      if (!existingHash) {
        res.status(400).json({ error: 'Nenhum PIN cadastrado ainda. Cadastre um PIN de 6 dígitos primeiro.' });
        return;
      }
      const check = verifyMulherPinHash(cleanPin, existingHash);
      if (!check.valid) {
        await recordPinFailure(db, lockKey);
        res.status(403).json({ error: 'PIN incorreto.' });
        return;
      }
      await clearPinFailures(db, lockKey);
      if (check.needsUpgrade) {
        await ref.set(
          { pinHash: hashMulherPinServer(cleanPin), updatedAt: new Date().toISOString() },
          { merge: true },
        );
      }
      const signingKey = await getMulherSigningKeyHex();
      const unlockToken = createMulherUnlockToken(decoded.uid, signingKey);
      res.json({ ok: true, verified: true, unlockToken });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/mulher-pin/verify', err);
      res.status(500).json({ error: 'Falha ao verificar o PIN.' });
    }
  });

  router.post('/demands/mulher-pin/recover', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!decoded || !access.isAdmin || !access.canAccessCambluMulher || !isValidEmailStrict(access.email)) {
      res.status(403).json({ error: 'Acesso restrito às diretoras autorizadas para o CAMBLU Mulher.' });
      return;
    }

    const recoverAllowed = await enforceRateLimit(`mulherPinRecover_${decoded.uid}`, 3, 15 * 60 * 1000, {
      failClosed: true,
    });
    if (!recoverAllowed) {
      res.status(429).json({ error: 'Aguarde alguns minutos antes de solicitar outro código de recuperação.' });
      return;
    }

    try {
      const recoveryCode = String(randomInt(100000, 1000000));
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

      await db
        .collection('systemSecrets')
        .doc('cambluMulherPin')
        .set(
          {
            recoveryCodeHash: hashMulherPinServer(recoveryCode),
            recoveryExpiresAt: expiresAt,
            recoveryRequestedAt: new Date().toISOString(),
            recoveryRequestedForEmail: access.email,
          },
          { merge: true },
        );

      const sent = await sendDemandEmail({
        to: access.email,
        subject: '[CAMBLU Mulher] Código de recuperação de PIN (/back)',
        text: [
          'Foi solicitada a recuperação do PIN de acesso aos relatos sigilosos do CAMBLU Mulher no painel /back.',
          '',
          `Código de verificação (válido por 15 minutos): ${recoveryCode}`,
          '',
          'Se você não solicitou esta recuperação, ignore este e-mail.',
        ].join('\n'),
      });

      if (!sent) {
        res.status(500).json({ error: `Não foi possível enviar o e-mail de recuperação para ${access.email}.` });
        return;
      }

      res.json({ ok: true, sentTo: access.email });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/mulher-pin/recover', err);
      res.status(500).json({ error: 'Falha ao enviar código de recuperação.' });
    }
  });

  router.post('/demands/mulher-pin/reset', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!decoded || !access.isAdmin || !access.canAccessCambluMulher) {
      res.status(403).json({ error: 'Acesso restrito às diretoras autorizadas para o CAMBLU Mulher.' });
      return;
    }

    const lockKey = `mulherPinResetLock_${decoded.uid}`;
    const lockStatus = await getPinLockStatus(db, lockKey);
    if (lockStatus.locked) {
      res.status(429).json({
        error: `Muitas tentativas inválidas de código de recuperação. Aguarde ${lockStatus.retryMinutes} minuto(s).`,
      });
      return;
    }

    const { recoveryCode, newPin } = (req.body || {}) as { recoveryCode?: string; newPin?: string };
    const cleanCode = String(recoveryCode || '').trim();
    const cleanPin = String(newPin || '').trim();

    if (!/^\d{6}$/.test(cleanCode) || !/^\d{6}$/.test(cleanPin)) {
      res.status(400).json({ error: 'Informe o código de 6 dígitos enviado por e-mail e o novo PIN de 6 dígitos.' });
      return;
    }

    try {
      const ref = db.collection('systemSecrets').doc('cambluMulherPin');
      const snap = await ref.get();
      const data = snap.exists ? snap.data() : null;
      if (!data?.recoveryCodeHash || !data?.recoveryExpiresAt) {
        res.status(400).json({ error: 'Nenhuma recuperação ativa. Solicite um novo código para o seu e-mail autorizado.' });
        return;
      }

      if (
        typeof data.recoveryRequestedForEmail === 'string' &&
        data.recoveryRequestedForEmail.toLowerCase() !== access.email
      ) {
        res.status(403).json({
          error: `O código ativo foi enviado para ${data.recoveryRequestedForEmail}. Solicite um código na sua conta.`,
        });
        return;
      }

      if (new Date(String(data.recoveryExpiresAt)).getTime() < Date.now()) {
        res.status(400).json({ error: 'Código de recuperação expirado. Solicite um novo código.' });
        return;
      }

      if (!verifyMulherPinHash(cleanCode, data.recoveryCodeHash).valid) {
        await recordPinFailure(db, lockKey);
        res.status(403).json({ error: 'Código de recuperação inválido.' });
        return;
      }

      await clearPinFailures(db, lockKey);
      await clearPinFailures(db, `mulherPinLock_${decoded.uid}`);
      await ref.set(
        {
          pinHash: hashMulherPinServer(cleanPin),
          updatedAt: new Date().toISOString(),
          recoveryCodeHash: FieldValue.delete(),
          recoveryExpiresAt: FieldValue.delete(),
          recoveryRequestedForEmail: FieldValue.delete(),
        },
        { merge: true },
      );

      const signingKey = await getMulherSigningKeyHex();
      const unlockToken = createMulherUnlockToken(decoded.uid, signingKey);
      res.json({ ok: true, configured: true, unlockToken });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/mulher-pin/reset', err);
      res.status(500).json({ error: 'Não foi possível redefinir o PIN.' });
    }
  });

  return router;
}
