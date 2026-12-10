const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadOrCreateSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  ensureDataDir();
  const secretFile = path.join(DATA_DIR, '.session_secret');
  if (fs.existsSync(secretFile)) {
    return fs.readFileSync(secretFile, 'utf8').trim();
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretFile, secret, { mode: 0o600 });
  return secret;
}

function parseUsers(raw) {
  if (!raw || !raw.trim()) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((u) => ({
          username: String(u.username || u.name || '').trim().toLowerCase(),
          displayName: String(u.displayName || u.name || u.username || '').trim(),
          password: String(u.password || u.passcode || ''),
        })).filter((u) => u.username && u.password);
      }
      return Object.entries(parsed).map(([k, v]) => ({
        username: k.trim().toLowerCase(),
        displayName: k.trim(),
        password: String(v),
      })).filter((u) => u.username && u.password);
    } catch {
      return [];
    }
  }
  return trimmed.split(',').map((pair) => {
    const idx = pair.indexOf(':');
    if (idx <= 0) return null;
    const name = pair.slice(0, idx).trim();
    const password = pair.slice(idx + 1).trim();
    return name && password ? { username: name.toLowerCase(), displayName: name, password } : null;
  }).filter(Boolean);
}

function getConfig() {
  return {
    port: parseInt(process.env.PORT || '8080', 10),
    dataDir: DATA_DIR,
    haUrl: (process.env.HA_URL || '').replace(/\/+$/, ''),
    haToken: process.env.HA_TOKEN || '',
    pollMs: Math.max(3000, parseInt(process.env.HA_POLL_MS || '10000', 10)),
    users: parseUsers(process.env.PEEPS_USERS || ''),
    // Set but unreadable: keep the app locked instead of open.
    usersInvalid: Boolean((process.env.PEEPS_USERS || '').trim()) && !parseUsers(process.env.PEEPS_USERS).length,
    sessionSecret: loadOrCreateSecret(),
    nominatimEnabled: process.env.NOMINATIM_ENABLED !== 'false',
    haEntities: (process.env.HA_ENTITIES || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

module.exports = { getConfig, parseUsers, ensureDataDir };
