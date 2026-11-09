/**
 * Syvok — inquiry form as a Netlify Function.
 *
 * Same behaviour as server.js (same validation rules, same mail, same JSON
 * answers) so the site's form works unchanged: it already POSTs to
 * /api/contact, and netlify.toml rewrites that to this function on the same
 * domain — so the submit stays same-origin, no CORS, no client-code change.
 *
 * server.js is NOT used in production on Netlify. It stays in the project
 * only for local testing (`npm start` on localhost).
 *
 * This file is self-contained on purpose (it does not require server.js):
 * Netlify bundles only this file and what it requires.
 *
 * Environment (set in the Netlify dashboard — Site settings → Environment
 * variables — never in a file in the deploy folder):
 *   GMAIL_USER          Gmail address that sends the mail (required)
 *   GMAIL_APP_PASSWORD  Gmail App Password, 16 chars (required)
 *   MAIL_TO             Where inquiries go (default: subhan.khan138765@gmail.com)
 *   SMTP_HOST / SMTP_PORT / SMTP_SECURE
 *                       Test overrides only — default is smtp.gmail.com:465.
 *
 * Limits of this version (honest):
 * - Rate limit is per-instance in-memory. Serverless functions do not share
 *   memory between invocations, so a burst spread across cold starts can
 *   slip past the 5-per-15-minutes cap. It still stops a burst hitting one
 *   warm instance. For a small contact form this is fine.
 * - Netlify Functions time out after 10 seconds on the free plan. A Gmail
 *   send normally takes 1–3 seconds.
 */
'use strict';

const nodemailer = require('nodemailer');

const MAIL_TO = process.env.MAIL_TO || 'subhan.khan138765@gmail.com';
const GMAIL_USER = process.env.GMAIL_USER || '';
const GMAIL_APP_PASSWORD = process.env.GMAIL_APP_PASSWORD || '';
const MAIL_CONFIGURED = Boolean(GMAIL_USER && GMAIL_APP_PASSWORD);

/* ------------------------------------------------------------------ */
/* Mail transport (same as server.js)                                  */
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
/* Helpers (same as server.js)                                         */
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
/* Rate limit: 5 POSTs per 15 minutes per IP — per-instance only.      */
/* Serverless functions do not share memory between invocations, so    */
/* this stops a burst on one warm instance, not a distributed burst.   */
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

function clientIp(event) {
  const headers = event.headers || {};
  const forwarded = headers['x-forwarded-for'] || headers['X-Forwarded-For'] || '';
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return headers['client-ip'] || headers['Client-Ip'] || 'unknown';
}

/* Same-origin check: if the browser sends Origin/Referer, it must match
   this site's host. With the netlify.toml rewrite, /api/contact is served
   from the site's own domain, so a real form submit passes. Requests with
   neither header (curl, tests) pass. */
function sameOrigin(event) {
  const headers = event.headers || {};
  const host = headers.host || '';
  const origin = headers.origin || '';
  const referer = headers.referer || '';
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

function json(statusCode, obj) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(obj),
  };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method not allowed.' });
  }
  if (!sameOrigin(event)) {
    return json(403, { error: 'Request not allowed from this origin.' });
  }
  if (rateLimited(clientIp(event))) {
    return json(429, {
      error: 'Too many messages sent. Please wait a few minutes and try again.',
    });
  }
  if (!MAIL_CONFIGURED) {
    return json(503, { error: 'Email is not configured yet' });
  }
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch (e) {
    return json(400, { error: 'Invalid request.' });
  }
  if (!body || typeof body !== 'object') {
    return json(400, { error: 'Invalid request.' });
  }
  const checked = validateInquiry(body);
  if (checked.error) {
    return json(400, { error: checked.error });
  }
  try {
    const transport = createTransport();
    await transport.sendMail(buildMail(checked.value));
    return json(200, { ok: true });
  } catch (err) {
    console.error('[syvok] mail send failed:', err && err.message ? err.message : err);
    return json(500, {
      error: 'Could not send your message. Please try again later.',
    });
  }
};
