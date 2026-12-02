const {fetchGames, validateGames} = require('./game-source');
const {requestAgent} = require('./fallback-monitor');

const remoteGames = async (source) => validateGames(await requestAgent(source, '/games', {}, 20000));

async function gamesWithFallback(config = {}, {direct = fetchGames, remote = remoteGames} = {}) {
  try { return {data: validateGames(await direct()), source: 'direct'}; } catch { /* Try configured observers. */ }
  const sources = ['s4', 's3'].filter((source) => config[`gameFallbackVia${source.toUpperCase()}`] === true);
  // Parallel backups bound the overall request time. Any real response wins.
  if (!sources.length) throw new Error('Game statistics unavailable');
  try {
    return await Promise.any(sources.map(async (source) => ({data: validateGames(await remote(source)), source})));
  } catch { throw new Error('Game statistics unavailable from all configured sources'); }
}

module.exports = {gamesWithFallback, remoteGames};
