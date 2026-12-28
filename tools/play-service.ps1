<#
长期试玩服务的开关：登录 Windows 就自动在后台跑，没有窗口；意外退出的话最多 5 分钟自己起来。
网址固定是 http://localhost:8800/ 。先用 tools/play-publish.mjs 发布过一次，再安装。

  pwsh tools/play-service.ps1 install     装上并马上启动（重复运行 = 按现在的文件重启一遍）
  pwsh tools/play-service.ps1 status      看在不在跑、现在发的是哪一版
  pwsh tools/play-service.ps1 uninstall   停掉并取消自启（不删已发布的文件）
#>
param([Parameter(Mandatory)][ValidateSet('install', 'status', 'uninstall')][string]$Action, [string]$Root = (Join-Path $PSScriptRoot '..\.play'), [int]$Port = 8800)
$ErrorActionPreference = 'Stop'
$task = 'Embercrown Royale Play'
$url = "http://localhost:$Port/"

function Get-PlayStatus { try { Invoke-RestMethod "${url}__play" -TimeoutSec 3 -NoProxy } catch { $null } }

# 只停这个服务自己的进程：听着这个端口、而且命令行里是 .play 的 server.mjs。
function Stop-PlayServer {
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $task }
  foreach ($id in (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue).OwningProcess | Select-Object -Unique) {
    $command = (Get-CimInstance Win32_Process -Filter "ProcessId=$id").CommandLine
    if ($command -like '*server.mjs*' -and $command -like '*.play*') { Stop-Process -Id $id -Force -Confirm:$false }
    else { throw "端口 $Port 被别的程序占着（进程 $id），没有动它。" }
  }
}

switch ($Action) {
  'install' {
    $Root = (Resolve-Path $Root).Path
    $server = Join-Path $Root 'server.mjs'
    if (-not (Test-Path $server)) { throw '还没有发布过：先跑 node tools/play-publish.mjs' }
    Stop-PlayServer
    $node = (Get-Command node).Source
    # conhost --headless：不开控制台窗口。
    $run = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\conhost.exe') -Argument "--headless `"$node`" `"$server`" --port $Port" -WorkingDirectory $Root
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    # 登录时起；再加一条每 5 分钟看一眼的，已经在跑就什么都不做（IgnoreNew）。
    $atLogon = New-ScheduledTaskTrigger -AtLogOn -User $me
    $watch = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    $who = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $task -Action $run -Trigger $atLogon, $watch -Settings $settings -Principal $who -Description "《烬冠之争》长期试玩：$url" -Force | Out-Null
    Start-ScheduledTask -TaskName $task
    foreach ($i in 1..20) { Start-Sleep -Milliseconds 500; $status = Get-PlayStatus; if ($status) { break } }
    if (-not $status) { throw '装上了，但 10 秒内没有起来。' }
    "在跑：$url  版本 $($status.release)  进程 $($status.pid)"
  }
  'status' {
    $status = Get-PlayStatus
    if ($status) { "在跑：$url  版本 $($status.release)  进程 $($status.pid)  已运行 $($status.upSeconds) 秒" } else { "没在跑：$url" }
    $found = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
    if ($found) { "自启任务：$($found.State)" } else { '自启任务：没装' }
  }
  'uninstall' {
    Stop-PlayServer
    if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $task -Confirm:$false }
    '已停掉，并取消了自启。'
  }
}
