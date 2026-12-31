const {checkTcpWithRetries} = require('./tcp-monitor');

const AGENT_URLS = {s4: 'https://s4.logixy.net/lw-status/probe', s3: 'https://s3.logixy.net:8443/lw-status/probe'};
const clients = new Map();

const requestAgent = async (source, path, data, timeout = 65000, signal) => {
  const url = AGENT_URLS[source];
  if (!url) throw new Error('Unknown probe');
  // ADC uses the Cloud Function's own identity, never a shared password.
  if (!clients.has(source)) {
    const {GoogleAuth} = require('google-auth-library');
    clients.set(source, new GoogleAuth().getIdTokenClient(url)
        .catch((error) => { clients.delete(source); throw error; }));
  }
  const client = await clients.get(source);
  const response = await client.request({url: url.replace(/\/probe$/, path), method: 'POST',
    data, timeout, signal, retry: false, maxRedirects: 0,
  });
  return response.data;
};

const remoteProbe = async (server, config, source, signal) => {
  const result = await requestAgent(source, '/probe', {host: server.host, port: Number(server.port),
    timeout: config.timeout || 1000, checkAttempts: config.checkAttempts || 3}, 65000, signal);
  if (!result || !['Online', 'Offline'].includes(result.available) ||
      !Number.isInteger(result.attemptsUsed) || result.attemptsUsed < 1 || result.attemptsUsed > 5 ||
      (result.available === 'Online' && (!Number.isFinite(result.latency) || result.latency < 0)) ||
      (result.available === 'Offline' && (result.latency !== null ||
        !/^[A-Z\d_]{1,64}$/.test(result.failureReason)))) {
    throw new Error('Invalid fallback response');
  }
  return {available: result.available, latency: result.latency,
    attemptsUsed: result.attemptsUsed, failureReason: result.failureReason || null};
};

const checkWithFallback = async (server, config, {
  direct = checkTcpWithRetries, remote = remoteProbe, live = false,
} = {}) => {
  const sources = ['s4', 's3'].filter((source) => server[`fallbackVia${source.toUpperCase()}`] === true);
  const controller = new AbortController();
  const primary = direct(server, config, {signal: controller.signal});
  if (!live || !sources.length) {
    const result = await primary;
    if (result.available === 'Online' || !sources.length) return {...result, checkSource: 'direct'};
  }
  const checks = sources.map(async (checkSource) => {
    try { return {...await remote(server, config, checkSource, controller.signal), checkSource}; }
    catch { return {available: 'Unknown', checkSource, failureReason: 'FALLBACK_UNAVAILABLE'}; }
  });
  // Live views only need one successful handshake. History retains all observations.
  if (live) {
    const candidates = [primary.then(result => ({...result, checkSource: 'direct'})), ...checks];
    const winner = await Promise.any(candidates.map(async (pending) => {
      const check = await pending;
      if (check.available !== 'Online') throw new Error('No successful handshake');
      return check;
    })).catch(() => null);
    if (winner) {
      controller.abort();
      return winner.checkSource === 'direct' ? winner : {...winner, fallbackChecks: [winner]};
    }
  }
  const result = await primary;
  const fallbackChecks = await Promise.all(checks);
  const confirmed = fallbackChecks.find((check) => check.available === 'Online') ||
    fallbackChecks.find((check) => check.available === 'Offline');
  if (!confirmed) {
    // A broken second observer cannot confirm an outage. Preserve the failed
    // direct observation but exclude this unknown result from uptime/outages.
    return {available: 'Unknown', latency: null, attemptsUsed: result.attemptsUsed,
      failureReason: 'FALLBACK_UNAVAILABLE', checkSource: 'direct', directCheck: result, fallbackChecks};
  }
  return {...confirmed, directCheck: result, fallbackChecks};
};

module.exports = {checkWithFallback, remoteProbe, requestAgent, AGENT_URLS};
