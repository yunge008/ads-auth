@echo off
rem 每晚由 Windows「任务计划程序」启动（install-task.ps1 建任务）：开一个窗口 → 采集入库 → 重开你的紫鸟 → 窗口自动关闭
rem 不要在窗口里点鼠标（cmd 快速编辑模式会让程序暂停）；想看进度看 logs\run-*.log
chcp 65001 >nul
cd /d "%~dp0"
title review-crawler nightly - closes when done
node crawl.mjs --reopen
exit
