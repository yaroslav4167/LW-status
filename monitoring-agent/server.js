const http = require('node:http');
const dns = require('node:dns').promises;
const net = require('node:net');
const ipaddr = require('ipaddr.js');
const {OAuth2Client} = require('google-auth-library');
const {checkTcpWithRetries} = require('./tcp-monitor');
const {fetchGames} = require('./game-source');

const error = (status, message) => Object.assign(new Error(message), {status});
const publicIp = (address) => {
  try { return ipaddr.process(address).range() === 'unicast'; } catch { return false; }
};

async function resolvePublic(host, lookup = dns.lookup) {
  let timer;
  try {
    const records = await Promise.race([
      lookup(host, {all: true}),
      new Promise((_, reject) => { timer = setTimeout(() => reject(error(503, 'DNS unavailable')), 5000); }),
    ]);
    if (!records.length || records.some(({address}) => !publicIp(address))) {
      throw error(400, 'Only public destinations are allowed');
    }
    // Pin the validated IP so DNS cannot rebind between validation and connect.
    return records.find(({family}) => family === 4)?.address || records[0].address;
  } finally { clearTimeout(timer); }
}

function validateTarget(body) {
  if (!body || typeof body.host !== 'string' || body.host.length > 253 ||
      (!net.isIP(body.host) && !body.host.split('.').every(label =>
        /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))) ||
      !Number.isInteger(body.port) || body.port < 1 || body.port > 65535 ||
      !Number.isInteger(body.timeout) || body.timeout < 100 || body.timeout > 10000 ||
      !Number.isInteger(body.checkAttempts) || body.checkAttempts < 1 || body.checkAttempts > 5) {
    throw error(400, 'Invalid TCP target or check settings');
  }
  return body;
}

const readJson = async (request) => {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > 4096) throw error(413, 'Request too large');
  }
  try { return JSON.parse(body); } catch { throw error(400, 'Invalid JSON'); }
};

function createServer({audience, serviceAccounts, verify, probe = checkTcpWithRetries,
  resolve = resolvePublic} = {}) {
  if (!audience || !serviceAccounts?.length) throw new Error('Agent identity configuration is required');
  const auth = new OAuth2Client();
  const verifyToken = verify || (async (idToken) =>
    (await auth.verifyIdToken({idToken, audience})).getPayload());
  let active = 0;
  const server = http.createServer(async (request, response) => {
    const send = (status, value) => {
      response.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'});
      response.end(JSON.stringify(value));
    };
    if (request.url === '/lw-status/health' && request.method === 'GET') {
      send(200, {ok: true}); return;
    }
    if (!['/lw-status/probe', '/lw-status/games'].includes(request.url)) { send(404, {error: 'Not found'}); return; }
    if (request.method !== 'POST') { send(405, {error: 'POST required'}); return; }
    if (active >= 100) { send(429, {error: 'Probe busy'}); return; }
    active++;
    try {
      const bearer = /^Bearer (\S{1,8192})$/.exec(request.headers.authorization || '');
      if (!bearer) throw error(401, 'Authentication required');
      let claims;
      try { claims = await verifyToken(bearer[1]); }
      catch { throw error(401, 'Invalid identity'); }
      if (claims?.email_verified !== true || !serviceAccounts.includes(claims.email)) {
        throw error(403, 'Identity not allowed');
      }
      if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) {
        throw error(415, 'JSON required');
      }
      if (request.url === '/lw-status/games') {
        await readJson(request);
        const address = await resolve('logixy.net');
        const data = await fetchGames({lookup: (_hostname, options, callback) => {
          const record = {address, family: net.isIP(address)};
          if (options.all) callback(null, [record]);
          else callback(null, record.address, record.family);
        }});
        send(200, data);
        console.log(JSON.stringify({event: 'game-statistics', available: 'Online'}));
        return;
      }
      const target = validateTarget(await readJson(request));
      const address = await resolve(target.host);
      const result = await probe({host: address, port: target.port}, target);
      send(200, result);
      console.log(JSON.stringify({event: 'tcp-check', available: result.available,
        failureReason: result.failureReason, attemptsUsed: result.attemptsUsed}));
    } catch (failure) {
      send(failure.status || 503, {error: failure.status ? failure.message : 'Probe unavailable'});
    } finally { active--; }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.timeout = 65000;
  return server;
}

if (require.main === module) {
  createServer({audience: process.env.PROBE_AUDIENCE,
    serviceAccounts: (process.env.PROBE_SERVICE_ACCOUNTS || '').split(',').filter(Boolean),
  }).listen(19090, '127.0.0.1', () => console.log('LW-status probe listening on loopback'));
}

module.exports = {publicIp, resolvePublic, validateTarget, createServer};
