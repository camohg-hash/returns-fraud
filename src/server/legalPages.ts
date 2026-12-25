/**
 * Public pages Google asks for before the sign-in screen can be published:
 * a Privacy Policy (/privacy) and Terms of Service (/terms).
 * They are plain HTML from the server, so they open without signing in and without JavaScript.
 *
 * Who runs the service and how to reach them come from the settings:
 *   LEGAL_OWNER_NAME     the person or company that runs this service
 *   LEGAL_CONTACT_EMAIL  the address for privacy questions and deletion requests
 */
import type { Express, Request, Response } from 'express';

export const LEGAL_EFFECTIVE_DATE = 'December 25, 2026';
const APP_NAME = 'Tudu Returns Fraud Agent';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function legalSettings(): { owner: string; contactHtml: string } {
  const owner = (process.env.LEGAL_OWNER_NAME ?? '').trim() || 'the operator of this service';
  const email = (process.env.LEGAL_CONTACT_EMAIL ?? '').trim();
  const contactHtml = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email)
    ? `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`
    : 'the contact address shown in the app';
  return { owner: escapeHtml(owner), contactHtml };
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(title)} | ${APP_NAME}</title>
<link rel="icon" type="image/png" href="/Tudu%20Pink%20Glow%20Logo.png" />
<style>
  body { margin: 0; background: #fff; color: #171717; font: 16px/1.65 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 46rem; margin: 0 auto; padding: 2.5rem 1.25rem 4rem; }
  header { display: flex; align-items: center; gap: .75rem; margin-bottom: 2rem; }
  header img { height: 64px; width: auto; border-radius: 8px; }
  header a { color: inherit; text-decoration: none; font-weight: 600; }
  h1 { font-size: 1.9rem; line-height: 1.25; margin: 0 0 .25rem; }
  h2 { font-size: 1.2rem; margin: 2rem 0 .5rem; }
  p, li { color: #262626; }
  .muted { color: #525252; font-size: .9rem; }
  a { color: #be185d; }
  footer { margin-top: 3rem; padding-top: 1rem; border-top: 1px solid #e5e5e5; font-size: .9rem; color: #525252; }
  footer a { margin-right: 1rem; }
</style>
</head>
<body>
<main>
<header><img src="/Tudu%20Pink%20Glow%20Logo.png" alt="Tudu logo" /><a href="/">${APP_NAME}</a></header>
${body}
<footer><a href="/">Home</a><a href="/privacy">Privacy Policy</a><a href="/terms">Terms of Service</a></footer>
</main>
</body>
</html>`;
}

export function renderPrivacyPolicy(): string {
  const { owner, contactHtml } = legalSettings();
  return page(
    'Privacy Policy',
    `<h1>Privacy Policy</h1>
<p class="muted">Effective ${LEGAL_EFFECTIVE_DATE}</p>
<p>${APP_NAME} ("the service") is a tool that helps online shops review product returns and spot return fraud. It is run by ${owner}. This policy explains what information the service collects, why, and the choices you have.</p>

<h2>Information we collect</h2>
<ul>
  <li><strong>Account details:</strong> your name, email address and User ID. If you sign in with Google, we receive your name, email address and Google account ID from Google. We do not receive your Google password.</li>
  <li><strong>Sign-in security:</strong> a protected (hashed) copy of your password if you set one, and an encrypted secret for your authenticator app if you turn on two-step sign-in.</li>
  <li><strong>Shop and return data:</strong> information that shops send to the service about returns, such as order and return details, items, return reasons and customer identifiers needed to assess a return.</li>
  <li><strong>Notes and images:</strong> notes, voice notes and images that you add while reviewing returns.</li>
  <li><strong>Technical data:</strong> IP address, browser information and activity logs, used for security, rate limiting and troubleshooting.</li>
</ul>

<h2>How we use information</h2>
<ul>
  <li>To sign you in, keep your account secure and let administrators approve accounts.</li>
  <li>To score returns for fraud risk and show the results to the shop's team.</li>
  <li>To send service emails, such as invitations, password resets and alerts.</li>
  <li>To keep an audit trail of important actions, prevent abuse and fix problems.</li>
</ul>
<p>We do not sell personal information and we do not use it for advertising.</p>

<h2>Google user data</h2>
<p>When you sign in with Google, the service uses only your basic profile (name, email address and Google account ID) to create and identify your account. The service's use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements. This information is not shared with third parties except the service providers listed below, and is not used for advertising.</p>

<h2>Service providers</h2>
<p>We share information only with providers that help run the service, and only as needed:</p>
<ul>
  <li><strong>Heroku (Salesforce):</strong> hosting and database.</li>
  <li><strong>Google:</strong> Google sign-in; the Gemini API for creating or editing evidence images and turning voice notes into text (only the content you choose to process is sent); Gmail for sending service emails.</li>
</ul>
<p>We may also disclose information if the law requires it.</p>

<h2>Storage and security</h2>
<p>Data is stored in a PostgreSQL database run by our hosting provider and is sent over encrypted (HTTPS) connections. Passwords are stored only as secure hashes, authenticator secrets are encrypted, and access within the service is limited by role.</p>

<h2>How long we keep information</h2>
<p>We keep account information while the account is active. Return records and audit logs are kept as long as the shop uses the service or as needed for security and legal reasons. When you ask us to delete your account, we delete its personal information or make it anonymous, except where we must keep it by law.</p>

<h2>Your choices and rights</h2>
<p>You can ask to see, correct or delete your personal information, or to close your account, by contacting ${contactHtml}. Depending on where you live, you may have further rights under local law. You can also remove the service's access to your Google account at any time in your Google Account settings.</p>

<h2>Cookies</h2>
<p>The service does not use advertising or tracking cookies. Your sign-in session is kept in the browser's memory while the page is open.</p>

<h2>Children</h2>
<p>The service is meant for businesses and is not intended for anyone under 16.</p>

<h2>Changes to this policy</h2>
<p>We may update this policy. The effective date above shows when it last changed.</p>

<h2>Contact</h2>
<p>Questions about this policy or your information: ${contactHtml}.</p>`
  );
}

export function renderTermsOfService(): string {
  const { owner, contactHtml } = legalSettings();
  return page(
    'Terms of Service',
    `<h1>Terms of Service</h1>
<p class="muted">Effective ${LEGAL_EFFECTIVE_DATE}</p>
<p>These terms apply to your use of ${APP_NAME} ("the service"), run by ${owner}. By using the service you agree to these terms.</p>

<h2>Who may use the service</h2>
<p>The service is for shops and their staff. Accounts are approved by the administrator, and each account belongs to a shop. You must give accurate information and keep your sign-in details private.</p>

<h2>Acceptable use</h2>
<ul>
  <li>Use the service only for reviewing returns and related work for your shop.</li>
  <li>Do not try to reach data of other shops, break the security of the service, or overload it.</li>
  <li>Do not upload unlawful content or data you have no right to share.</li>
  <li>Keep API keys secret and use them only from your own systems.</li>
</ul>

<h2>Your data</h2>
<p>Shops keep ownership of the data they send to the service. We use it only to provide the service, as described in the <a href="/privacy">Privacy Policy</a>.</p>

<h2>Fraud scores</h2>
<p>Fraud scores and suggestions are there to help your team decide. They can be wrong, and the final decision on each return is yours.</p>

<h2>Availability and changes</h2>
<p>We work to keep the service running but cannot promise it will always be available or free of errors. We may change or improve features over time.</p>

<h2>Suspension and closing accounts</h2>
<p>We may suspend accounts that break these terms or put the service at risk. You can ask to close your account at any time.</p>

<h2>Disclaimer and limit of liability</h2>
<p>The service is provided "as is". To the extent the law allows, we are not liable for indirect or consequential losses, or for decisions made on the basis of fraud scores.</p>

<h2>Changes to these terms</h2>
<p>We may update these terms. The effective date above shows when they last changed. Continuing to use the service means you accept the updated terms.</p>

<h2>Contact</h2>
<p>Questions about these terms: ${contactHtml}.</p>`
  );
}

/** Adds /privacy and /terms. Call before the web app's catch-all route. */
export function registerLegalPages(app: Express): void {
  const send = (html: () => string) => (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.type('html').send(html());
  };
  app.get(['/privacy', '/privacy-policy'], send(renderPrivacyPolicy));
  app.get(['/terms', '/terms-of-service'], send(renderTermsOfService));
}
