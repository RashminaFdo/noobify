#!/usr/bin/env bash
set -euo pipefail

echo "==========================================================="
echo " 🎧 Noobify — Oracle Cloud Always Free (Ubuntu 24.04) Setup"
echo "==========================================================="

sudo apt-get update
sudo apt-get install -y ffmpeg python3 curl git fontconfig fonts-dejavu-core
sudo fc-cache -f

# Install Node.js 24 LTS if missing
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d'.' -f1 | tr -d 'v')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

# Install latest standalone yt-dlp
sudo curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
sudo chmod a+rx /usr/local/bin/yt-dlp

# Install PM2 globally for 24/7 uptime
if ! command -v pm2 >/dev/null 2>&1; then
  sudo npm install -g pm2
fi

npm ci --omit=dev

if [ ! -f .env ]; then
  cp .env.example .env
  echo "⚠️  Created .env from .env.example. Edit .env with your DISCORD_TOKEN and DISCORD_CLIENT_ID!"
  exit 0
fi

npm run deploy-commands
mkdir -p logs data
pm2 start ecosystem.config.cjs
pm2 save
echo "✅ Noobify is now running 24/7 via PM2! Run 'pm2 startup' to auto-boot on VM restart."
