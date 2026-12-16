// Admin sign-in for the admin page and its data routes.
//
// The admin code lives in the ADMIN_CODE setting on the server, never in the code.
// After a good code, the server gives the browser a signed cookie that lasts 12 hours.
// Every /api route that is not on the public list below needs that cookie.

const crypto = require('crypto');

const COOKIE_NAME = 'admin_session';
const SESSION_MS = 12 * 60 * 60 * 1000;
const MIN_CODE_LENGTH = 8;

// A new signing key at each start. A redeploy signs everyone out, which is fine.
const SIGNING_KEY = crypto.randomBytes(32);

// Routes that visitors of the public site use. Everything else under /api is admin only.
// Paths are relative to /api. Anything not listed here is refused without a session.
const PUBLIC_ROUTES = [
  ['POST', /^\/adhesions$/],
  ['POST', /^\/messages$/],
  ['POST', /^\/volunteers$/],
  ['GET', /^\/shifts$/],
  ['POST', /^\/shifts$/],
  ['GET', /^\/cms$/],
  ['GET', /^\/projects$/],
  ['POST', /^\/projects$/],
  ['POST', /^\/projects\/\d+\/vote$/],
  ['POST', /^\/create-payment-intent$/],
  ['POST', /^\/donations\/verify$/],
  ['POST', /^\/create-checkout-session$/],
  ['POST', /^\/track$/],
  ['GET', /^\/qrcode$/],
  ['GET', /^\/config$/],
  ['POST', /^\/admin\/login$/],
  ['POST', /^\/admin\/logout$/],
  ['GET', /^\/admin\/session$/],
];

// CMS keys that must never leave the server, not even to the admin page.
const SECRET_CMS_KEYS = ['mailjet_api_key', 'mailjet_api_secret', 'stripe_secret_key'];

function sign(expires) {
  return crypto.createHmac('sha256', SIGNING_KEY).update(String(expires)).digest('base64url');
}

function sameText(a, b) {
  // Compare hashes so the check takes the same time whatever the input.
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function isAdmin(req) {
  const token = readCookie(req, COOKIE_NAME);
  if (!token) return false;
  const [expires, signature] = token.split('.');
  if (!expires || !signature) return false;
  if (!(Number(expires) > Date.now())) return false;
  return sameText(signature, sign(expires));
}

function isPublicRoute(req) {
  return PUBLIC_ROUTES.some(([method, pattern]) => method === req.method && pattern.test(req.path));
}

// Wrong codes: at most 10 per address in 15 minutes.
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 10;
const fails = new Map();

function isBlocked(ip) {
  const entry = fails.get(ip);
  if (!entry) return false;
  if (Date.now() - entry.first > WINDOW_MS) {
    fails.delete(ip);
    return false;
  }
  return entry.count >= MAX_FAILS;
}

function addFail(ip) {
  const entry = fails.get(ip);
  if (!entry || Date.now() - entry.first > WINDOW_MS) fails.set(ip, { first: Date.now(), count: 1 });
  else entry.count += 1;
}

function cookieFlags(req) {
  return 'Path=/; HttpOnly; SameSite=Strict' + (req.secure ? '; Secure' : '');
}

function setupAdminAuth(app) {
  // The site runs behind one proxy (Traefik). This gives the real visitor address and https flag.
  app.set('trust proxy', 1);

  app.post('/api/admin/login', (req, res) => {
    const expected = process.env.ADMIN_CODE || '';
    if (expected.length < MIN_CODE_LENGTH) {
      return res.status(503).json({ error: "Le code admin n'est pas configuré sur le serveur." });
    }
    const ip = req.ip || 'unknown';
    if (isBlocked(ip)) {
      return res.status(429).json({ error: 'Trop de codes faux. Réessayez dans 15 minutes.' });
    }
    const given = (req.body && req.body.code) || '';
    if (!sameText(given, expected)) {
      addFail(ip);
      return res.status(401).json({ error: 'Code incorrect.' });
    }
    fails.delete(ip);
    const expires = Date.now() + SESSION_MS;
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=${expires}.${sign(expires)}; Max-Age=${SESSION_MS / 1000}; ${cookieFlags(req)}`);
    res.json({ ok: true });
  });

  app.post('/api/admin/logout', (req, res) => {
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Max-Age=0; ${cookieFlags(req)}`);
    res.json({ ok: true });
  });

  app.get('/api/admin/session', (req, res) => {
    res.json({ admin: isAdmin(req) });
  });

  // Guard for every other /api route.
  app.use('/api', (req, res, next) => {
    if (isPublicRoute(req) || isAdmin(req)) return next();
    res.status(401).json({ error: 'Connexion admin requise.' });
  });
}

module.exports = { setupAdminAuth, isAdmin, SECRET_CMS_KEYS };
