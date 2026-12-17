import nodemailer, { type Transporter } from 'nodemailer';
import type { AppConfig } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { randomToken } from '../../utils/crypto.js';

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string | null;
}

export interface EmailTransport {
  readonly name: 'mock' | 'smtp' | 'resend';
  send(message: EmailMessage): Promise<{ messageId: string }>;
  verify(): Promise<{ ok: boolean; detail: string }>;
}

/** Logs messages instead of sending them. Default in development and tests. */
export class MockEmailTransport implements EmailTransport {
  readonly name = 'mock' as const;
  readonly sent: EmailMessage[] = [];

  async send(message: EmailMessage) {
    this.sent.push(message);
    logger.info('[mock email] message not sent (EMAIL_PROVIDER=mock)', { subject: message.subject });
    return { messageId: `mock_${randomToken(10)}` };
  }

  async verify() {
    return { ok: true, detail: 'Mock transport: emails are recorded in the database and logged, never delivered.' };
  }
}

export class SmtpEmailTransport implements EmailTransport {
  readonly name = 'smtp' as const;
  private readonly transporter: Transporter;

  constructor(private readonly config: AppConfig['email']) {
    this.transporter = nodemailer.createTransport({
      host: config.smtp.host!,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.password ?? '' } : undefined,
      connectionTimeout: 15_000,
      socketTimeout: 30_000,
    });
  }

  async send(message: EmailMessage) {
    const info = await this.transporter.sendMail({
      from: this.config.from,
      to: message.to,
      replyTo: message.replyTo ?? this.config.replyTo ?? undefined,
      subject: message.subject,
      html: message.html,
      text: message.text,
    });
    return { messageId: info.messageId };
  }

  async verify() {
    try {
      await this.transporter.verify();
      return { ok: true, detail: `SMTP connection to ${this.config.smtp.host}:${this.config.smtp.port} verified.` };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }
}

/** Resend HTTP API (https://resend.com/docs/api-reference/emails/send-email). No SDK dependency. */
export class ResendEmailTransport implements EmailTransport {
  readonly name = 'resend' as const;

  constructor(private readonly config: AppConfig['email'], private readonly fetchImpl: typeof fetch = fetch) {}

  async send(message: EmailMessage) {
    const res = await this.fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.config.resendApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: this.config.from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
        reply_to: message.replyTo ?? this.config.replyTo ?? undefined,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) throw new Error(`Resend returned ${res.status}: ${body.message ?? 'unknown error'}`);
    return { messageId: body.id ?? 'unknown' };
  }

  async verify() {
    return this.config.resendApiKey
      ? { ok: true, detail: 'Resend API key configured (not validated without sending).' }
      : { ok: false, detail: 'RESEND_API_KEY missing.' };
  }
}

/**
 * Outside production, real providers may only deliver to a local SMTP catcher (Mailpit)
 * unless EMAIL_ALLOW_SEND_IN_DEVELOPMENT=true. This prevents accidental customer emails.
 */
export function createEmailTransport(config: AppConfig): EmailTransport {
  const email = config.email;
  if (email.provider === 'mock') return new MockEmailTransport();
  if (!config.isProduction && !email.allowSendInDevelopment) {
    const localSmtp = email.provider === 'smtp' && /^(localhost|127\.0\.0\.1|mailpit)$/i.test(email.smtp.host ?? '');
    if (!localSmtp) {
      logger.warn('Real email provider configured outside production without EMAIL_ALLOW_SEND_IN_DEVELOPMENT=true; using mock transport.');
      return new MockEmailTransport();
    }
  }
  return email.provider === 'smtp' ? new SmtpEmailTransport(email) : new ResendEmailTransport(email);
}
