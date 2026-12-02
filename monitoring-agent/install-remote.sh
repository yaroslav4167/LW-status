#!/bin/sh
# Run as root after extracting the tracked agent/shared files into
# /opt/lw-status-probe. No private keys or shared secrets are provisioned.
set -eu
probe_name="$1"
case "$probe_name" in s3) probe_port=':8443';; s4) probe_port='';; *) exit 2;; esac
cd /opt/lw-status-probe/monitoring-agent
if command -v npm >/dev/null 2>&1; then
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund
else
  # The dependency bundle contains only portable JavaScript. It may be supplied
  # with the release on hosts which have Node but no npm.
  node -e 'require("google-auth-library"); require("ipaddr.js")'
fi
cat > /etc/lw-status-probe.conf <<EOF
PROBE_AUDIENCE=https://${probe_name}.logixy.net${probe_port}/lw-status/probe
PROBE_SERVICE_ACCOUNTS=lw-status@appspot.gserviceaccount.com,firebase-adminsdk-mo3db@lw-status.iam.gserviceaccount.com
EOF
chmod 644 /etc/lw-status-probe.conf
install -m 644 lw-status-probe.service /etc/systemd/system/lw-status-probe.service
if [ -f /etc/lighttpd/conf-enabled/30-lw-status-probe.conf ]; then
  cp /etc/lighttpd/conf-enabled/30-lw-status-probe.conf /etc/lighttpd/conf-enabled/30-lw-status-probe.backup
fi
install -m 644 lighttpd.conf /etc/lighttpd/conf-enabled/30-lw-status-probe.conf
if [ "$probe_name" = s3 ]; then
  cat >> /etc/lighttpd/conf-enabled/30-lw-status-probe.conf <<'EOF'
server.modules += ( "mod_openssl" )
$SERVER["socket"] == ":8443" {
  ssl.engine = "enable"
  ssl.pemfile = "/etc/letsencrypt/live/s3.logixy.net/fullchain.pem"
  ssl.privkey = "/etc/letsencrypt/live/s3.logixy.net/privkey.pem"
}
EOF
fi
if ! lighttpd -tt -f /etc/lighttpd/lighttpd.conf; then
  rm /etc/lighttpd/conf-enabled/30-lw-status-probe.conf
  if [ -f /etc/lighttpd/conf-enabled/30-lw-status-probe.backup ]; then
    mv /etc/lighttpd/conf-enabled/30-lw-status-probe.backup /etc/lighttpd/conf-enabled/30-lw-status-probe.conf
  fi
  exit 1
fi
mkdir -p /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/lw-status-lighttpd <<'EOF'
#!/bin/sh
/usr/sbin/lighttpd -tt -f /etc/lighttpd/lighttpd.conf && /usr/bin/systemctl reload lighttpd
EOF
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/lw-status-lighttpd
systemctl daemon-reload
systemctl enable --now lw-status-probe.service
systemctl restart lw-status-probe.service
systemctl reload lighttpd
curl --fail --silent --retry 5 --retry-connrefused --retry-delay 1 http://127.0.0.1:19090/lw-status/health
