# Syvok — deploy to Netlify (site + working contact form)

This folder is the whole deploy: the one-page site (index.html at the root),
the contact-form backend as a Netlify Function, a sitemap and robots.txt.
Nothing in the site itself was changed to make the form work.

## What the form is now

- `netlify/functions/contact.js` — the form handler. Same validation, same
  mail, same answers as `server.js` (which stays in this folder for LOCAL
  testing only — Netlify never runs it).
- `netlify.toml` — rewrites `/api/contact` to the function on the same
  domain, so the form's existing code works unchanged. No CORS, no
  client-side edits.
- The Gmail login lives in the Netlify dashboard (Site settings →
  Environment variables): `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `MAIL_TO`.
  There is NO `.env` file in this folder, and there must never be one in
  a deploy — see the warning below.

## Deploy (Netlify CLI — 5 minutes)

Plain drag-and-drop does NOT deploy the function (static files only).
Use the CLI instead — it is one command once installed.

1. Unzip this folder. Open a terminal inside it.
2. `npm install` — installs nodemailer (the function needs it) and
   express (the local server).
3. `npm install -g netlify-cli` — once, on this machine.
4. `netlify login` — once; it opens the browser to approve.
5. `netlify deploy --prod` — first time it asks to create a new site;
   say yes, let it use the settings from netlify.toml. It prints the
   live URL (something like `https://syvok-xxxx.netlify.app`).
6. Set the three environment variables, either in the dashboard
   (Site settings → Environment variables) or:
   `netlify env:set GMAIL_USER you@gmail.com`
   `netlify env:set GMAIL_APP_PASSWORD "xxxx xxxx xxxx xxxx"`
   `netlify env:set MAIL_TO subhan.khan138765@gmail.com`
   Then redeploy so they take effect: `netlify deploy --prod`
7. Open the live site, open the contact popup, submit the form. It
   should show "The conversation begins." and the mail lands in the
   MAIL_TO inbox with the visitor as Reply-To.

## Before you deploy — the .env warning

- To test locally: copy `.env.example` to `.env`, fill in the Gmail
  App Password, run `npm start`, open http://localhost:3000 and submit
  the form. (App Password: Google 2-Step Verification on, then
  myaccount.google.com/apppasswords → Mail → "Syvok website".)
- **DELETE `.env` (or move it out of this folder) before running
  `netlify deploy`.** Anything in the folder gets uploaded — a real
  `.env` would publish the Gmail App Password. The production
  credentials live in the Netlify dashboard, not in a file.

## After deploy — fix the placeholder domain

`sitemap.xml` and `robots.txt` use `https://syvok.netlify.app` as a
placeholder. After the deploy, replace it with the real URL Netlify
gave you (or the custom domain, if one is connected) in BOTH files,
then redeploy (`netlify deploy --prod`). The site's og:image, canonical
and JSON-LD URLs are still relative (`/`) — they can go absolute in
the same pass once the domain is final.

## If the form says "Failed to send your message"

- Env vars not set (or set after the last deploy — redeploy).
- Wrong App Password (16 characters; a normal Gmail password does not
  work — it must be an App Password from 2-Step Verification).
- 2-Step Verification not on for that Gmail account.

## Honest limits of this version

- Free tier: 125,000 function calls/month, 10 seconds per call. A
  Gmail send takes 1–3 seconds. A contact form will never come close.
- Rate limit (5 submits / 15 min / IP) is per-instance in serverless
  functions — it stops a burst on one warm instance, not a spread-out
  burst. Fine for a small contact form.
- `server.js` is still here for local testing only. On Netlify it is
  just a file (robots.txt asks crawlers not to index it).

## Tested (Nov 9, 2026, local `netlify dev` + fake SMTP)

- Function handler: 405 / 400 / 403 / 429 / 503 / 200 all correct;
  exactly 3 mails captured for 3 good submits, 0 for the bad ones.
- Real browser, real popup form: submit → POST /api/contact → 200 →
  "The conversation begins." → mail captured with the right subject,
  To and Reply-To.
- `netlify.toml` rewrite verified live (GET /api/contact → 405 from
  the function, not a 404).
- sitemap.xml parses as valid XML; robots.txt serves.
- Function bundles with esbuild (nodemailer inlined, 406 KB).
- NOT verified: the deploy on Netlify's own servers, and real Gmail
  sending (needs her App Password + dashboard env vars).
