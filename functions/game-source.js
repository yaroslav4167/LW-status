const https = require('node:https');

const validateGames = (data) => {
  if (!data || typeof data !== 'object' || !data.servers || typeof data.servers !== 'object' || Array.isArray(data.servers) ||
      !['online', 'slots', 'record', 'recordday'].every((key) => Number.isFinite(data[key]) && data[key] >= 0) ||
      Object.values(data.servers).some((server) => !server || typeof server.status !== 'string' ||
        (server.status === 'online' && (!Number.isFinite(server.online) || !Number.isFinite(server.slots) || server.online < 0 || server.slots < 0)))) {
    throw new Error('Invalid game statistics');
  }
  return data;
};

const fetchGames = ({lookup, signal} = {}) => new Promise((resolve, reject) => {
  let timer;
  const request = https.get('https://logixy.net/monAJAX/cache/cache.json?nocache=' + Date.now(),
      {lookup, signal}, (response) => {
        let body = '';
        response.on('data', (chunk) => {
          body += chunk;
          if (Buffer.byteLength(body) > 1024 * 1024) request.destroy(new Error('Game response too large'));
        });
        response.on('error', (error) => { clearTimeout(timer); reject(error); });
        response.on('end', () => {
          clearTimeout(timer);
          try {
            if (response.statusCode !== 200) throw new Error('Game API error');
            resolve(validateGames(JSON.parse(body)));
          } catch (error) { reject(error); }
        });
      });
  timer = setTimeout(() => request.destroy(new Error('Game API timeout')), 10000);
  request.on('error', (error) => { clearTimeout(timer); reject(error); });
});

module.exports = {fetchGames, validateGames};
