/**
 * Sends the account emails: invitations, password-reset links and admin alerts.
 *
 * Email service: a Gmail account, over SMTP (smtp.gmail.com).
 *   GMAIL_USER          the Gmail address that sends the mail, e.g. yourname@gmail.com
 *   GMAIL_APP_PASSWORD  a 16-character Google "App password" (NOT the normal Gmail password).
 *                       Create one at https://myaccount.google.com/apppasswords (needs 2-Step Verification).
 *   MAIL_FROM           optional display name, e.g. "Tudu". The address is always GMAIL_USER (Gmail rewrites others).
 *
 * Without those settings nothing is sent. In development the message (including the link)
 * is printed in the server console so the flow can still be tested; in production the link is
 * never printed, and the admin screens show the link to copy instead.
 */
import nodemailer from 'nodemailer';

const SEND_TIMEOUT_MS = 10000;
let transport: ReturnType<typeof nodemailer.createTransport> | null = null;

export interface OutgoingEmail {
  to: string;
  cc?: string;
  /** Where the recipient's answer goes (for example the shop), instead of the sending Gmail. */
  replyTo?: string;
  /** Name shown as the sender, instead of MAIL_FROM (for example the shop's name). */
  fromName?: string;
  subject: string;
  text: string;
  html?: string;
}

export function isMailConfigured(): boolean {
  return Boolean(process.env.GMAIL_USER?.trim() && process.env.GMAIL_APP_PASSWORD?.trim());
}

/** Public address of the app, used to build links inside emails. Never taken from request headers. */
export function getAppBaseUrl(): string | null {
  const configured = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[^\s]+$/i.test(configured) && !/MY_APP_URL/.test(configured)) return configured;
  if (process.env.NODE_ENV !== 'production') {
    return `http://localhost:${Number(process.env.PORT) || 3000}`;
  }
  return null;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function renderEmailHtml(title: string, paragraphs: string[], action?: { label: string; url: string }): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 12px;color:#222;font-size:14px;line-height:1.5">${escapeHtml(p)}</p>`).join('');
  const button = action
    ? `<p style="margin:20px 0"><a href="${escapeHtml(action.url)}" style="background:#111;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;font-size:14px">${escapeHtml(action.label)}</a></p><p style="margin:0;color:#666;font-size:12px">If the button does not work, copy this link into your browser:<br>${escapeHtml(action.url)}</p>`
    : '';
  return `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto"><h2 style="color:#111">${escapeHtml(title)}</h2>${body}${button}</div>`;
}

/** Returns true when the email service accepted the message. */
export async function sendEmail(message: OutgoingEmail): Promise<boolean> {
  if (!isMailConfigured()) {
    if (process.env.NODE_ENV !== 'production') {
      console.log(`[mail:dev] To: ${message.to}\n[mail:dev] Subject: ${message.subject}\n${message.text}\n`);
    } else {
      console.warn(`[mail] Email service not configured; not sent: "${message.subject}"`);
    }
    return false;
  }
  try {
    if (!transport) {
      transport = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: {
          user: process.env.GMAIL_USER!.trim(),
          // Google shows app passwords with spaces; they are not part of the password.
          pass: process.env.GMAIL_APP_PASSWORD!.replace(/\s+/g, ''),
        },
        connectionTimeout: SEND_TIMEOUT_MS,
        greetingTimeout: SEND_TIMEOUT_MS,
        socketTimeout: SEND_TIMEOUT_MS,
      });
    }
    const user = process.env.GMAIL_USER!.trim();
    const name = (message.fromName || process.env.MAIL_FROM || '').replace(/[<>"\r\n]/g, '').trim().slice(0, 80);
    const replyTo = (message.replyTo ?? '').trim();
    await transport.sendMail({
      from: name ? `"${name}" <${user}>` : user,
      to: message.to,
      ...(message.cc ? { cc: message.cc } : {}),
      ...(replyTo && /^[^\s@<>",]+@[^\s@<>",]+\.[^\s@<>",]+$/.test(replyTo) ? { replyTo } : {}),
      subject: message.subject.replace(/[\r\n]/g, ' '),
      text: message.text,
      html: message.html,
    });
    return true;
  } catch (err) {
    console.error('[mail] Gmail did not send the message:', err instanceof Error ? err.message : err);
    return false;
  }
}
