const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { toMph, extractPeopleFromStates } = require('../lib/ha');
const { TripStore } = require('../lib/trips');
const { authenticate, signToken, verifyToken } = require('../lib/auth');
const { parseUsers, getConfig } = require('../lib/config');
const { createApp } = require('../server');

test('toMph converts m/s to mph', () => {
  assert.equal(toMph(0), 0);
  assert.equal(toMph(10), 22.4);
  assert.equal(toMph(null), null);
});

test('extractPeopleFromStates resolves tracker speed and battery', () => {
  const states = [
    {
      entity_id: 'person.alex',
      state: 'not_home',
      last_updated: '2026-12-09T20:00:00Z',
      attributes: {
        friendly_name: 'Alex',
        source: 'device_tracker.alex_phone',
        latitude: 40.0,
        longitude: -75.0,
        gps_accuracy: 12,
      },
    },
    {
      entity_id: 'device_tracker.alex_phone',
      state: 'not_home',
      last_updated: '2026-12-09T20:00:05Z',
      attributes: { speed: 15, course: 90, gps_accuracy: 8 },
    },
    {
      entity_id: 'sensor.alex_phone_battery_level',
      state: '84',
      attributes: {},
    },
  ];
  const people = extractPeopleFromStates(states);
  assert.equal(people.length, 1);
  assert.equal(people[0].name, 'Alex');
  assert.equal(people[0].speedMph, 33.6);
  assert.equal(people[0].battery, 84);
  assert.equal(people[0].accuracyM, 8);
});

test('TripStore clamps stale speed readings (>2m old) to 0 mph', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peeps-stale-'));
  try {
    const store = new TripStore(dir, { nominatimEnabled: false });
    const now = Date.now();
    const stale = new Date(now - 5 * 60 * 1000).toISOString();
    const people = [
      { id: 'person.alex', name: 'Alex', lat: 40.0, lon: -75.0, speedMph: 6.7, lastUpdated: stale },
    ];
    await store.ingestPeople(people, now);
    assert.equal(people[0].speedMph, 0);
    assert.equal(people[0].moving, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TripStore logs and finalizes trips and persists to disk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peeps-test-'));
  try {
    const store = new TripStore(dir, { nominatimEnabled: false });
    const t0 = Date.parse('2026-12-09T12:00:00Z');

    await store.ingestPeople([
      { id: 'person.alex', name: 'Alex', lat: 40.0, lon: -75.0, speedMph: 0, lastUpdated: new Date(t0).toISOString() },
    ], t0);
    await store.ingestPeople([
      { id: 'person.alex', name: 'Alex', lat: 40.01, lon: -75.0, speedMph: 35, lastUpdated: new Date(t0 + 60000).toISOString() },
    ], t0 + 60000);
    await store.ingestPeople([
      { id: 'person.alex', name: 'Alex', lat: 40.02, lon: -75.0, speedMph: 45, lastUpdated: new Date(t0 + 120000).toISOString() },
    ], t0 + 120000);

    // Live trip should appear while active
    const live = store.getTrips('person.alex');
    assert.equal(live.length, 1);
    assert.equal(live[0].active, true);
    assert.equal(live[0].topMph, 45);
    assert.ok(live[0].miles > 1.0);

    // Idle for 5 minutes finalizes the trip
    await store.ingestPeople([
      { id: 'person.alex', name: 'Alex', lat: 40.02, lon: -75.0, speedMph: 0, lastUpdated: new Date(t0 + 420000).toISOString() },
    ], t0 + 420000);

    const store2 = new TripStore(dir, { nominatimEnabled: false });
    const saved = store2.getTrips('person.alex');
    assert.equal(saved.length, 1);
    assert.equal(saved[0].active, undefined);
    assert.equal(saved[0].topMph, 45);
    assert.ok(saved[0].miles > 1.0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auth and HTTP endpoints enforce login when PEEPS_USERS is set', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peeps-http-'));
  const users = parseUsers('alex:secret123');
  assert.ok(authenticate('Alex', 'secret123', users));
  assert.equal(authenticate('Alex', 'wrong', users), null);
  const tok = signToken({ u: 'alex', d: 'Alex', exp: Date.now() + 60000 }, 'k');
  assert.equal(verifyToken(tok, 'k').u, 'alex');

  const { server } = createApp({
    port: 0,
    dataDir: dir,
    haUrl: '',
    haToken: '',
    pollMs: 60000,
    users,
    sessionSecret: 'test-secret',
    nominatimEnabled: false,
    haEntities: [],
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const h = await fetch(`${base}/healthz`);
    assert.equal(h.status, 200);

    const unauth = await fetch(`${base}/api/people`);
    assert.equal(unauth.status, 401);

    const login = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alex', password: 'secret123' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    const authed = await fetch(`${base}/api/people`, { headers: { Cookie: cookie } });
    assert.equal(authed.status, 200);
    const body = await authed.json();
    assert.equal(body.configured, false);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('static files are not cached and asset URLs carry the version', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peeps-cache-'));
  const { server } = createApp({
    port: 0, dataDir: dir, haUrl: '', haToken: '', pollMs: 60000,
    users: [], sessionSecret: 'test-secret', nominatimEnabled: false, haEntities: [],
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const { version } = require('../package.json');
  try {
    const html = await (await fetch(`${base}/`)).text();
    assert.ok(html.includes(`"/app.js?v=${version}"`));
    assert.ok(html.includes(`"/style.css?v=${version}"`));
    const js = await fetch(`${base}/app.js?v=${version}`);
    assert.equal(js.status, 200);
    assert.equal(js.headers.get('cache-control'), 'no-cache');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an unreadable PEEPS_USERS locks the app instead of opening it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peeps-locked-'));
  const before = process.env.PEEPS_USERS;
  process.env.PEEPS_USERS = 'alex 1234';
  const config = { ...getConfig(), dataDir: dir, haUrl: '', haToken: '', sessionSecret: 'test-secret' };
  if (before === undefined) delete process.env.PEEPS_USERS;
  else process.env.PEEPS_USERS = before;
  assert.equal(config.usersInvalid, true);
  const { server } = createApp(config);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/people`)).status, 401);
    const login = await fetch(`${base}/api/login`, { method: 'POST', body: '{}' });
    assert.equal(login.status, 401);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
