import nodemailer from 'nodemailer';
import { sanitizeHeaderString } from './securityHelpers';

export const DEFAULT_NOREPLY_FROM = '"Portal CAMBLU" <no-reply@camblu.org>';
const RESEND_API_URL = 'https://api.resend.com/emails';

export interface SendTransactionalEmailParams {
  to: string | string[];
  replyTo?: string;
  subject: string;
  text: string;
}

export interface EmailTransportConfig {
  resendApiKey?: string;
  smtpUser?: string;
  smtpPass?: string;
  fromAddress?: string;
  defaultReplyTo?: string;
}

let cachedPooledTransporter: {
  user: string;
  pass: string;
  transporter: ReturnType<typeof nodemailer.createTransport>;
} | null = null;

function getPooledMailTransporter(
  user: string,
  pass: string,
): ReturnType<typeof nodemailer.createTransport> {
  if (
    cachedPooledTransporter &&
    cachedPooledTransporter.user === user &&
    cachedPooledTransporter.pass === pass
  ) {
    return cachedPooledTransporter.transporter;
  }
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    pool: true,
    maxConnections: 5,
    maxMessages: 100,
    auth: { user, pass },
  });
  cachedPooledTransporter = { user, pass, transporter };
  return transporter;
}

function normalizeRecipients(to: string | string[]): string[] {
  const list = Array.isArray(to) ? to : [to];
  return list.map((item) => String(item || '').trim()).filter(Boolean);
}

/**
 * Envia e-mail transacional priorizando a API HTTPS do Resend (`no-reply@camblu.org`)
 * e utilizando SMTP Gmail (`SMTP_PASS`) apenas como fallback de transição.
 */
export async function sendTransactionalEmail(
  params: SendTransactionalEmailParams,
  config: EmailTransportConfig,
): Promise<boolean> {
  const recipients = normalizeRecipients(params.to);
  if (recipients.length === 0) return false;

  const subject = sanitizeHeaderString(params.subject, 160);
  const replyTo = sanitizeHeaderString(params.replyTo || config.defaultReplyTo || '', 160) || undefined;
  const resendKey = String(config.resendApiKey || '').trim();

  if (resendKey) {
    try {
      const response = await fetch(RESEND_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: config.fromAddress || DEFAULT_NOREPLY_FROM,
          to: recipients,
          ...(replyTo ? { reply_to: replyTo } : {}),
          subject,
          text: params.text,
        }),
        signal: AbortSignal.timeout(8_000),
      });

      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        console.error('[CAMBLU-API] Erro Resend em sendTransactionalEmail', {
          origin: 'functions -> emailService -> Resend',
          status: response.status,
          to: recipients,
          body: errorBody.slice(0, 300),
        });
        return false;
      }

      return true;
    } catch (err) {
      console.error('[CAMBLU-API] Falha de rede ao enviar via Resend', {
        origin: 'functions -> emailService -> Resend',
        to: recipients,
        message: (err as Error)?.message,
      });
      return false;
    }
  }

  const smtpPass = String(config.smtpPass || '').trim();
  const smtpUser = String(config.smtpUser || '').trim();
  if (!smtpPass || !smtpUser) {
    console.warn('[CAMBLU-API] Nenhum provedor de e-mail configurado (RESEND_API_KEY ou SMTP_PASS)');
    return false;
  }

  try {
    const transporter = getPooledMailTransporter(smtpUser, smtpPass);
    await transporter.sendMail({
      from: `"Portal CAMBLU" <${smtpUser}>`,
      to: recipients,
      replyTo,
      subject,
      text: params.text,
    });
    return true;
  } catch (err) {
    console.error('[CAMBLU-API] Erro SMTP em sendTransactionalEmail', {
      origin: 'functions -> emailService -> nodemailer.sendMail',
      to: recipients,
      message: (err as Error)?.message,
      code: (err as { code?: string })?.code,
    });
    return false;
  }
}

/**
 * Executa o envio de e-mail com limite de tempo para não travar a resposta HTTP da API.
 */
export async function sendTransactionalEmailBestEffort(
  params: SendTransactionalEmailParams,
  config: EmailTransportConfig,
  timeoutMs = 5_000,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    return await Promise.race([sendTransactionalEmail(params, config), timeoutPromise]);
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
