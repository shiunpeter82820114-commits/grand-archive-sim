@echo off
title Grand Archive TCG Simulator - Public Share Mode
cd /d "%~dp0"
set NODE_OPTIONS=--use-system-ca

echo [1/3] Building latest production bundle...
call npm run build
if errorlevel 1 (
  echo Build failed!
  pause
  exit /b 1
)

echo [2/3] Starting Grand Archive TCG Simulator server on port 3001...
start "GA-Simulator-Server" /min cmd /c "set NODE_OPTIONS=--use-system-ca && npm start"

timeout /t 4 /nobreak >nul
start http://localhost:3001

echo [3/3] Creating public URL...
node public-tunnel.mjs
pause
