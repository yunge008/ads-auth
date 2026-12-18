@echo off
rem 任意目录可用的启动命令（install-task.ps1 / install-path.ps1 把本目录加进用户 PATH 后，新开的命令行里直接打 review-crawl）
rem 参数同 crawl.mjs，例：review-crawl --reopen --site MX-SJ    review-crawl --retry-failed --reopen    review-crawl --reopen
rem 配置、日志、待补跑记录都按本脚本所在目录找，和当前在哪个目录无关
chcp 65001 >nul
node "%~dp0crawl.mjs" %*
