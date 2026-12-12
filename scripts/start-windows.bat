@echo off
title Noobify — Noobverse Music Bot
cd /d "%~dp0.."
if not exist ".env" (
  echo [Noobify] .env not found! Launching interactive setup wizard...
  node scripts/setup-wizard.js
)
echo [Noobify] Starting Noobify Music Bot + Live Dashboard...
node src/index.js
pause
