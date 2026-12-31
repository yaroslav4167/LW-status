const {fetchGames, validateGames} = require('./game-source');
const {requestAgent} = require('./fallback-monitor');

const remoteGames = (source, signal) => requestAgent(source, '/games', {}, 20000, signal);

async function gamesWithFallback(config = {}, {direct = fetchGames, remote = remoteGames, delayMs = 1000} = {}) {
  const sources = ['s4', 's3'].filter((source) => config[`gameFallbackVia${source.toUpperCase()}`] === true);
  const controller = new AbortController();
  const {signal} = controller;
  const primary = Promise.resolve().then(() => direct({signal}))
      .then((data) => ({data: validateGames(data), source: 'direct'}));
  let timer;
  try {
    if (!sources.length) return await primary;
    // Keep a slow primary eligible if observers fail.
    const early = await Promise.race([
      primary.catch(() => null),
      new Promise((resolve) => { timer = setTimeout(resolve, delayMs, null); }),
    ]);
    if (early) return early;
    return await Promise.any([primary, ...sources.map(async (source) => ({
      data: validateGames(await remote(source, signal)), source,
    }))]);
  } catch {
    throw new Error('Game statistics unavailable from all configured sources');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

module.exports = {gamesWithFallback, remoteGames};
