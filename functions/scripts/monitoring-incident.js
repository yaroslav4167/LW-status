// Runs only under trusted project ADC. Never print credentials, tokens or errors
// containing HTTP request options. Every history change has an atomic backup.
const admin = require('firebase-admin');
const {GoogleAuth} = require('google-auth-library');
const {publicDevice} = require('../monitoring-config');
const {remoteProbe} = require('../fallback-monitor');
const {remoteGames} = require('../game-monitor');
const {fingerprint} = require('../history-corrections');
const {INCIDENT_FROM, INCIDENT_DEVICES, fieldsOf, incidentPatch} = require('../incident-corrections');

async function main() {
  const mode = process.env.INCIDENT_MODE || 'preview';
  if (!['preview', 'enable-probes', 'correct', 'restore', 'test'].includes(mode)) throw new Error('Invalid operation');
  admin.initializeApp({projectId: 'lw-status'});
  const db = admin.firestore();
  if (mode === 'test' || mode === 'enable-probes') {
    const auth = await new GoogleAuth({scopes: ['https://www.googleapis.com/auth/cloud-platform']}).getClient();
    const identity = await auth.request({url: 'https://cloudfunctions.googleapis.com/v1/projects/lw-status/locations/us-central1/functions/collectHistory'});
    console.log(JSON.stringify({runtimeServiceAccount: identity.data.serviceAccountEmail}));
    const inventory = await db.doc('config/servers').get();
    const devices = (inventory.data().servers || []).filter((device) => INCIDENT_DEVICES.has(publicDevice(device).id));
    if (devices.length !== 3) throw new Error('Expected three affected devices');
    // Test each observer even if the Firebase direct TCP check is successful.
    const settings = (await db.doc('config/config').get()).data() || {};
    let gameObservers = 0;
    for (const source of ['s4', 's3']) {
      try {
        const games = await remoteGames(source);
        gameObservers++;
        console.log(JSON.stringify({source, gameStatistics: 'Online', players: games.online, servers: Object.keys(games.servers).length}));
      } catch { console.log(JSON.stringify({source, gameStatistics: 'Unavailable'})); }
    }
    if (!gameObservers) throw new Error('No backup can fetch game statistics');
    for (const device of devices) {
      for (const source of ['s4', 's3']) {
        let result;
        try { result = await remoteProbe(device, settings, source); }
        catch { result = {available: 'Unknown', failureReason: 'PROBE_UNAVAILABLE'}; }
        console.log(JSON.stringify({name: device.name, source, ...result}));
        if (result.available !== 'Online') throw new Error('Backup probe did not confirm availability; refusing configuration changes');
      }
    }
    if (mode === 'enable-probes') {
      await db.runTransaction(async (transaction) => {
        const ref = db.doc('config/servers');
        const current = await transaction.get(ref);
        const settingsRef = db.doc('config/config');
        const currentSettings = await transaction.get(settingsRef);
        const changedDevices = [];
        const servers = current.data().servers.map((device) => {
          if (!INCIDENT_DEVICES.has(publicDevice(device).id)) return device;
          changedDevices.push(publicDevice(device).id);
          return {...device, fallbackViaS4: true, fallbackViaS3: true};
        });
        if (changedDevices.length !== 3) throw new Error('Inventory changed');
        transaction.update(ref, {servers});
        transaction.set(settingsRef, {...currentSettings.data(), gameFallbackViaS4: true, gameFallbackViaS3: true});
        transaction.create(db.collection('adminAudit').doc(), {uid: 'trusted-project-operator',
          email: process.env.GITHUB_ACTOR || 'trusted-project-operator', timestamp: admin.firestore.FieldValue.serverTimestamp(),
          deviceCount: servers.length, changedDevices, settingsKeys: ['gameFallbackViaS4', 'gameFallbackViaS3'], reason: 'Enable user-requested s4 and s3 fallback probes'});
      });
      console.log('Enabled s4 and s3 fallback for the three affected devices');
    }
    return;
  }
  if (mode === 'restore') {
    const runId = process.env.INCIDENT_RUN_ID || '';
    if (!/^[a-z\d_-]{10,80}$/i.test(runId)) throw new Error('Invalid backup run');
    const run = db.doc(`historyCorrections/${runId}`);
    const parent = await run.get();
    if (parent.data()?.mode !== 'firebase-route-outage') throw new Error('Not an incident correction');
    const backups = await run.collection('samples').get();
    let restored = 0;
    for (const backup of backups.docs) {
      await db.runTransaction(async (transaction) => {
        const archived = await transaction.get(backup.ref);
        const saved = archived.data();
        const target = db.doc(`history/${backup.id}`);
        const current = await transaction.get(target);
        if (!current.exists || saved.restoredAt || fingerprint(fieldsOf(current.data())) !== saved.afterHash) return;
        transaction.update(target, {...saved.beforeFields,
          playerCorrection: saved.beforeFields.playerCorrection || admin.firestore.FieldValue.delete()});
        transaction.update(backup.ref, {restoredAt: new Date()});
        restored++;
      });
    }
    console.log(JSON.stringify({runId, restored}));
    return;
  }
  const to = Number(process.env.INCIDENT_TO);
  if (!Number.isSafeInteger(to) || to < INCIDENT_FROM || to > Date.now()) throw new Error('A bounded historical cutoff is required');
  const history = await db.collection('history').where('timestamp', '>=', INCIDENT_FROM)
      .where('timestamp', '<=', to).orderBy('timestamp').limit(9000).get();
  if (history.size === 9000) throw new Error('Scan limit reached');
  const plan = history.docs.map((doc) => ({doc, patch: incidentPatch(doc.data(), to, 'preview')})).filter(({patch}) => patch);
  const report = {from: new Date(INCIDENT_FROM).toISOString(), to: new Date(to).toISOString(),
    candidateSamples: plan.length, candidateChecks: plan.reduce((n, {patch}) => n + patch.deviceIds.length, 0),
    playerZeros: plan.filter(({patch}) => patch.zeroPlayers).length};
  console.log(JSON.stringify(report));
  if (mode === 'preview' || !plan.length) return;
  if (process.env.INCIDENT_CONFIRM !== 'CORRECT_FIREBASE_ROUTE_OUTAGE' ||
      Number(process.env.INCIDENT_EXPECTED_CHECKS) !== report.candidateChecks ||
      Number(process.env.INCIDENT_EXPECTED_ZEROS) !== report.playerZeros) throw new Error('Counts must match the reviewed preview');
  const run = db.collection('historyCorrections').doc();
  await run.create({...report, mode: 'firebase-route-outage', status: 'running',
    actor: process.env.GITHUB_ACTOR || 'trusted-project-operator', createdAt: new Date()});
  console.log(JSON.stringify({backupRunId: run.id}));
  let checks = 0;
  let zeros = 0;
  try {
    for (const {doc, patch} of plan) {
      await db.runTransaction(async (transaction) => {
        const target = await transaction.get(doc.ref);
        if (!target.exists || fingerprint(fieldsOf(target.data())) !== patch.beforeHash) throw new Error('History changed after preview');
        const next = incidentPatch(target.data(), to, run.id);
        if (!next) throw new Error('Correction is no longer applicable');
        transaction.create(run.collection('samples').doc(doc.id), {timestamp: target.data().timestamp,
          beforeFields: fieldsOf(target.data()), afterHash: next.afterHash, deviceIds: next.deviceIds,
          zeroPlayers: next.zeroPlayers, createdAt: new Date()});
        transaction.update(doc.ref, next.fields);
        checks += next.deviceIds.length;
        if (next.zeroPlayers) zeros++;
      });
    }
    await run.update({status: 'completed', checks, zeros, completedAt: new Date()});
    console.log(JSON.stringify({backupRunId: run.id, checks, zeros}));
  } catch (failure) {
    await run.update({status: 'failed', checks, zeros});
    throw failure;
  }
}

if (require.main === module) main().catch((error) => {
  console.error('Incident operation failed', {code: error.code || 'OPERATION_FAILED',
    message: error.response ? 'Remote API error; see request permissions/connectivity' : error.message});
  process.exitCode = 1;
});
