# FinLedger ERP — GitHub Auto-Deploy & Hostinger Ubuntu VPS Setup Guide

## 1. GitHub Repository Secrets (`Settings -> Secrets and variables -> Actions`)
Add these 3 Repository Secrets on GitHub (`https://github.com/i4uzats011-max/Easyaccount_7_dec2026/settings/secrets/actions`):

| Secret Name | Value |
|---|---|
| `SERVER_HOST` | `200.97.180.55` |
| `SERVER_USER` | `root` |
| `SSH_PRIVATE_KEY` | Output of `cat ~/.ssh/github_actions_ed25519` from your VPS (including `-----BEGIN OPENSSH PRIVATE KEY-----` and `-----END OPENSSH PRIVATE KEY-----`) |

---

## 2. Generate SSH Key on Your Ubuntu VPS (One-Time)
Run these commands inside your VPS terminal (`root@srv2246891`):

```bash
ssh-keygen -t ed25519 -C "github-actions" -f ~/.ssh/github_actions_ed25519 -N ""
cat ~/.ssh/github_actions_ed25519.pub >> ~/.ssh/authorized_keys
chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys
cat ~/.ssh/github_actions_ed25519
```
Copy the private key printed above and paste it into the `SSH_PRIVATE_KEY` GitHub Action Secret.

---

## 3. Environment File Setup on VPS (`.env.local`)
`.env.local` is safely ignored by `.gitignore`. Copy it from your local Windows PC (PowerShell):

```powershell
cd C:\Users\USER\Desktop\myaccount
scp .env.local root@200.97.180.55:~/Easyaccount_7_dec2026/.env.local
```

---

## 4. VPS Firewall, Nginx Reverse Proxy (Port 80) & PM2 (One-Time)
Run on your Ubuntu VPS so the app runs 24x7 at `http://200.97.180.55` (no `:3000` port needed):

```bash
# Open firewall ports
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 3000/tcp
ufw reload

# Install Nginx & forward Port 80 -> localhost:3000
apt update && apt install -y nginx
cat << 'EOF' > /etc/nginx/sites-available/easyaccount
server {
    listen 80;
    server_name 200.97.180.55;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
    }
}
EOF
ln -sf /etc/nginx/sites-available/easyaccount /etc/nginx/sites-enabled/default
nginx -t && systemctl restart nginx

# Start Next.js production server with PM2
cd ~/Easyaccount_7_dec2026
npm install -g pm2
npm install && npm run build
pm2 start npm --name "easyaccount" -- start
pm2 save
pm2 startup
```

---

## 5. Verify Live Health
```bash
curl -s http://127.0.0.1:3000/api/health
curl -s http://200.97.180.55/api/health
```
Once `SERVER_HOST`, `SERVER_USER`, and `SSH_PRIVATE_KEY` are saved in GitHub Actions Secrets, every future `git push origin main` triggers `.github/workflows/deploy.yml` automatically.
