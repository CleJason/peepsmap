const MPS_TO_MPH = 2.2369362920544;

function toMph(speedMps) {
  if (speedMps === null || speedMps === undefined || speedMps === '') return null;
  const n = Number(speedMps);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * MPS_TO_MPH * 10) / 10;
}

function findBatteryForTracker(statesById, trackerId) {
  if (!trackerId) return null;
  const base = trackerId.replace(/^device_tracker\./, '');
  const candidates = [
    `sensor.${base}_battery_level`,
    `sensor.${base}_battery`,
  ];
  for (const id of candidates) {
    const ent = statesById.get(id);
    if (ent && Number.isFinite(Number(ent.state))) {
      return Math.round(Number(ent.state));
    }
  }
  return null;
}

function extractPeopleFromStates(states, allowlist = []) {
  const byId = new Map(states.map((s) => [s.entity_id, s]));
  const allow = new Set(allowlist);
  const people = [];

  for (const ent of states) {
    if (!ent.entity_id.startsWith('person.')) continue;
    if (allow.size > 0 && !allow.has(ent.entity_id)) continue;

    const attrs = ent.attributes || {};
    const sourceId = attrs.source || (Array.isArray(attrs.device_trackers) ? attrs.device_trackers[0] : null);
    const tracker = sourceId ? byId.get(sourceId) : null;
    const tAttrs = tracker?.attributes || {};

    const lat = Number(tAttrs.latitude ?? attrs.latitude);
    const lon = Number(tAttrs.longitude ?? attrs.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const speedMph = toMph(tAttrs.speed ?? attrs.speed);
    const rawAcc = tAttrs.gps_accuracy ?? attrs.gps_accuracy;
    const accuracyM = rawAcc !== null && rawAcc !== undefined && Number.isFinite(Number(rawAcc))
      ? Math.round(Number(rawAcc))
      : null;

    people.push({
      id: ent.entity_id,
      name: attrs.friendly_name || ent.entity_id.replace(/^person\./, ''),
      state: ent.state || 'unknown',
      lat,
      lon,
      speedMph,
      course: Number.isFinite(Number(tAttrs.course)) ? Number(tAttrs.course) : null,
      accuracyM,
      battery: findBatteryForTracker(byId, sourceId),
      entityPicture: attrs.entity_picture || null,
      source: sourceId || null,
      lastUpdated: tracker?.last_updated || ent.last_updated || new Date().toISOString(),
    });
  }

  return people;
}

async function fetchHomeAssistantPeople(config) {
  if (!config.haUrl || !config.haToken) {
    return { configured: false, error: 'HA_URL or HA_TOKEN not configured', people: [] };
  }
  try {
    const res = await fetch(`${config.haUrl}/api/states`, {
      headers: {
        Authorization: `Bearer ${config.haToken}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return { configured: true, error: `HA returned HTTP ${res.status}`, people: [] };
    }
    const states = await res.json();
    const people = extractPeopleFromStates(states, config.haEntities);
    return { configured: true, error: null, people };
  } catch (err) {
    return { configured: true, error: err.message || 'Failed to reach Home Assistant', people: [] };
  }
}

module.exports = { toMph, extractPeopleFromStates, fetchHomeAssistantPeople };
