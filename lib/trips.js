const fs = require('fs');
const path = require('path');

const EARTH_RADIUS_MILES = 3958.7613;
const TRIP_IDLE_MS = 4 * 60 * 1000;
const STALE_SPEED_MS = 2 * 60 * 1000;
const MIN_MOVE_MPH = 2.0;
const MIN_STEP_MILES = 0.015;
const MIN_TRIP_MILES = 0.1;
const MAX_TRIPS_PER_PERSON = 100;
const MAX_POINTS_PER_TRIP = 600;

function haversineMiles(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_MILES * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

class TripStore {
  constructor(dataDir, { nominatimEnabled = true } = {}) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'trips.json');
    this.geoCachePath = path.join(dataDir, 'geocache.json');
    this.nominatimEnabled = nominatimEnabled;
    this.lastGeocodeAt = 0;
    this.state = { active: {}, trips: {}, latest: {} };
    this.geoCache = {};
    this.load();
  }

  load() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        this.state = {
          active: parsed.active || {},
          trips: parsed.trips || {},
          latest: parsed.latest || {},
        };
      } catch {
        this.state = { active: {}, trips: {}, latest: {} };
      }
    }
    if (fs.existsSync(this.geoCachePath)) {
      try {
        this.geoCache = JSON.parse(fs.readFileSync(this.geoCachePath, 'utf8'));
      } catch {
        this.geoCache = {};
      }
    }
  }

  save() {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.filePath);
  }

  saveGeoCache() {
    const tmp = `${this.geoCachePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.geoCache));
    fs.renameSync(tmp, this.geoCachePath);
  }

  async reverseGeocode(lat, lon) {
    const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
    if (this.geoCache[key]) return this.geoCache[key];
    const fallback = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    if (!this.nominatimEnabled) return fallback;

    const now = Date.now();
    if (now - this.lastGeocodeAt < 1100) return fallback;
    this.lastGeocodeAt = now;

    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=16`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'peepsmap/0.2 (self-hosted)' },
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return fallback;
      const data = await res.json();
      const addr = data.address || {};
      const road = [addr.house_number, addr.road].filter(Boolean).join(' ');
      const place = addr.city || addr.town || addr.village || addr.suburb || addr.county || '';
      const label = [road, place].filter(Boolean).join(', ') || data.display_name?.split(',').slice(0, 2).join(',') || fallback;
      this.geoCache[key] = label;
      this.saveGeoCache();
      return label;
    } catch {
      return fallback;
    }
  }

  async ingestPeople(people, nowMs = Date.now()) {
    let changed = false;

    for (const person of people) {
      const prev = this.state.latest[person.id];
      const ts = Number.isFinite(Date.parse(person.lastUpdated)) ? Date.parse(person.lastUpdated) : nowMs;

      let speedMph = person.speedMph;
      if (speedMph === null && prev) {
        const dtHrs = (ts - prev.ts) / 3600000;
        if (dtHrs > 0 && dtHrs < 0.25) {
          const dist = haversineMiles(prev.lat, prev.lon, person.lat, person.lon);
          speedMph = round1(dist / dtHrs);
        } else {
          speedMph = 0;
        }
      }
      if (speedMph === null) speedMph = 0;

      const isStale = nowMs - ts > STALE_SPEED_MS;
      if (isStale) speedMph = 0;

      const stepMiles = prev ? haversineMiles(prev.lat, prev.lon, person.lat, person.lon) : 0;
      const moving = !isStale && (speedMph >= MIN_MOVE_MPH || stepMiles >= MIN_STEP_MILES);

      let active = this.state.active[person.id];
      if (moving) {
        if (!active) {
          const startPoint = prev ? { lat: prev.lat, lon: prev.lon, ts: prev.ts, mph: prev.mph || 0 } : { lat: person.lat, lon: person.lon, ts, mph: speedMph };
          active = {
            id: `${person.id}:${startPoint.ts}`,
            personId: person.id,
            personName: person.name,
            startTs: startPoint.ts,
            lastMoveTs: ts,
            miles: 0,
            topMph: speedMph,
            points: [startPoint],
            startAddress: null,
            endAddress: null,
          };
          this.state.active[person.id] = active;
          changed = true;
        }

        const lastPt = active.points[active.points.length - 1];
        const segMiles = haversineMiles(lastPt.lat, lastPt.lon, person.lat, person.lon);
        if (segMiles >= 0.003 || ts - lastPt.ts >= 15000) {
          active.miles += segMiles;
          active.topMph = Math.max(active.topMph, speedMph);
          active.lastMoveTs = ts;
          if (active.points.length < MAX_POINTS_PER_TRIP) {
            active.points.push({ lat: person.lat, lon: person.lon, ts, mph: speedMph });
          } else {
            active.points[active.points.length - 1] = { lat: person.lat, lon: person.lon, ts, mph: speedMph };
          }
          changed = true;
        }
      } else if (active && nowMs - active.lastMoveTs >= TRIP_IDLE_MS) {
        await this.finalizeTrip(person.id, active);
        changed = true;
      }

      this.state.latest[person.id] = {
        lat: person.lat,
        lon: person.lon,
        ts,
        mph: speedMph,
      };
      person.speedMph = round1(speedMph);
      person.moving = moving;
      person.address = await this.reverseGeocode(person.lat, person.lon);
    }

    if (changed) this.save();
  }

  async finalizeTrip(personId, active) {
    delete this.state.active[personId];
    if (active.miles < MIN_TRIP_MILES || active.points.length < 2) return null;

    const first = active.points[0];
    const last = active.points[active.points.length - 1];
    const endTs = active.lastMoveTs || last.ts;
    const durationMin = Math.max(1, Math.round((endTs - active.startTs) / 60000));
    const durationHrs = Math.max(1 / 60, (endTs - active.startTs) / 3600000);
    const avgMph = round1(active.miles / durationHrs);

    const startAddress = await this.reverseGeocode(first.lat, first.lon);
    const endAddress = await this.reverseGeocode(last.lat, last.lon);

    const trip = {
      id: active.id,
      personId: active.personId,
      personName: active.personName,
      startTs: active.startTs,
      endTs,
      durationMin,
      miles: round2(active.miles),
      avgMph,
      topMph: round1(active.topMph),
      startAddress,
      endAddress,
      points: active.points.map((p) => [p.lat, p.lon]),
    };

    if (!this.state.trips[personId]) this.state.trips[personId] = [];
    this.state.trips[personId].unshift(trip);
    this.state.trips[personId] = this.state.trips[personId].slice(0, MAX_TRIPS_PER_PERSON);
    return trip;
  }

  getTrips(personId) {
    const completed = this.state.trips[personId] || [];
    const active = this.state.active[personId];
    if (!active || active.points.length < 2) return completed;

    const now = Date.now();
    const durationMin = Math.max(1, Math.round((now - active.startTs) / 60000));
    const durationHrs = Math.max(1 / 60, (now - active.startTs) / 3600000);
    const liveTrip = {
      id: active.id,
      personId: active.personId,
      personName: active.personName,
      active: true,
      startTs: active.startTs,
      endTs: now,
      durationMin,
      miles: round2(active.miles),
      avgMph: round1(active.miles / durationHrs),
      topMph: round1(active.topMph),
      startAddress: 'In progress…',
      endAddress: 'Live',
      points: active.points.map((p) => [p.lat, p.lon]),
    };
    return [liveTrip, ...completed];
  }
}

module.exports = { TripStore, haversineMiles };
