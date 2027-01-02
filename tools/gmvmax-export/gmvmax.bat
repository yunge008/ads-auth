@echo off
rem Double-click: download last month GMV Max detail for every site in accounts.json (existing files skipped).
rem With args, same as gmvmax.js, e.g.  gmvmax.bat --plan   or   gmvmax.bat --month 2026-12 --site SG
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
node gmvmax.js %*
echo.
pause
