@echo off
title Grand Archive TCG Simulator
cd /d "%~dp0"
set NODE_OPTIONS=--use-system-ca
echo Starting Grand Archive TCG Simulator...
echo Opening http://localhost:5173 in 3 seconds...
start "" cmd /c "timeout /t 3 /nobreak >nul && start http://localhost:5173"
npm run dev
pause
