const {test} = require('node:test');
const assert = require('node:assert/strict');
const {INCIDENT_FROM, INCIDENT_DEVICES, incidentPatch} = require('../incident-corrections');
const ids = [...INCIDENT_DEVICES];
const sample = () => ({timestamp: INCIDENT_FROM, players: null, equipment: [
  {id: ids[0], available: 'Offline', failureReason: 'ETIMEDOUT', latency: null},
  {id: 'unrelated', available: 'Offline', failureReason: 'ETIMEDOUT', latency: null},
]});

test('incident correction is bounded and changes only named devices and missing player counts', () => {
  const data = sample();
  const result = incidentPatch(data, INCIDENT_FROM + 300000, 'backup-run', 42);
  assert.equal(result.fields.equipment[0].available, 'Online');
  assert.equal(result.fields.equipment[0].correction.originalAvailable, 'Offline');
  assert.deepEqual(result.fields.equipment[1], data.equipment[1]);
  assert.equal(result.fields.players, 0);
  assert.equal(result.fields.playerCorrection.originalPlayers, null);
  assert.equal(data.equipment[0].available, 'Offline');
  assert.equal(incidentPatch({...data, timestamp: INCIDENT_FROM - 1}, INCIDENT_FROM, 'run'), null);
  assert.equal(incidentPatch({...data, timestamp: INCIDENT_FROM + 1}, INCIDENT_FROM, 'run'), null);
});

test('preserves real player counts, existing corrections and unrelated failure reasons; reruns are idempotent', () => {
  const data = sample();
  data.players = 5;
  data.equipment[0].failureReason = 'ECONNREFUSED';
  assert.equal(incidentPatch(data, INCIDENT_FROM, 'run'), null);
  data.equipment[0].failureReason = 'ETIMEDOUT';
  const result = incidentPatch(data, INCIDENT_FROM, 'run');
  assert.equal(result.fields.players, 5);
  assert.equal(incidentPatch({...data, ...result.fields}, INCIDENT_FROM, 'run'), null);
});
