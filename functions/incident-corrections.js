const {fingerprint} = require('./history-corrections');

// A bounded, explicit operator correction, not an automatic outage classifier.
const INCIDENT_FROM = Date.parse('2026-12-01T15:15:00Z');
const INCIDENT_DEVICES = new Set(['45af2b25210e7b9d7ff87deb', '6ed7680952b65502e168c5e0', '080ba563a4f4ac34fecf9f4c']);
const fieldsOf = (sample) => ({equipment: sample.equipment ?? null,
  players: sample.players ?? null, playerCorrection: sample.playerCorrection ?? null});

function incidentPatch(sample, to, runId, now = Date.now()) {
  if (sample.timestamp < INCIDENT_FROM || sample.timestamp > to) return null;
  const ids = [];
  const equipment = Array.isArray(sample.equipment) ? sample.equipment.map((device) => {
    if (!INCIDENT_DEVICES.has(device.id) || device.correction || device.excludedFromStats ||
        !['Offline', 'Unknown'].includes(device.available) ||
        (device.failureReason !== 'ETIMEDOUT' && device.directCheck?.failureReason !== 'ETIMEDOUT')) return device;
    ids.push(device.id);
    return {...device, available: 'Online', latency: null,
      correction: {reason: 'operator-requested-online', incident: 'firebase-route-outage',
        originalAvailable: device.available, runId, correctedAt: now}};
  }) : sample.equipment ?? null;
  const zeroPlayers = sample.players === null && !sample.playerCorrection;
  if (!ids.length && !zeroPlayers) return null;
  const fields = {...fieldsOf(sample), equipment};
  if (zeroPlayers) {
    fields.players = 0;
    fields.playerCorrection = {reason: 'operator-requested-zero', originalPlayers: null,
      incident: 'firebase-route-outage', runId, correctedAt: now};
  }
  return {fields, deviceIds: ids, zeroPlayers, beforeHash: fingerprint(fieldsOf(sample)), afterHash: fingerprint(fields)};
}

module.exports = {INCIDENT_FROM, INCIDENT_DEVICES, fieldsOf, incidentPatch};
