@echo off
rem Download GMV Max Creatives (Aggregated) export from Ads Manager in Ziniao env, then compare with API files.
rem Args same as web.js, e.g.  gmvmax-web.bat --plan   or   gmvmax-web.bat --month 2026-12 --site SG
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Install Node.js 20 or newer from https://nodejs.org and run again.
  pause
  exit /b 1
)
if not exist "node_modules\exceljs\package.json" (
  echo Dependencies missing. Open a command prompt in this folder and run:  npm install
  pause
  exit /b 1
)
node web.js %*
echo.
pause
