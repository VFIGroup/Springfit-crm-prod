#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu server (24.04 / 26.04) for VFI CRM. Safe to run again.
#
#   bash setup-server.sh [domain]
#
# Installs Node.js, Nginx, PM2, Certbot, a firewall and fail2ban, adds swap, clones the app to
# /srv/vfi-crm and configures Nginx. It does NOT create backend/.env (that holds secrets; see
# deploy/README.md) and does not start the app (deploy.sh does).
set -euo pipefail

APP_DIR=/srv/vfi-crm
REPO_URL=${REPO_URL:-https://github.com/VFIGroup/Springfit-crm-prod.git}
NODE_MAJOR=22
SERVER_NAME=${1:-_}

step() { printf '\n==> %s\n' "$*"; }

step "System packages"
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
  git curl ca-certificates gnupg build-essential nginx ufw fail2ban

step "Swap (2 GB), so building the frontend never runs out of memory"
if ! swapon --show | grep -q '/swapfile'; then
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

step "Node.js ${NODE_MAJOR}"
if ! node -v 2>/dev/null | grep -q "^v${NODE_MAJOR}\."; then
  # NodeSource's signed apt repository for this major version.
  sudo install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | sudo gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" \
    | sudo tee /etc/apt/sources.list.d/nodesource.list >/dev/null
  sudo apt-get update -y
  sudo apt-get install -y nodejs
fi
node -v

step "PM2 (keeps the API running and starts it on boot)"
sudo npm install -g pm2@latest --no-fund --no-audit
sudo env PATH="$PATH" pm2 startup systemd -u "$USER" --hp "$HOME" >/dev/null

step "Certbot (free HTTPS certificates, renewed automatically)"
if ! command -v certbot >/dev/null; then
  sudo snap install --classic certbot
  sudo ln -sf /snap/bin/certbot /usr/bin/certbot
fi

step "Firewall: only SSH, HTTP and HTTPS"
sudo ufw allow OpenSSH >/dev/null
sudo ufw allow 'Nginx Full' >/dev/null
sudo ufw --force enable

step "fail2ban (blocks IPs after repeated failed SSH logins)"
sudo systemctl enable --now fail2ban

step "App code in ${APP_DIR}"
sudo mkdir -p "$APP_DIR"
sudo chown "$USER":"$USER" "$APP_DIR"
if [ ! -d "$APP_DIR/.git" ]; then
  git clone "$REPO_URL" "$APP_DIR"
fi

step "Nginx site (server name: ${SERVER_NAME})"
sed "s/__SERVER_NAME__/${SERVER_NAME}/" "$APP_DIR/deploy/nginx/vfi-crm.conf" \
  | sudo tee /etc/nginx/sites-available/vfi-crm >/dev/null
sudo ln -sf /etc/nginx/sites-available/vfi-crm /etc/nginx/sites-enabled/vfi-crm
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx

step "Done"
echo "Next: create ${APP_DIR}/backend/.env (see deploy/README.md), then run: bash ${APP_DIR}/deploy/deploy.sh"
