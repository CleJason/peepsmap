const crypto = require('crypto');

const COOKIE_NAME = 'peeps_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function signToken(payload, secret) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const data = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function authenticate(username, password, users) {
  const norm = String(username || '').trim().toLowerCase();
  const user = users.find((u) => u.username === norm);
  if (!user) return null;
  if (!timingSafeEqualStr(password, user.password)) return null;
  return { username: user.username, displayName: user.displayName };
}

function getSession(req, config) {
  if (!config.users.length && !config.usersInvalid) {
    return { authenticated: true, authRequired: false, user: { username: 'family', displayName: 'Family' } };
  }
  const cookies = parseCookies(req.headers.cookie);
  const payload = verifyToken(cookies[COOKIE_NAME], config.sessionSecret);
  if (!payload) {
    return { authenticated: false, authRequired: true, user: null };
  }
  return { authenticated: true, authRequired: true, user: { username: payload.u, displayName: payload.d } };
}

function makeSessionCookie(user, secret, isSecure) {
  const token = signToken({ u: user.username, d: user.displayName, exp: Date.now() + SESSION_TTL_MS }, secret);
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

function clearSessionCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

module.exports = {
  signToken,
  verifyToken,
  authenticate,
  getSession,
  makeSessionCookie,
  clearSessionCookie,
};
