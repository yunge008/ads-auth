@echo off
rem review-crawl: run crawl.mjs from any directory (args same as crawl.mjs). Keep this file ASCII-only: cmd parses it before chcp.
rem e.g.  review-crawl --reopen --site MX-SJ    review-crawl --retry-failed --reopen
chcp 65001 >nul
node "%~dp0crawl.mjs" %*
