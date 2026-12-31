const {test} = require('node:test');
const assert = require('node:assert/strict');
const {checkWithFallback} = require('../fallback-monitor');
const {gamesWithFallback} = require('../game-monitor');

const online = {available: 'Online', latency: 12, attemptsUsed: 1, failureReason: null};
const offline = {available: 'Offline', latency: null, attemptsUsed: 3, failureReason: 'ETIMEDOUT'};
const games = {online: 0, slots: 20, record: 5, recordday: 0, servers: {test: {status: 'online', online: 0, slots: 20}}};

test('successful direct checks never invoke a backup, even when enabled', async () => {
  const result = await checkWithFallback({fallbackViaS4: true}, {}, {direct: async () => online,
    remote: async () => { assert.fail('unexpected remote request'); }});
  assert.equal(result.checkSource, 'direct');
});

test('legacy devices keep direct behavior and selected sources alone are called', async () => {
  const calls = [];
  const deps = {direct: async () => offline, remote: async (_, __, source) => { calls.push(source); return online; }};
  assert.equal((await checkWithFallback({}, {}, deps)).available, 'Offline');
  assert.deepEqual(calls, []);
  const result = await checkWithFallback({fallbackViaS3: true}, {}, deps);
  assert.deepEqual(calls, ['s3']);
  assert.equal(result.available, 'Online');
  assert.equal(result.checkSource, 's3');
  assert.deepEqual(result.directCheck, offline);
});

test('one reachable observer wins; unavailable backups are unknown, never invented outages', async () => {
  const device = {fallbackViaS4: true, fallbackViaS3: true};
  for (const first of [offline, null]) {
    const result = await checkWithFallback(device, {}, {direct: async () => offline,
      remote: async (_, __, source) => {
        if (source === 's3') return online;
        if (!first) throw new Error('agent unreachable');
        return first;
      }});
    assert.equal(result.checkSource, 's3');
    assert.equal(result.available, 'Online');
  }
  const result = await checkWithFallback(device, {}, {direct: async () => offline, remote: async () => { throw new Error(); }});
  assert.equal(result.available, 'Unknown');
  assert.equal(result.failureReason, 'FALLBACK_UNAVAILABLE');
});

test('live status cancels a stalled observer once another confirms Online', async () => {
  let cancelled = false;
  let directCancelled = false;
  const result = await checkWithFallback({fallbackViaS4: true, fallbackViaS3: true}, {}, {
    live: true,
    direct: (_, __, {signal}) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => { directCancelled = true; reject(signal.reason); });
    }),
    remote: async (_, __, source, signal) => {
      if (source === 's4') return online;
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => { cancelled = true; reject(signal.reason); });
      });
    },
  });
  assert.equal(cancelled, true);
  assert.equal(directCancelled, true);
  assert.equal(result.checkSource, 's4');
  assert.equal(result.available, 'Online');
  assert.deepEqual(result.fallbackChecks, [{...online, checkSource: 's4'}]);
});

test('a live direct success wins without waiting for the configured observer', async () => {
  let started = false;
  const result = await checkWithFallback({fallbackViaS4: true}, {}, {
    live: true, direct: async () => online,
    remote: (_, __, source, signal) => new Promise((resolve, reject) => {
      started = true;
      signal.addEventListener('abort', () => reject(signal.reason));
    }),
  });
  assert.equal(started, true);
  assert.equal(result.checkSource, 'direct');
});

test('live status waits for a second opinion on failure and history retains both checks', async () => {
  const server = {fallbackViaS4: true, fallbackViaS3: true};
  const deps = {direct: async () => offline, remote: async (_, __, source) => {
    if (source === 's4') return offline;
    await new Promise((resolve) => setImmediate(resolve));
    return online;
  }};
  assert.equal((await checkWithFallback(server, {}, {...deps, live: true})).available, 'Online');
  assert.equal((await checkWithFallback(server, {}, deps)).fallbackChecks.length, 2);
  const failure = await checkWithFallback(server, {}, {...deps, live: true, remote: async () => offline});
  assert.equal(failure.available, 'Offline');
  assert.equal(failure.fallbackChecks.length, 2);
});

test('confirmed failures stay offline; unexpected direct errors propagate as monitoring errors', async () => {
  const result = await checkWithFallback({fallbackViaS4: true}, {}, {direct: async () => offline, remote: async () => offline});
  assert.equal(result.available, 'Offline');
  await assert.rejects(checkWithFallback({fallbackViaS4: true}, {}, {direct: async () => { throw new Error('bad config'); }}));
});

test('games use direct data when available and configured backups on malformed or unavailable direct data', async () => {
  const selected = [];
  const remote = async (source) => { selected.push(source); return games; };
  assert.equal((await gamesWithFallback({gameFallbackViaS4: true}, {direct: async () => games, remote})).source, 'direct');
  assert.deepEqual(selected, []);
  const result = await gamesWithFallback({gameFallbackViaS3: true}, {direct: async () => ({}), remote});
  assert.equal(result.source, 's3');
  assert.equal(result.data.online, 0);
  assert.deepEqual(selected, ['s3']);
  await assert.rejects(gamesWithFallback({}, {direct: async () => { throw new Error(); }, remote}));
});

test('a configured observer can beat a stalled direct game request and cancel it', async () => {
  let cancelled = false;
  const result = await gamesWithFallback({gameFallbackViaS3: true}, {
    delayMs: 1,
    direct: ({signal}) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => { cancelled = true; reject(signal.reason); });
    }),
    remote: async () => games,
  });
  assert.equal(result.source, 's3');
  assert.equal(cancelled, true);
});

test('a slow direct game response still works when the observer fails', async () => {
  let finish;
  const result = await gamesWithFallback({gameFallbackViaS4: true}, {
    delayMs: 1,
    direct: () => new Promise((resolve) => { finish = resolve; }),
    remote: async () => { setImmediate(finish, games); throw new Error('unavailable'); },
  });
  assert.equal(result.source, 'direct');
});

test('game fallback accepts a working observer when the other is down; all failures remain unavailable', async () => {
  const config = {gameFallbackViaS4: true, gameFallbackViaS3: true};
  const deps = {direct: async () => { throw new Error(); }, remote: async (source) => {
    if (source === 's4') throw new Error();
    return games;
  }};
  assert.equal((await gamesWithFallback(config, deps)).source, 's3');
  await assert.rejects(gamesWithFallback(config, {...deps, remote: async () => ({online: 0})}));
});
