@echo off
rem No args: start the resident daily scheduler minimized (times in config.json "schedule"; first run adds itself to Windows Startup)
rem With args: run one crawl now, args same as crawl.mjs, e.g. run.bat --site PH --dry-run
chcp 65001 >nul
cd /d "%~dp0"
if not "%~1"=="" goto once
if defined RC_MIN goto daemon
set RC_MIN=1
start "review-crawler" /min "%~f0"
exit /b
:daemon
title review-crawler scheduler - close this window to stop daily crawl
node scheduler.mjs
exit /b
:once
node crawl.mjs %*
