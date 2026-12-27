#!/usr/bin/env bash
# Zero-downtime isolated deployment for myaccount ERP v2 on Ubuntu VPS (Port 3001 + Subdomain)
# NEVER modifies port 3000 / PM2 'eta-usi' / easyaccountindia.tech Nginx site.
set -euo pipefail

APP_DIR="/var/www/myaccount-erp-v2"
SUBDOMAIN="${1:-erp.easyaccountindia.tech}"

echo "=== 1. Ensuring isolated directories & storage vault ==="
mkdir -p "${APP_DIR}/storage/uploads" /var/backups/myaccount-postgres /var/log/pm2

cd "${APP_DIR}"
echo "=== 2. Installing dependencies & building Next.js production app ==="
npm install --legacy-peer-deps
npm run build

echo "=== 2b. Upgrading local VPS PostgreSQL non-accounting tables to jsonb + pgvector ==="
if [ -f "${APP_DIR}/deploy/migrate-jsonb-vector.mjs" ]; then
  if command -v apt-get >/dev/null 2>&1 && ! dpkg -s postgresql-18-pgvector >/dev/null 2>&1; then
    echo "Installing postgresql-18-pgvector for local VPS pgvector HNSW search..."
    DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1 || true
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql-18-pgvector >/dev/null 2>&1 || true
  fi
  node "${APP_DIR}/deploy/migrate-jsonb-vector.mjs" || echo "WARN: migrate-jsonb-vector.mjs skipped (check DATABASE_URL / pgvector)"
fi

echo "=== 3. Starting / Reloading isolated PM2 process (myaccount-v2 on 127.0.0.1:3001) ==="
pm2 delete myaccount-v2 >/dev/null 2>&1 || true
pm2 start "${APP_DIR}/deploy/ecosystem.config.cjs" --update-env
pm2 save

for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:3001/api/health >/dev/null 2>&1; then
    echo "Verified http://127.0.0.1:3001/api/health OK!"
    break
  fi
  sleep 1
done

echo "=== 4. Writing isolated Nginx server block for ${SUBDOMAIN} ==="
sed "s/erp\.easyaccountindia\.tech/${SUBDOMAIN}/g" "${APP_DIR}/deploy/nginx-subdomain.conf" \
  > "/etc/nginx/sites-available/${SUBDOMAIN}"
ln -sf "/etc/nginx/sites-available/${SUBDOMAIN}" "/etc/nginx/sites-enabled/${SUBDOMAIN}"
if [ -d "/etc/letsencrypt/live/${SUBDOMAIN}" ] && command -v certbot >/dev/null 2>&1; then
  certbot --nginx --reinstall --redirect --non-interactive -d "${SUBDOMAIN}" || true
fi

nginx -t
systemctl reload nginx

echo "=== 5. Installing nightly 12:00 AM IST (18:30 UTC) PostgreSQL -> Neon backup cron ==="
chmod +x "${APP_DIR}/deploy/backup-postgres.sh" "${APP_DIR}/deploy/vps-deploy.sh"
(crontab -l 2>/dev/null | grep -v "backup-postgres.sh" || true; echo "30 18 * * * /bin/bash ${APP_DIR}/deploy/backup-postgres.sh >> /var/log/myaccount-pg-backup.log 2>&1") | crontab -

echo "DONE: ${SUBDOMAIN} proxied to 127.0.0.1:3001 (existing easyaccountindia.tech on :3000 untouched)."
