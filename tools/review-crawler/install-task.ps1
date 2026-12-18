# 建 Windows 定时任务「评价自动采集」：每天定时运行 nightly.bat（跑完自动关窗口、重开紫鸟）
# 用法（在本目录，管理员 PowerShell）：  powershell -ExecutionPolicy Bypass -File .\install-task.ps1                （默认 03:20，补跑 06:20）
#                                        powershell -ExecutionPolicy Bypass -File .\install-task.ps1 04:00          （指定时间，补跑 = 3 小时后）
#                                        powershell -ExecutionPolicy Bypass -File .\install-task.ps1 04:00 09:00    （另指定补跑时间）
# 补跑任务「评价自动采集-补跑」（1211）：只补跑主任务失败的站点；主任务全成功时它启动后立即退出，不关、不开紫鸟。
# 同时停用旧的常驻调度（run.bat 不带参数那种）：删开机启动项；已打开的「review-crawler scheduler」窗口请手动关掉。
$ErrorActionPreference = 'Stop'
$dir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$bat  = Join-Path $dir 'nightly.bat'
$time = if ($args.Count -gt 0) { $args[0] } else { '03:20' }
$retryTime = if ($args.Count -gt 1) { $args[1] } else { ([datetime]::Parse($time)).AddHours(3).ToString('HH:mm') }

$action    = New-ScheduledTaskAction -Execute $bat -WorkingDirectory $dir
$trigger   = New-ScheduledTaskTrigger -Daily -At $time
# WakeToRun：睡眠时唤醒电脑；StartWhenAvailable：错过时间（关机/睡眠没唤醒）开机后补跑；最多跑 2 小时；已在跑就不重复开
$settings  = New-ScheduledTaskSettingsSet -WakeToRun -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
               -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew
# 紫鸟是图形程序：必须「只在用户登录时运行」（锁屏可以，注销不行）
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
Register-ScheduledTask -TaskName '评价自动采集' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Host "已建定时任务「评价自动采集」：每天 $time 运行 $bat"

$retryAction  = New-ScheduledTaskAction -Execute $bat -Argument '--retry-failed' -WorkingDirectory $dir
$retryTrigger = New-ScheduledTaskTrigger -Daily -At $retryTime
Register-ScheduledTask -TaskName '评价自动采集-补跑' -Action $retryAction -Trigger $retryTrigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Host "已建定时任务「评价自动采集-补跑」：每天 $retryTime 补跑主任务失败的站点（没有失败就直接退出）"

$startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\评价自动采集.bat'
if (Test-Path $startup) { Remove-Item $startup; Write-Host "已删除旧的开机常驻：$startup" }
Write-Host "如果还开着标题为「review-crawler scheduler」的窗口，请关掉它（旧的常驻调度）。"
# 顺带把本目录加进用户 PATH：任意目录的命令行都能运行 review-crawl（1218）
& (Join-Path $dir 'install-path.ps1')
Write-Host "立即试跑一次：任务计划程序 → 评价自动采集 → 右键「运行」，或执行  Start-ScheduledTask -TaskName '评价自动采集'"
