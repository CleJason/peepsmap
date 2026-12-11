const COLORS = ['#4ade80', '#60a5fa', '#f472b6', '#facc15', '#c084fc', '#fb923c'];

let map;
let markers = new Map();
let tripLayer = null;
let selectedPersonId = null;
let selectedTripId = null;
let peopleCache = [];
let didInitialFit = false;

const $ = (id) => document.getElementById(id);

function personColor(idx) {
  return COLORS[idx % COLORS.length];
}

function initials(name) {
  return String(name || '?').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?';
}

function timeAgo(iso) {
  const sec = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.round(min / 60)}h ago`;
}

function fmtClock(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function fmtDate(ts) {
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function initMap() {
  if (map) return;
  map = L.map('map', { zoomControl: false }).setView([39.5, -98.35], 4);
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19,
    maxNativeZoom: 18,
    detectRetina: true,
    attribution: 'Esri World Imagery',
  }).addTo(map);
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19,
    maxNativeZoom: 18,
    detectRetina: true,
    opacity: 0.75,
  }).addTo(map);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
}

function fitAllPeople() {
  if (!map || peopleCache.length === 0) return;
  if (peopleCache.length === 1) {
    map.setView([peopleCache[0].lat, peopleCache[0].lon], 15);
    return;
  }
  const bounds = L.latLngBounds(peopleCache.map((p) => [p.lat, p.lon]));
  map.fitBounds(bounds, { padding: [50, 50], maxZoom: 16 });
}

function avatarHtml(p, idx, cls) {
  if (p.avatarUrl) {
    return `<img class="${cls} avatar-img" src="${p.avatarUrl}" alt="${initials(p.name)}">`;
  }
  return `<div class="${cls}" style="background:${personColor(idx)}">${initials(p.name)}</div>`;
}

function renderMarkers() {
  if (!map) return;
  const activeIds = new Set(peopleCache.map((p) => p.id));
  for (const [id, marker] of markers.entries()) {
    if (!activeIds.has(id)) {
      marker.remove();
      markers.delete(id);
    }
  }

  peopleCache.forEach((p, idx) => {
    const mph = p.speedMph ?? 0;
    const moving = mph >= 2;
    const color = personColor(idx);
    const html = `
      <div class="peep-marker">
        ${avatarHtml(p, idx, 'peep-dot')}
        <div class="peep-badge ${moving ? 'moving' : ''}">${p.name} · ${mph} mph</div>
      </div>`;
    const icon = L.divIcon({ className: '', html, iconSize: [0, 0] });

    if (markers.has(p.id)) {
      const m = markers.get(p.id);
      m.setLatLng([p.lat, p.lon]);
      m.setIcon(icon);
    } else {
      const m = L.marker([p.lat, p.lon], { icon }).addTo(map);
      m.on('click', () => selectPerson(p.id, true));
      markers.set(p.id, m);
    }
  });

  if (!didInitialFit && peopleCache.length > 0) {
    fitAllPeople();
    didInitialFit = true;
  }
}

function renderPeopleList() {
  const root = $('people-list');
  root.innerHTML = '';
  if (peopleCache.length === 0) {
    root.innerHTML = '<div class="muted">No tracked people found yet.</div>';
    return;
  }

  peopleCache.forEach((p, idx) => {
    const mph = p.speedMph ?? 0;
    const moving = mph >= 2;
    const card = document.createElement('div');
    card.className = `person-card ${p.id === selectedPersonId ? 'active' : ''}`;
    const bat = p.battery !== null ? ` · ${p.battery}%` : '';
    const stateLabel = moving ? 'Moving' : (p.state === 'not_home' ? 'Away' : p.state);
    const addrHtml = p.address ? `<div class="person-addr" title="${p.address}">${p.address}</div>` : '';
    card.innerHTML = `
      <div class="person-top">
        ${avatarHtml(p, idx, 'avatar')}
        <div class="person-meta">
          <div class="person-name">${p.name}</div>
          <div class="person-sub">${stateLabel}${bat} · ${timeAgo(p.lastUpdated)}</div>
          ${addrHtml}
        </div>
        <div class="speed-pill ${moving ? 'moving' : ''}">${mph} mph</div>
      </div>`;
    card.onclick = () => selectPerson(p.id, true);
    root.appendChild(card);
  });
}

function drawTripOnMap(trip) {
  if (tripLayer) {
    tripLayer.remove();
    tripLayer = null;
  }
  if (!trip || !trip.points || trip.points.length < 2) return;
  const line = L.polyline(trip.points, { color: '#4ade80', weight: 4, opacity: 0.9 });
  const start = L.circleMarker(trip.points[0], { radius: 6, color: '#ffffff', fillColor: '#60a5fa', fillOpacity: 1, weight: 2 });
  const end = L.circleMarker(trip.points[trip.points.length - 1], { radius: 6, color: '#ffffff', fillColor: '#4ade80', fillOpacity: 1, weight: 2 });
  tripLayer = L.layerGroup([line, start, end]).addTo(map);
  map.fitBounds(line.getBounds(), { padding: [50, 50], maxZoom: 16 });
}

async function loadTrips(personId) {
  if (!personId) return;
  const person = peopleCache.find((p) => p.id === personId);
  $('trips-owner').textContent = person ? person.name : '';

  const res = await fetch(`/api/trips?personId=${encodeURIComponent(personId)}`);
  if (res.status === 401) return showLogin();
  const data = await res.json();
  const root = $('trips-list');
  root.innerHTML = '';

  if (!data.trips || data.trips.length === 0) {
    root.innerHTML = '<div class="muted">No trips recorded yet for this person.</div>';
    return;
  }

  for (const t of data.trips) {
    const card = document.createElement('div');
    card.className = `trip-card ${t.id === selectedTripId ? 'active' : ''}`;
    card.innerHTML = `
      <div class="trip-header">
        <span class="trip-time">${fmtDate(t.startTs)} · ${fmtClock(t.startTs)} – ${t.active ? 'Now' : fmtClock(t.endTs)}</span>
        ${t.active ? '<span class="speed-pill moving">Live</span>' : ''}
      </div>
      <div class="trip-stats">
        <div class="stat-box"><div class="stat-val">${t.miles}</div><div class="stat-lbl">Miles</div></div>
        <div class="stat-box"><div class="stat-val">${t.durationMin}m</div><div class="stat-lbl">Time</div></div>
        <div class="stat-box"><div class="stat-val">${t.avgMph}</div><div class="stat-lbl">Avg mph</div></div>
        <div class="stat-box"><div class="stat-val">${t.topMph}</div><div class="stat-lbl">Top mph</div></div>
      </div>
      <div class="trip-route">
        <div><strong>From:</strong> ${t.startAddress}</div>
        <div><strong>To:</strong> ${t.endAddress}</div>
      </div>`;
    card.onclick = () => {
      selectedTripId = t.id;
      drawTripOnMap(t);
      loadTrips(personId);
    };
    root.appendChild(card);
  }
}

function selectPerson(id, panToPerson = false) {
  selectedPersonId = id;
  selectedTripId = null;
  if (tripLayer) {
    tripLayer.remove();
    tripLayer = null;
  }
  renderPeopleList();
  loadTrips(id);
  if (panToPerson && map) {
    const p = peopleCache.find((x) => x.id === id);
    if (p) map.setView([p.lat, p.lon], Math.max(map.getZoom(), 15));
  }
}

async function refreshPeople() {
  try {
    const res = await fetch('/api/people');
    if (res.status === 401) return showLogin();
    const data = await res.json();

    const banner = $('config-banner');
    if (!data.configured) {
      banner.textContent = 'Set HA_URL and HA_TOKEN in your container environment to connect Home Assistant.';
      banner.classList.remove('hidden');
      $('status-line').textContent = 'Waiting for HA config';
    } else if (data.error) {
      banner.textContent = `Home Assistant error: ${data.error}`;
      banner.classList.remove('hidden');
      $('status-line').textContent = 'HA connection error';
    } else {
      banner.classList.add('hidden');
      $('status-line').textContent = `${data.people.length} tracked · Live`;
    }

    peopleCache = data.people || [];
    if (!selectedPersonId && peopleCache.length > 0) {
      selectedPersonId = peopleCache[0].id;
    }
    renderPeopleList();
    renderMarkers();
    if (selectedPersonId) await loadTrips(selectedPersonId);
  } catch {
    $('status-line').textContent = 'Reconnecting…';
  }
}

function showLogin() {
  $('app').classList.add('hidden');
  $('login-screen').classList.remove('hidden');
}

function showApp(authRequired) {
  $('login-screen').classList.add('hidden');
  $('app').classList.remove('hidden');
  if (authRequired) $('logout-btn').classList.remove('hidden');
  initMap();
  refreshPeople();
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').classList.add('hidden');
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: $('login-user').value, password: $('login-pass').value }),
  });
  const data = await res.json();
  if (!res.ok) {
    $('login-error').textContent = data.error || 'Sign in failed';
    $('login-error').classList.remove('hidden');
    return;
  }
  showApp(true);
});

$('logout-btn').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  showLogin();
});

$('fit-btn').addEventListener('click', fitAllPeople);

(async function boot() {
  const res = await fetch('/api/me');
  const session = await res.json();
  if (!session.authenticated) {
    showLogin();
  } else {
    showApp(session.authRequired);
  }
  setInterval(() => {
    if (!$('app').classList.contains('hidden')) refreshPeople();
  }, 10000);
})();
