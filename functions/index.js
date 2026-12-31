const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');
const {createAdminHandler} = require('./admin-api');
const {publicDevice} = require('./monitoring-config');
const {historyForInventory} = require('./history-data');
const {checkWithFallback} = require('./fallback-monitor');
const {gamesWithFallback} = require('./game-monitor');

admin.initializeApp();
const db = admin.firestore();
const INTERVAL = 5 * 60 * 1000;
const RETENTION = 30 * 24 * 60 * 60 * 1000;

exports.adminApi = functions.runWith({timeoutSeconds: 180}).https.onRequest(createAdminHandler({
  db, auth: admin.auth(), logger: functions.logger,
  serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
}));

// Read configuration on every run, not once per warm function instance.
const checkServers = async ({live = false} = {}) => {
  const [configDoc, serversDoc] = await Promise.all([
    db.doc('config/config').get(), db.doc('config/servers').get(),
  ]);
  const config = configDoc.data() || {};
  const servers = (serversDoc.data() || {}).servers;
  if (!Array.isArray(servers)) {
    throw new Error('No equipment configured');
  }
  return Promise.all(servers.filter((server) => server.enabled !== false).map(async (server) => {
    const result = await checkWithFallback(server, config, {live});
    if (result.available === 'Offline') functions.logger.warn('Equipment unreachable after TCP retries', {
      id: publicDevice(server).id, attempts: result.attemptsUsed, reason: result.failureReason,
    });
    return {
      ...publicDevice(server),
      ...result,
    };
  }));
};

const checkGames = async () => gamesWithFallback((await db.doc('config/config').get()).data() || {});

exports.games = functions.runWith({timeoutSeconds: 90}).https.onRequest(async (request, response) => {
  response.set('Access-Control-Allow-Origin', '*');
  response.set('Cache-Control', 'no-store');
  try {
    const result = await checkGames();
    response.json({...result.data, _monitoring: {source: result.source}});
  } catch {
    response.status(503).json({error: 'Game statistics unavailable'});
  }
});

exports.status = functions.runWith({timeoutSeconds: 180}).https.onRequest(async (request, response) => {
  response.set('Access-Control-Allow-Origin', '*');
  try {
    response.send(await checkServers({live: true}));
  } catch (error) {
    functions.logger.error('Status check failed', error);
    response.status(503).json({error: 'Status unavailable'});
  }
});

exports.collectHistory = functions.runWith({timeoutSeconds: 180}).pubsub.schedule('every 5 minutes')
    .onRun(async (context) => {
      const timestamp = Math.floor(
          (context.timestamp ? Date.parse(context.timestamp) : Date.now()) /
          INTERVAL) * INTERVAL;
      const [equipment, games] = await Promise.all([
        checkServers().catch((error) => {
          functions.logger.error('Equipment collection failed', error);
          return null;
        }),
        checkGames().catch(() => {
          functions.logger.error('Player collection failed');
          return null;
        }),
      ]);
      // A deterministic ID prevents duplicate samples on scheduler retries.
      await db.collection('history').doc(String(timestamp)).set({
        timestamp, equipment, players: games ? games.data.online : null,
        playersSource: games ? games.source : null,
      });
    });

exports.history = functions.https.onRequest(async (request, response) => {
  response.set('Access-Control-Allow-Origin', '*');
  const days = Number(request.query.days || 1);
  if (![1, 7, 30].includes(days)) {
    response.status(400).json({error: 'Use days=1, 7 or 30'});
    return;
  }
  const to = Date.now();
  const from = to - days * 24 * 60 * 60 * 1000;
  try {
    const [snapshot, inventory] = await Promise.all([
      db.collection('history')
          .where('timestamp', '>=', from).where('timestamp', '<=', to)
          .orderBy('timestamp').limit(9000).get(),
      db.doc('config/servers').get(),
    ]);
    const visible = historyForInventory(snapshot.docs.map((doc) => doc.data()),
        (inventory.data() || {}).servers);
    // A manual refresh must reflect inventory edits, not a cached pre-deletion list.
    response.set('Cache-Control', 'no-store');
    response.json({from, to, interval: INTERVAL,
      ...visible});
  } catch (error) {
    functions.logger.error('History read failed', error);
    response.status(503).json({error: 'History unavailable'});
  }
});

exports.cleanupHistory = functions.pubsub.schedule('every 24 hours')
    .onRun(async () => {
      const cutoff = Date.now() - RETENTION;
      // Bounded batches stay below Firestore's 500-write limit.
      for (let page = 0; page < 20; page++) {
        const expired = await db.collection('history')
            .where('timestamp', '<', cutoff).limit(500).get();
        if (expired.empty) break;
        const batch = db.batch();
        expired.docs.forEach((doc) => batch.delete(doc.ref));
        await batch.commit();
        if (expired.size < 500) break;
      }
    });
