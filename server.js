/**
 * Syvok — inquiry form backend.
 *
 * Serves the static one-page site (this folder) as the web root and handles
 * POST /api/contact, sending the inquiry to the owner's Gmail via SMTP
 * (Gmail App Password). No third-party mail service, no reCAPTCHA.
 *
 * Node 18+. Dependencies: express + nodemailer only.
 *
 * Environment:
 *   GMAIL_USER          Gmail address that sends the mail (required for sending)
 *   GMAIL_APP_PASSWORD  Gmail App Password (16 chars, from 2-Step Verification)
 *   MAIL_TO             Where inquiries go (default: subhan.khan138765@gmail.com)
 *   PORT                Port to listen on (default: 3000)
 *   SMTP_HOST / SMTP_PORT / SMTP_SECURE
 *                       Test overrides only — default is smtp.gmail.com:465 (secure).
 *                       Point these at a local fake SMTP to test without Gmail.
 *
 * The password lives ONLY in .env on the server. It is never written to a
 * file that ships, never logged, and never sent to the browser.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const nodemailer = require('nodemailer');

/* ------------------------------------------------------------------ */
/* .env loading (no dotenv dependency — tiny parser, real env wins)    */
/* ------------------------------------------------------------------ */
(function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key && !(key in process.env)) process.env[key] = value;
  }
})();

const PORT = parseInt(process.env.PORT || '3000', 10);
const MAIL_TO = process.env.MAIL_TO || 'subhan.khan138765@gmail.com';
const GMAIL_USER = process.env.GMAIL_USER || '';
const GMAIL_APP_PASSWORD = process.env.GMAIL_APP_PASSWORD || '';
const MAIL_CONFIGURED = Boolean(GMAIL_USER && GMAIL_APP_PASSWORD);

/* ------------------------------------------------------------------ */
/* Mail transport                                                      */
/* ------------------------------------------------------------------ */
function createTransport() {
  if (!MAIL_CONFIGURED) return null;
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = parseInt(process.env.SMTP_PORT || '465', 10);
  const secure = process.env.SMTP_SECURE
    ? process.env.SMTP_SECURE === 'true'
    : port === 465;
  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD },
  });
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */
function escHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* Strip CR/LF (and other control chars) from values used in mail headers. */
function cleanHeader(value) {
  return String(value).replace(/[\r\n\x00-\x1F\x7F]+/g, ' ').trim();
}

function karachiTime(date) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    dateStyle: 'full',
    timeStyle: 'long',
  }).format(date);
}

/* Server-side validation mirroring the client rules (+ max lengths). */
function validateInquiry(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const company = typeof body.company === 'string' ? body.company.trim() : '';
  const service = typeof body.service === 'string' ? body.service.trim() : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  const budget = typeof body.budget === 'string' ? body.budget.trim() : '';

  if (name.length < 2) return { error: 'Please enter your name (at least 2 characters).' };
  if (name.length > 100) return { error: 'Name is too long (max 100 characters).' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return { error: 'Please enter a valid email address.' };
  }
  if (email.length > 254) return { error: 'Email address is too long.' };
  if (company.length > 200) return { error: 'Company / website is too long (max 200 characters).' };
  if (!service) return { error: 'Please choose a service.' };
  if (service.length > 100) return { error: 'Service is too long.' };
  if (!budget) return { error: 'Please choose a budget.' };
  if (budget.length > 50) return { error: 'Budget is too long.' };
  if (message.length < 20) {
    return { error: 'Please tell us a little more about your project (at least 20 characters).' };
  }
  if (message.length > 800) return { error: 'Project brief is too long (max 800 characters).' };

  return { value: { name, email, company, service, message, budget } };
}

function buildMail(inquiry) {
  const when = karachiTime(new Date());
  const subject = 'New Syvok inquiry: ' +
    cleanHeader(inquiry.name) + ' (' + cleanHeader(inquiry.service) + ')';
  const text =
    'New inquiry from the Syvok website\n' +
    'Received: ' + when + ' (Asia/Karachi)\n\n' +
    'Name: ' + inquiry.name + '\n' +
    'Email: ' + inquiry.email + '\n' +
    'Company / website: ' + (inquiry.company || '-') + '\n' +
    'Service: ' + inquiry.service + '\n' +
    'Budget: ' + inquiry.budget + '\n\n' +
    'Project brief:\n' + inquiry.message + '\n';
  const html =
    '<h2>New inquiry from the Syvok website</h2>' +
    '<p>Received: ' + escHtml(when) + ' (Asia/Karachi)</p>' +
    '<table cellpadding="6">' +
    '<tr><td><b>Name</b></td><td>' + escHtml(inquiry.name) + '</td></tr>' +
    '<tr><td><b>Email</b></td><td>' + escHtml(inquiry.email) + '</td></tr>' +
    '<tr><td><b>Company / website</b></td><td>' + escHtml(inquiry.company || '-') + '</td></tr>' +
    '<tr><td><b>Service</b></td><td>' + escHtml(inquiry.service) + '</td></tr>' +
    '<tr><td><b>Budget</b></td><td>' + escHtml(inquiry.budget) + '</td></tr>' +
    '</table>' +
    '<p><b>Project brief:</b></p>' +
    '<p>' + escHtml(inquiry.message).replace(/\n/g, '<br>') + '</p>';
  return {
    from: '"Syvok" <' + GMAIL_USER + '>',
    to: MAIL_TO,
    replyTo: cleanHeader(inquiry.email),
    subject,
    text,
    html,
  };
}

/* ------------------------------------------------------------------ */
/* Rate limit: 5 POST /api/contact per 15 minutes per IP (in-memory)   */
/* ------------------------------------------------------------------ */
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const rateLimitHits = new Map(); // ip -> [timestamps]

function rateLimited(ip) {
  const now = Date.now();
  const hits = (rateLimitHits.get(ip) || []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (hits.length >= RATE_LIMIT_MAX) return true;
  hits.push(now);
  rateLimitHits.set(ip, hits);
  return false;
}

/* ------------------------------------------------------------------ */
/* App                                                                 */
/* ------------------------------------------------------------------ */
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));

/* Never serve the server's own files (a visitor must not be able to fetch
   server.js, package.json, .env, README, etc. through the web root). */
const BLOCKED_STATIC = new Set([
  '/server.js',
  '/package.json',
  '/package-lock.json',
  '/.env',
  '/.env.example',
  '/.gitignore',
  '/README.md',
  '/CHANGES.md',
  '/CHANGES-server.md',
]);
app.use((req, res, next) => {
  const p = req.path;
  if (BLOCKED_STATIC.has(p) || p.startsWith('/node_modules/') || p.startsWith('/.git/')) {
    return res.status(404).send('Not found');
  }
  next();
});

app.use(express.static(__dirname, { dotfiles: 'ignore', index: 'index.html' }));

/* Same-origin check: if the browser sends Origin/Referer, it must match
   this server's host. Requests with neither header (curl, tests) pass. */
function sameOrigin(req) {
  const origin = req.get('origin');
  const referer = req.get('referer');
  const host = req.get('host') || '';
  if (origin) {
    try {
      if (new URL(origin).host !== host) return false;
    } catch (e) {
      return false;
    }
  }
  if (referer) {
    try {
      if (new URL(referer).host !== host) return false;
    } catch (e) {
      return false;
    }
  }
  return true;
}

app.post('/api/contact', async (req, res) => {
  if (!sameOrigin(req)) {
    return res.status(403).json({ error: 'Request not allowed from this origin.' });
  }
  if (rateLimited(req.ip)) {
    return res.status(429).json({
      error: 'Too many messages sent. Please wait a few minutes and try again.',
    });
  }
  if (!MAIL_CONFIGURED) {
    return res.status(503).json({ error: 'Email is not configured yet' });
  }
  if (!req.body || typeof req.body !== 'object') {
    return res.status(400).json({ error: 'Invalid request.' });
  }
  const checked = validateInquiry(req.body);
  if (checked.error) {
    return res.status(400).json({ error: checked.error });
  }
  try {
    const transport = createTransport();
    await transport.sendMail(buildMail(checked.value));
    return res.json({ ok: true });
  } catch (err) {
    console.error('[syvok] mail send failed:', err && err.message ? err.message : err);
    return res.status(500).json({
      error: 'Could not send your message. Please try again later.',
    });
  }
});

/* ------------------------------------------------------------------ */
/* Test-mail mode: `npm run test-mail`                                 */
/* ------------------------------------------------------------------ */
async function testMail() {
  if (!MAIL_CONFIGURED) {
    console.log(
      'Email is not configured yet. Set GMAIL_USER and GMAIL_APP_PASSWORD ' +
      'in .env (see .env.example) and try again.'
    );
    process.exitCode = 1;
    return;
  }
  try {
    const transport = createTransport();
    const info = await transport.sendMail({
      from: '"Syvok" <' + GMAIL_USER + '>',
      to: MAIL_TO,
      subject: 'Syvok test email',
      text: 'This is a test email from the Syvok inquiry form server.\n' +
        'Sent: ' + karachiTime(new Date()) + ' (Asia/Karachi)\n',
    });
    console.log('Test email sent to ' + MAIL_TO + ' (message id: ' + (info.messageId || 'n/a') + ')');
  } catch (err) {
    console.error('Test email failed:', err && err.message ? err.message : err);
    process.exitCode = 1;
  }
}

if (process.argv.includes('--test-mail')) {
  testMail().then(() => process.exit(process.exitCode || 0));
} else if (require.main === module) {
  app.listen(PORT, () => {
    console.log('[syvok] serving ' + __dirname + ' on http://localhost:' + PORT);
    if (MAIL_CONFIGURED) {
      console.log('[syvok] mail configured: inquiries go to ' + MAIL_TO);
    } else {
      console.log(
        '[syvok] Email is not configured yet. To enable the inquiry form, ' +
        'create a Gmail App Password (Google 2-Step Verification, then ' +
        'myaccount.google.com/apppasswords), copy .env.example to .env and ' +
        'set GMAIL_USER + GMAIL_APP_PASSWORD, then restart the server. ' +
        'Until then the form answers {error:"Email is not configured yet"}.'
      );
    }
  });
}

module.exports = app;
