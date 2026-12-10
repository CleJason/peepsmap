const http = require('http');
const fs = require('fs');
const path = require('path');
const { getConfig, ensureDataDir } = require('./lib/config');
const { authenticate, getSession, makeSessionCookie, clearSessionCookie } = require('./lib/auth');
const { fetchHomeAssistantPeople } = require('./lib/ha');
const { TripStore } = require('./lib/trips');

const PUB = path.join(__dirname, 'public');
const VERSION = require('./package.json').version;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(data));
}

function readJsonBody(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function createApp(customConfig) {
  const config = customConfig || getConfig();
  ensureDataDir();
  const store = new TripStore(config.dataDir, { nominatimEnabled: config.nominatimEnabled });

  let snapshot = {
    configured: Boolean(config.haUrl && config.haToken),
    error: null,
    people: [],
    updatedAt: null,
  };

  async function pollOnce() {
    const result = await fetchHomeAssistantPeople(config);
    if (!result.error && result.people.length > 0) {
      await store.ingestPeople(result.people);
    }
    const avatarsDir = path.join(config.dataDir, 'avatars');
    for (const p of result.people) {
      const slug = p.id.replace(/^person\./, '').toLowerCase();
      const hasLocal = ['.png', '.jpg', '.jpeg', '.webp'].some((ext) => fs.existsSync(path.join(avatarsDir, `${slug}${ext}`)));
      p.avatarUrl = (hasLocal || p.entityPicture) ? `/api/avatar?personId=${encodeURIComponent(p.id)}` : null;
    }
    snapshot = {
      configured: result.configured,
      error: result.error,
      people: result.people,
      updatedAt: new Date().toISOString(),
    };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname === '/healthz') {
      return sendJson(res, 200, {
        status: 'ok',
        version: VERSION,
        haConfigured: snapshot.configured,
        peopleCount: snapshot.people.length,
        time: new Date().toISOString(),
      });
    }

    if (url.pathname === '/api/me' && req.method === 'GET') {
      const session = getSession(req, config);
      return sendJson(res, 200, session);
    }

    if (url.pathname === '/api/login' && req.method === 'POST') {
      if (config.usersInvalid) {
        return sendJson(res, 401, { error: 'PEEPS_USERS is set but unreadable. Use name:passcode,name2:passcode2' });
      }
      if (!config.users.length) {
        return sendJson(res, 200, { ok: true, user: { username: 'family', displayName: 'Family' } });
      }
      try {
        const body = await readJsonBody(req);
        const user = authenticate(body.username, body.password, config.users);
        if (!user) return sendJson(res, 401, { error: 'Invalid username or passcode' });
        const isSecure = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket.encrypted);
        return sendJson(res, 200, { ok: true, user }, {
          'Set-Cookie': makeSessionCookie(user, config.sessionSecret, isSecure),
        });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (url.pathname === '/api/logout' && req.method === 'POST') {
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
    }

    if (url.pathname.startsWith('/api/')) {
      const session = getSession(req, config);
      if (!session.authenticated) {
        return sendJson(res, 401, { error: 'Authentication required' });
      }

      if (url.pathname === '/api/people' && req.method === 'GET') {
        if (!snapshot.updatedAt && config.haUrl && config.haToken) {
          await pollOnce();
        }
        return sendJson(res, 200, {
          configured: snapshot.configured,
          error: snapshot.error,
          updatedAt: snapshot.updatedAt,
          people: snapshot.people,
        });
      }

      if (url.pathname === '/api/trips' && req.method === 'GET') {
        const personId = url.searchParams.get('personId') || '';
        return sendJson(res, 200, {
          personId,
          trips: personId ? store.getTrips(personId) : [],
        });
      }

      if (url.pathname === '/api/avatar' && req.method === 'GET') {
        const personId = url.searchParams.get('personId') || '';
        const slug = personId.replace(/^person\./, '').replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase();
        const avatarsDir = path.join(config.dataDir, 'avatars');
        for (const ext of ['.png', '.jpg', '.jpeg', '.webp']) {
          const localFile = path.join(avatarsDir, `${slug}${ext}`);
          if (fs.existsSync(localFile)) {
            const ct = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
            res.writeHead(200, { 'Content-Type': ct, 'Cache-Control': 'public, max-age=300' });
            return res.end(fs.readFileSync(localFile));
          }
        }
        const person = snapshot.people.find((p) => p.id === personId);
        if (person?.entityPicture && config.haUrl && config.haToken) {
          try {
            const picUrl = person.entityPicture.startsWith('http')
              ? person.entityPicture
              : `${config.haUrl}${person.entityPicture}`;
            const imgRes = await fetch(picUrl, {
              headers: { Authorization: `Bearer ${config.haToken}` },
              signal: AbortSignal.timeout(5000),
            });
            if (imgRes.ok) {
              const buf = Buffer.from(await imgRes.arrayBuffer());
              res.writeHead(200, {
                'Content-Type': imgRes.headers.get('content-type') || 'image/jpeg',
                'Cache-Control': 'public, max-age=300',
              });
              return res.end(buf);
            }
          } catch {}
        }
        res.writeHead(404);
        return res.end();
      }

      return sendJson(res, 404, { error: 'Not found' });
    }

    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const file = path.normalize(path.join(PUB, rel));
    if (!file.startsWith(PUB)) {
      res.writeHead(403);
      return res.end();
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        return res.end('Not found');
      }
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      // Versioned asset URLs, so a CDN or browser can't serve the previous release's files.
      if (rel === 'index.html') {
        return res.end(data.toString('utf8').replace(/"\/(app\.js|style\.css)"/g, `"/$1?v=${VERSION}"`));
      }
      res.end(data);
    });
  });

  return { server, config, store, pollOnce };
}

if (require.main === module) {
  const { server, config, pollOnce } = createApp();
  pollOnce();
  const timer = setInterval(pollOnce, config.pollMs);
  timer.unref();
  server.listen(config.port, () => {
    console.log(`peepsmap ${VERSION} listening on :${config.port}`);
    console.log(config.usersInvalid
      ? 'PEEPS_USERS is set but no login could be read: sign-in is locked. Use name:passcode,name2:passcode2'
      : `logins loaded: ${config.users.length}${config.users.length ? '' : ' (no passcode required)'}`);
  });
}

module.exports = { createApp };
