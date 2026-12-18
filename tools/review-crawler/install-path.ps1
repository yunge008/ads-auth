# 把本目录加进当前用户的 PATH（不需要管理员），之后任意目录的命令行都能直接运行 review-crawl
# 用法（在本目录）：powershell -ExecutionPolicy Bypass -File .\install-path.ps1
# 加完要**新开**一个命令行窗口才生效；install-task.ps1 也会顺带做这一步
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cur = [Environment]::GetEnvironmentVariable('Path', 'User')
$parts = @($cur -split ';' | Where-Object { $_ -ne '' })
if ($parts -contains $dir) { Write-Host "PATH 里已有：$dir" }
else {
  [Environment]::SetEnvironmentVariable('Path', (($parts + $dir) -join ';'), 'User')
  Write-Host "已把 $dir 加进用户 PATH"
}
Write-Host "新开一个命令行窗口后可用：review-crawl --reopen --site MX-SJ"
