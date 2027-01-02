@echo off
rem Manual only (not scheduled): download order / finance / affiliate-order reports for each store via Ziniao,
rem plus GMV Max (../gmvmax-export/web.js) at month start. Day 1-15: orders + affiliate + GMV Max; day 16+: finance.
rem Args same as export.mjs, e.g.  export.bat --plan   or   export.bat --site MY --only finance
chcp 65001 >nul
cd /d "%~dp0"
node export.mjs %*
echo.
pause
