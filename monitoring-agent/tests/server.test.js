const {test} = require('node:test');
const assert = require('node:assert/strict');
const {publicIp, resolvePublic, createServer} = require('../server');

test('rejects private, loopback, metadata, IPv4-mapped, multicast and mixed DNS answers', async () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.0.1',
    '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', '224.0.0.1']) {
    assert.equal(publicIp(address), false, address);
  }
  assert.equal(publicIp('8.8.8.8'), true);
  assert.equal(publicIp('2606:4700:4700::1111'), true);
  await assert.rejects(resolvePublic('example.net', async () => [
    {address: '8.8.8.8', family: 4}, {address: '127.0.0.1', family: 4},
  ]));
  assert.equal(await resolvePublic('example.net', async () => [{address: '8.8.8.8', family: 4}]), '8.8.8.8');
});

test('requires verified approved identity before performing TCP checks and uses a pinned public address', async (t) => {
  const calls = [];
  const server = createServer({audience: 'https://example.net/probe', serviceAccounts: ['runtime@example.net'],
    verify: async token => ({email: token === 'valid' ? 'runtime@example.net' : 'other@example.net', email_verified: true}),
    resolve: async () => '8.8.8.8', probe: async (...args) => {
      calls.push(args); return {available: 'Online', latency: 12, attemptsUsed: 1, failureReason: null};
    }});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const url = `http://127.0.0.1:${server.address().port}/lw-status/probe`;
  const options = {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({host: 'example.net', port: 443, timeout: 1000, checkAttempts: 3})};
  assert.equal((await fetch(url, options)).status, 401);
  assert.equal((await fetch(url, {...options, headers: {...options.headers, Authorization: 'Bearer other'}})).status, 403);
  assert.equal(calls.length, 0);
  const result = await fetch(url, {...options, headers: {...options.headers, Authorization: 'Bearer valid'}});
  assert.equal(result.status, 200);
  assert.equal((await result.json()).available, 'Online');
  assert.equal(calls[0][0].host, '8.8.8.8');
  assert.equal((await fetch(url, {...options, headers: {...options.headers, Authorization: 'Bearer valid'},
    body: JSON.stringify({host: 'example.net', port: 0, timeout: 1000, checkAttempts: 3})})).status, 400);
});
