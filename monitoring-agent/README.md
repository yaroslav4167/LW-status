# Backup monitoring observers

The s4 observer uses `https://s4.logixy.net/lw-status/probe`; s3 uses
`https://s3.logixy.net:8443/lw-status/probe` because another application owns
443 there. `/games` fetches the existing fixed Logixy game JSON source.
`/health` is public; all checks require a Google-signed service-account ID token
with the observer's `/probe` URL as audience. Only the configured runtime and
deployment service accounts are accepted. There are no shared passwords or keys.

Per-device **If direct checks fail, retry through s4/s3** checkboxes opt into
fallback. They default to off. Scheduled collection checks directly first and
runs selected backups in parallel only after direct attempts fail. Any successful
backup yields Online, with `directCheck`, `fallbackChecks`, and `checkSource`
retained in history. Live `/api` starts the direct and selected remote checks
together, returns the first successful observer
and cancels outstanding checks for that device; scheduled history records all
observer results. If all selected observers are unavailable, the
result is Unknown, excluded from uptime and outages. An observer that completes
a TCP check and reports Offline is a real failed observation.

The admin **Test checks without saving** button probes direct and selected
observers independently, without changing configuration or history. It requires
the same enabled administrator membership as all configuration operations.
Global game fallback checkboxes apply to both `/api/games` and scheduled player
collection. Enabled game observers start on direct failure or after one second
without a result. The first valid response wins, including a late direct response.
The existing Logixy JSON shape is retained with additive
`_monitoring.source` metadata. No zero players are fabricated on collection errors.

The agent accepts configured public hostnames/IPs and TCP ports rather than a
fixed inventory. Private, loopback, link-local, multicast and other non-public
destinations are rejected, including mixed public/private DNS results. Validated
addresses are pinned before connection. The TCP endpoint only opens/closes a
connection; it never forwards caller-supplied traffic. The games endpoint accepts
no URL and only fetches the existing Logixy API. Response sizes, deadlines,
connection attempts and simultaneous requests are bounded. Agents bind loopback,
run as a sandboxed dynamic system user, and sit behind existing lighttpd TLS.

For installation, bundle `monitoring-agent/` (excluding node_modules/tests) plus
`functions/tcp-monitor.js` and `functions/game-source.js`, extract into
`/opt/lw-status-probe`, then run `monitoring-agent/install-remote.sh s4` or `s3`
as root. Node 18+ and npm are required; a pure-JavaScript production dependency
bundle may replace npm. Provision the existing hostname's valid TLS certificate
first. s3 needs a certificate for s3.logixy.net and an accessible 8443 port;
existing 443 services are untouched. Certificate renewal reloads lighttpd.
The deployment script installs the dedicated service and validates lighttpd
before reload. Check public `/lw-status/health` and ensure unsigned POSTs get 401.

The **Monitoring probes and Firebase route incident** workflow uses existing
trusted project ADC to test both observers, enable them for the three affected
s2 devices/game collection, or preview/apply/restore the explicitly requested
2026-12-01 Firebase route incident correction. History correction is bounded by
an explicit cutoff and reviewed counts. Only named devices with recorded TCP
timeouts are marked Online, and only missing player counts are set to zero.
Changes retain correction metadata, atomic per-sample originals and a backup run
under `historyCorrections`. Restore refuses to overwrite later sample edits.
