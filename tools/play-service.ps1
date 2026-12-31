<#
长期试玩服务的开关：登录 Windows 就自动在后台跑，没有窗口；意外退出的话最多 1 分钟自己起来。
先用 tools/play-publish.mjs 发布过一次，再安装。有两个入口，各装各的、互不影响：

  本机入口    http://localhost:8800/                  只有这台电脑自己打得开
  局域网入口  https://<这台电脑的地址>:8843/  （加 -Lan）  同一个局域网里的同事也打得开；自签证书，第一次打开要点“高级 → 继续前往”

  pwsh tools/play-service.ps1 install [-Lan]     装上并马上启动（重复运行 = 按现在的文件重启一遍）
  pwsh tools/play-service.ps1 status [-Lan]      看在不在跑、现在发的是哪一版
  pwsh tools/play-service.ps1 uninstall [-Lan]   停掉并取消自启（不删已发布的文件）

局域网入口装上以后，这台电脑开着、登录着，局域网里的人就一直连得上；不想让人连了就 uninstall -Lan。
本脚本不改防火墙：同事连不上时先在本机 status -Lan 看在不在跑，再查防火墙和公司网络。
#>
param([Parameter(Mandatory)][ValidateSet('install', 'status', 'uninstall')][string]$Action, [string]$Root = (Join-Path $PSScriptRoot '..\.play'), [int]$Port = 0, [switch]$Lan)
$ErrorActionPreference = 'Stop'
if ($Port -le 0) { $Port = if ($Lan) { 8843 } else { 8800 } }
$task = if ($Lan) { 'Embercrown Royale Play LAN' } else { 'Embercrown Royale Play' }
# 服务目录里跑的那个文件：本机入口是 server.mjs，局域网入口是 lan.mjs（它用旁边的 server.mjs 发文件）。
$entry = if ($Lan) { 'lan.mjs' } else { 'server.mjs' }
# 局域网入口只听 IPv4：查状态用 127.0.0.1，写 localhost 的话每次先在 IPv6 上白等 2 秒（证书里写了 127.0.0.1）。
$url = if ($Lan) { "https://127.0.0.1:$Port/" } else { "http://localhost:$Port/" }

function Get-PlayStatus {
  try {
    # 局域网入口的证书是自己签的，本机查状态时不验它。
    if ($Lan) { Invoke-RestMethod "${url}__play" -TimeoutSec 3 -NoProxy -SkipCertificateCheck } else { Invoke-RestMethod "${url}__play" -TimeoutSec 3 -NoProxy }
  } catch { $null }
}

# 同事该打开的网址（这台电脑现在的局域网地址）；本机入口就是 $url。
function Get-PlayUrls {
  if (-not $Lan) { return @($url) }
  $script = Join-Path $Root $entry
  if (-not (Test-Path $script)) { $script = Join-Path $PSScriptRoot 'play-lan.mjs' }
  @(& (Get-Command node).Source $script --urls --port $Port)
}

# 只停这个服务自己的进程：听着这个端口、而且命令行里是 .play 的那个入口文件。
function Stop-PlayServer {
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $task }
  foreach ($id in (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue).OwningProcess | Select-Object -Unique) {
    $command = (Get-CimInstance Win32_Process -Filter "ProcessId=$id").CommandLine
    if ($command -like "*$entry*" -and $command -like '*.play*') { Stop-Process -Id $id -Force -Confirm:$false }
    else { throw "端口 $Port 被别的程序占着（进程 $id），没有动它。" }
  }
}

switch ($Action) {
  'install' {
    $Root = (Resolve-Path $Root).Path
    if (-not (Test-Path (Join-Path $Root 'server.mjs'))) { throw '还没有发布过：先跑 node tools/play-publish.mjs' }
    if ($Lan) {
      # 两个文件按仓库里现在的拷一遍：以前发布的 server.mjs 可能还没有局域网入口要用的那个函数。发的成品不动。
      # 已经在跑的本机入口不受影响（它读进内存的是旧文件，行为一样）。
      Copy-Item (Join-Path $PSScriptRoot 'play-server.mjs') (Join-Path $Root 'server.mjs') -Force
      Copy-Item (Join-Path $PSScriptRoot 'play-lan.mjs') (Join-Path $Root 'lan.mjs') -Force
    }
    $server = Join-Path $Root $entry
    Stop-PlayServer
    $node = (Get-Command node).Source
    # conhost --headless：不开控制台窗口。
    $run = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\conhost.exe') -Argument "--headless `"$node`" `"$server`" --port $Port" -WorkingDirectory $Root
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    # 登录时起；再加一条每分钟看一眼的，已经在跑就什么都不做（IgnoreNew）。
    $atLogon = New-ScheduledTaskTrigger -AtLogOn -User $me
    $watch = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1)
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    $who = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
    $about = if ($Lan) { "《烬冠之争》局域网试玩：https://<这台电脑的地址>:$Port/" } else { "《烬冠之争》长期试玩：$url" }
    Register-ScheduledTask -TaskName $task -Action $run -Trigger $atLogon, $watch -Settings $settings -Principal $who -Description $about -Force | Out-Null
    Start-ScheduledTask -TaskName $task
    foreach ($i in 1..20) { Start-Sleep -Milliseconds 500; $status = Get-PlayStatus; if ($status) { break } }
    if (-not $status) { throw '装上了，但 10 秒内没有起来。' }
    "在跑：$((Get-PlayUrls) -join '  ')  版本 $($status.release)  进程 $($status.pid)"
  }
  'status' {
    $status = Get-PlayStatus
    if ($status) { "在跑：$((Get-PlayUrls) -join '  ')  版本 $($status.release)  进程 $($status.pid)  已运行 $($status.upSeconds) 秒" } else { "没在跑：$url" }
    $found = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
    if ($found) { "自启任务：$($found.State)" } else { '自启任务：没装' }
  }
  'uninstall' {
    Stop-PlayServer
    if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $task -Confirm:$false }
    '已停掉，并取消了自启。'
  }
}
