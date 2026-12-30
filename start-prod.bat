@echo off
title Grand Archive TCG Simulator (Production Public Mode)
cd /d "%~dp0"
set NODE_OPTIONS=--use-system-ca
echo Building production bundle...
call npm run build
echo Starting single-port production server on http://localhost:3001 ...
start "" cmd /c "timeout /t 3 /nobreak >nul && start http://localhost:3001"
npm start
pause
