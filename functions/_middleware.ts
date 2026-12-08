/**
 * The access gate — CLAUDE.md §4.
 *
 * A Cloudflare Pages Function that runs in front of EVERY request to this
 * project. An unauthenticated request never receives page HTML, never receives
 * an asset, never receives anything but the gate screen below. That is the
 * whole point of doing this here rather than in the client: with a client-side
 * gate the content ships regardless and the lock is decorative.
 *
 * Two environment variables, both encrypted, both set in the Cloudflare Pages
 * dashboard and never in this repo (§4.3):
 *
 *   GATE_PASSWORD  the shared passphrase
 *   GATE_SECRET    32 random bytes, hex — signs the session cookie
 *
 * Rotating GATE_PASSWORD takes effect on the next request with no rebuild.
 * Rotating GATE_SECRET additionally invalidates every existing session, which
 * is how you evict everyone at once.
 *
 * v3.7 — the gate screen is now the public entry page (landing/landing.html):
 * a short description of SunRey, a register-interest form, and the access-code
 * form. It still embeds no site content. Three things pass unauthenticated:
 *
 *   POST /__gate       the access code
 *   POST /__interest   a register-interest submission, stored in D1
 *   GET  PUBLIC_FILES  the entry page's own fonts, emblem and share image
 */

import { LANDING_TEMPLATE } from './landing';
import { WORDMARK_SVG } from './wordmark';

/** The subset of Cloudflare's D1 binding this Function uses. */
interface D1Like {
  prepare(sql: string): {
    bind(...values: unknown[]): { run(): Promise<unknown>; first<T = unknown>(): Promise<T | null> };
  };
}

interface Env {
  GATE_PASSWORD: string;
  GATE_SECRET: string;
  /**
   * D1 database `sunrey-interest`, bound in the Pages dashboard under
   * Settings → Bindings as INTEREST_DB. Optional at the type level so a missing
   * binding produces a polite "try again shortly", never a crash.
   */
  INTEREST_DB?: D1Like;
  /**
   * Resend API key (Settings → Variables and Secrets, type Secret). When set,
   * each new registration is added to the "SunRey Founding Members" segment
   * and fires the event that starts the welcome automation. When absent,
   * registrations are still stored in D1 and nothing is sent.
   */
  RESEND_API_KEY?: string;
  /** Cloudflare Pages' static-asset fetcher (always present on Pages). */
  ASSETS: { fetch(request: Request): Promise<Response> };
}

/**
 * Minimal local typing for the Pages Functions runtime.
 *
 * Declared here rather than pulled from @cloudflare/workers-types: this is the
 * only Function in the project and it uses four fields. A types-only
 * dependency that has to stay version-matched with the runtime is a
 * maintenance cost with nothing to show for it at this size.
 */
type PagesContext<E> = {
  request: Request;
  env: E;
  next: () => Promise<Response>;
  /** Keeps work running after the response is returned (the Resend sync). */
  waitUntil: (promise: Promise<unknown>) => void;
};

type PagesFunctionHandler<E> = (context: PagesContext<E>) => Promise<Response>;

const COOKIE = 'sunrey_session';
const SESSION_DAYS = 30;
const FAIL_DELAY_MS = 400;

/* ---------------------------------------------------------------------------
   Session cookie: "<expiry>.<hmac>"

   The HMAC is SHA-256 over the expiry using GATE_SECRET. Nothing about the
   passphrase is stored in it. The cookie is verified, never trusted: an
   expired or badly signed value is treated exactly like no cookie at all.
   --------------------------------------------------------------------------- */

const encoder = new TextEncoder();

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sign(expiry: string, secret: string): Promise<string> {
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(expiry));
  return toHex(mac);
}

/**
 * Constant-time comparison. `crypto.subtle.timingSafeEqual` is available in
 * the Workers runtime; where it is not, fall back to an XOR accumulation that
 * touches every byte. Never `===` on a secret: a length-leaking or
 * early-exit compare on a short passphrase is a real weakness (§4.4).
 */
function timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;

  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (x: ArrayBuffer, y: ArrayBuffer) => boolean;
  };
  if (typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(a, b);
  }

  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  // Touches every byte regardless of where the first difference is.
  for (let i = 0; i < x.length; i += 1) diff |= (x[i] as number) ^ (y[i] as number);
  return diff === 0;
}

/**
 * Compare two secrets without leaking their length through the comparison.
 * Both sides are hashed first, so the timing-safe compare always runs over
 * two equal-length digests whatever the inputs were.
 */
async function secretsMatch(submitted: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(submitted)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  return timingSafeEqual(a, b);
}

async function hasValidSession(request: Request, secret: string): Promise<boolean> {
  const header = request.headers.get('Cookie');
  if (!header) return false;

  const raw = header
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE}=`));
  if (!raw) return false;

  const value = raw.slice(COOKIE.length + 1);
  const [expiry, mac] = value.split('.');
  if (!expiry || !mac) return false;

  const expiresAt = Number(expiry);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;

  const expected = await sign(expiry, secret);
  return timingSafeEqual(encoder.encode(mac).buffer as ArrayBuffer, encoder.encode(expected).buffer as ArrayBuffer);
}

async function sessionCookie(secret: string): Promise<string> {
  const expiry = String(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  const mac = await sign(expiry, secret);
  const maxAge = SESSION_DAYS * 24 * 60 * 60;
  return `${COOKIE}=${expiry}.${mac}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

/* ---------------------------------------------------------------------------
   The entry page — CLAUDE.md §11.8 (v3.7).

   landing/landing.html, inlined into functions/landing.ts by
   scripts/inline-landing.mjs. Its {{TOKENS}} are filled here, every value
   HTML-escaped. It links only to the PUBLIC_FILES below, never to site content.
   --------------------------------------------------------------------------- */

/** The only static files served without a session: the entry page's own. */
const PUBLIC_FILES = new Set([
  '/og.png',
  '/landing/emblem.png',
  // Also used as images in SunRey emails, so they must load for anyone.
  '/landing/wordmark.png',
  '/landing/wave.png',
  '/fonts/jost-latin-variable.woff2',
  '/fonts/inter-latin-variable.woff2',
  '/fonts/jetbrains-mono-latin-variable.woff2',
]);

const PRIVACY_EMAIL = 'nick@sunrey.xyz';
const CONSENT_TEXT = 'I agree to receive emails about SunRey. I can unsubscribe at any time.';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

type LandingState = {
  next: string;
  gateError?: boolean;
  registerError?: string;
  registeredName?: string;
};

function landingPage(state: LandingState): string {
  const values: Record<string, string> = {
    ROBOTS: state.next === '/' ? 'index, follow' : 'noindex, nofollow',
    WORDMARK: WORDMARK_SVG.replace('<svg ', '<svg class="wordmark" '),
    NEXT: escapeHtml(state.next),
    GATE_ERROR: state.gateError ? 'That access code is not recognized.' : '',
    REGISTER_ERROR: escapeHtml(state.registerError ?? ''),
    REGISTER_STATE: state.registeredName ? 'done' : '',
    THANKS_TITLE: state.registeredName
      ? `Welcome to SunRey, ${escapeHtml(state.registeredName)}.`
      : 'Welcome to SunRey.',
    PRIVACY_EMAIL: escapeHtml(PRIVACY_EMAIL),
  };
  return LANDING_TEMPLATE.replace(/\{\{([A-Z_]+)\}\}/g, (match, key: string) => values[key] ?? match);
}

function landingResponse(state: LandingState, status: number): Response {
  return new Response(landingPage(state), {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      Vary: 'Cookie',
      'X-Robots-Tag': state.next === '/' ? 'index, follow' : 'noindex, nofollow',
    },
  });
}

/**
 * Only same-origin absolute paths are accepted as a redirect target, so the
 * gate can never be used as an open redirect.
 */
function safeNext(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return '/';
  return value;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------------------------------------------------------------------------
   Register interest — POST /__interest

   Stores first name + email + the consent wording in D1. A repeat email
   updates the row rather than failing, so nobody is told whether an address
   is already registered. JSON for the page's own script, HTML for no-JS.
   --------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   Resend sync — runs after the response is sent (waitUntil), so a slow or
   failing Resend never delays or breaks a registration. D1 stays the record of
   truth; synced_to_esp_at marks rows that reached Resend.
   --------------------------------------------------------------------------- */

const RESEND_API = 'https://api.resend.com';
const RESEND_SEGMENT_ID = '67061b62-f48a-47d2-bfe1-6d82f31e0118'; // SunRey Founding Members (also the weekly-update audience)
const RESEND_IMPORTED_SEGMENT_ID = 'ce5b57d3-fcbc-4dd3-a116-9d63ff350922'; // SunRey Imported Contacts (invitations only)
const RESEND_SIGNUP_EVENT = 'sunrey.founding_member.registered';

async function resend(env: Env, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(RESEND_API + path, {
    method,
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function syncToResend(
  env: Env,
  email: string,
  firstName: string,
  country: string | null,
  isNew: boolean,
): Promise<void> {
  if (!env.RESEND_API_KEY) return;
  try {
    const created = await resend(env, 'POST', '/contacts', {
      email,
      first_name: firstName,
      unsubscribed: false,
      segments: [{ id: RESEND_SEGMENT_ID }],
    });

    let contactId: string;
    if (created.ok) {
      contactId = ((await created.json()) as { id: string }).id;
    } else {
      // Already a contact (for example, registered before or imported):
      // refresh the name, honour the new consent, and make sure they're in
      // the founding-member segment.
      const found = await resend(env, 'GET', `/contacts/${encodeURIComponent(email)}`);
      if (!found.ok) throw new Error(`contact lookup ${found.status} after create ${created.status}`);
      const { id } = (await found.json()) as { id: string };
      contactId = id;
      await resend(env, 'PATCH', `/contacts/${id}`, { first_name: firstName, unsubscribed: false });
      await resend(env, 'POST', `/contacts/${id}/segments/${RESEND_SEGMENT_ID}`);
    }

    // An imported contact who registers is now a founding member: take them
    // off the invitation list so they never get another "please register"
    // email. A 404 (they were never imported) is expected and ignored.
    await resend(env, 'DELETE', `/contacts/${contactId}/segments/${RESEND_IMPORTED_SEGMENT_ID}`);

    // Only a first registration starts the welcome email. Registering again
    // with the same address updates the details but sends nothing new.
    if (isNew) {
      const sent = await resend(env, 'POST', '/events/send', {
        event: RESEND_SIGNUP_EVENT,
        email,
        payload: { source: 'sunrey.xyz', country: country ?? '' },
      });
      if (!sent.ok) throw new Error(`event send ${sent.status}`);
    }

    await env.INTEREST_DB?.prepare('UPDATE registrations SET synced_to_esp_at = ?1 WHERE email = ?2')
      .bind(new Date().toISOString(), email)
      .run();
  } catch (error) {
    // Never log the address itself.
    console.error('register-interest: Resend sync failed', error instanceof Error ? error.message : 'unknown');
  }
}

async function handleInterest(
  request: Request,
  env: Env,
  url: URL,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response> {
  const wantsJson = (request.headers.get('Accept') ?? '').includes('application/json');
  const reply = (ok: boolean, name: string, error = '', status = ok ? 200 : 400): Response =>
    wantsJson
      ? new Response(JSON.stringify(ok ? { ok: true } : { ok: false, error }), {
          status,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        })
      : landingResponse({ next: '/', registeredName: ok ? name : undefined, registerError: error }, status);

  // Refuse cross-site posts: only the entry page itself submits here.
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return reply(false, '', 'Please register from www.sunrey.xyz.', 403);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return reply(false, '', 'Please enter your first name and a valid email address.');
  }

  const name = String(form.get('first_name') ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 60);
  const email = String(form.get('email') ?? '').trim().toLowerCase();

  // Honeypot: bots fill the hidden "company" field. Look successful, store nothing.
  if (String(form.get('company') ?? '').trim()) return reply(true, name || 'friend');

  if (!name || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return reply(false, '', 'Please enter your first name and a valid email address.');
  }
  if (form.get('consent') !== 'yes') {
    return reply(false, '', 'Please tick the box to agree to receive emails about SunRey.');
  }

  if (!env.INTEREST_DB) {
    console.error('register-interest: INTEREST_DB binding is missing');
    return reply(false, '', 'Registration opens shortly. Please try again in a little while.', 503);
  }

  const now = new Date().toISOString();
  const country = (request as Request & { cf?: { country?: string } }).cf?.country ?? null;
  let isNew = false;
  try {
    const existing = await env.INTEREST_DB.prepare('SELECT 1 AS found FROM registrations WHERE email = ?1')
      .bind(email)
      .first<{ found: number }>();
    isNew = !existing;
    await env.INTEREST_DB.prepare(
      `INSERT INTO registrations (email, first_name, consent_text, consented_at, country, source, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 'sunrey.xyz', ?4, ?4)
       ON CONFLICT(email) DO UPDATE SET
         first_name = excluded.first_name,
         consent_text = excluded.consent_text,
         consented_at = excluded.consented_at,
         updated_at = excluded.updated_at`,
    )
      .bind(email, name, CONSENT_TEXT, now, country)
      .run();
  } catch (error) {
    console.error('register-interest: insert failed', error instanceof Error ? error.message : 'unknown');
    return reply(false, '', 'We could not register you just now. Please try again shortly.', 500);
  }

  waitUntil(syncToResend(env, email, name, country, isNew));
  return reply(true, name);
}

/* ---------------------------------------------------------------------------
   insights.sunrey.xyz — the public article site (CLAUDE.md v3.8).

   The same Pages project answers for insights.sunrey.xyz. On that host, and
   only there, requests are served from out/_insights/ (built by
   scripts/build-insights.mjs) with no access code. Nothing else in out/ is
   reachable from that host: any path is mapped inside /_insights/, and a
   miss returns the insights 404 page, never the gated site's.
   --------------------------------------------------------------------------- */

const INSIGHTS_HOST = 'insights.sunrey.xyz';
/** Files the insights pages share with the entry page; already public on www. */
const INSIGHTS_SHARED = ['/fonts/', '/landing/'];

async function serveInsights(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const path = url.pathname;
  const asset = (p: string) => env.ASSETS.fetch(new Request(new URL(p, url.origin), { method: request.method }));
  const notFound = async () => {
    const page = await asset('/_insights/404.html');
    return new Response(page.body, {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  };

  if (path.includes('..') || path.includes('//') || path.startsWith('/_insights')) return notFound();

  if (INSIGHTS_SHARED.some((prefix) => path.startsWith(prefix))) {
    const shared = await asset(path);
    return shared.ok ? shared : notFound();
  }

  // Directory-style URLs end in "/", like the rest of the site.
  const last = path.split('/').pop() ?? '';
  if (!path.endsWith('/') && !last.includes('.')) {
    return Response.redirect(`${url.origin}${path}/${url.search}`, 301);
  }

  const response = await asset(`/_insights${path}`);
  // A redirect from the asset server would expose the internal folder name;
  // anything that isn't a straight hit is a 404 here.
  if (response.status !== 200) return notFound();

  const headers = new Headers(response.headers);
  headers.set('X-Robots-Tag', 'index, follow');
  return new Response(response.body, { status: 200, headers });
}

export const onRequest: PagesFunctionHandler<Env> = async (context) => {
  const { request, env, next } = context;
  const url = new URL(request.url);

  if (url.hostname === INSIGHTS_HOST) {
    return serveInsights(request, env, url);
  }

  if (!env.GATE_PASSWORD || !env.GATE_SECRET) {
    // Fail closed. A missing secret must never mean "let everyone in".
    return new Response('Gate is not configured.', {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  // The entry page's own files: fonts, emblem, share image. Nothing else.
  if ((request.method === 'GET' || request.method === 'HEAD') && PUBLIC_FILES.has(url.pathname)) {
    return next();
  }

  if (url.pathname === '/__interest' && request.method === 'POST') {
    return handleInterest(request, env, url, (p) => context.waitUntil(p));
  }

  // The access code (§4.4).
  if (url.pathname === '/__gate' && request.method === 'POST') {
    const form = await request.formData();
    const submitted = String(form.get('passphrase') ?? '');
    const target = safeNext(String(form.get('next') ?? '/'));

    // Never logged, never echoed back.
    if (await secretsMatch(submitted, env.GATE_PASSWORD)) {
      return new Response(null, {
        status: 303,
        headers: {
          Location: target,
          'Set-Cookie': await sessionCookie(env.GATE_SECRET),
          'Cache-Control': 'no-store',
        },
      });
    }

    // Cheap, and it makes online guessing far slower without a legitimate
    // visitor ever noticing (§4.4).
    await sleep(FAIL_DELAY_MS);
    return landingResponse({ next: target, gateError: true }, 401);
  }

  if (await hasValidSession(request, env.GATE_SECRET)) {
    return next();
  }

  // The home page is a real public page (200, indexable) so it can be shared
  // and previewed on LinkedIn and X. Every other path stays a 401.
  const target = url.pathname + url.search;
  return landingResponse({ next: target }, url.pathname === '/' ? 200 : 401);
};
