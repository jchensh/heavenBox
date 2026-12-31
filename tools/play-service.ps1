<#
长期试玩服务的开关：登录 Windows 就自动在后台跑，没有窗口；意外退出的话最多 1 分钟自己起来。
先用 tools/play-publish.mjs 发布过一次，再安装。有两个入口，各装各的、互不影响：

  本机入口    http://localhost:8800/                  只有这台电脑自己打得开
  局域网入口  https://<这台电脑的地址>:8843/  （加 -Lan）  同一个局域网里的同事也打得开；自签证书，第一次打开要点“高级 → 继续前往”

  pwsh tools/play-service.ps1 install [-Lan]     装上并马上启动（重复运行 = 按现在的文件重启一遍）
  pwsh tools/play-service.ps1 status [-Lan]      看在不在跑、现在发的是哪一版、带不带对战（不带的话为什么、该做什么）
  pwsh tools/play-service.ps1 uninstall [-Lan]   停掉并取消自启（不删已发布的文件）

  要用 pwsh（PowerShell 7）运行。Windows 自带的旧 powershell（5.1）查不了服务状态，本脚本会直接提示换 pwsh。
  -Root <目录>       服务目录，默认是本脚本所在项目的 .play。在工作副本（git worktree）里运行时一定要写：-Root <主目录>\.play
  -PerAddress <几个>  （install）对战里同一个地址最多进几个人，默认 2；几个同事隔着一层路由器、从同一个地址出来时调大。本机回环不受它限
  -Force             （install）两种情况默认不装、要加它才装：房间里有一局正在打（重装会把这一局当场掐断）；自启任务现在指着另一个服务目录

局域网入口装上以后，这台电脑开着、登录着，局域网里的人就一直连得上；不想让人连了就 uninstall -Lan。
本脚本不改防火墙：同事连不上时先在本机 status -Lan 看在不在跑，再查防火墙和公司网络。

局域网对战也开在局域网入口上：同事打开 https://<这台电脑的地址>:8843/?vs=1 ，开房间的人自己从 https://localhost:8843/?vs=1 进，
大家就在同一个房间里。本机入口（8800）是另一个进程、另一个房间，只有这台电脑自己进得去（http://localhost:8800/?vs=1，自己开两个标签页试用）。
对战要用的规则跟着每次发布走，不用另装；录像在 <服务目录>\replays\，只留在这台电脑上，用 node tools/replay-check.mjs <录像文件> 核对。

install 会把四个服务脚本（server / lan / ws / host）按仓库里现在的拷进服务目录再启动；两个入口共用这四个文件，
所以装（或重装）其中一个以后，另一个要等它自己下次重启（或者也 install 一遍）才用上新脚本。
#>
param([Parameter(Mandatory)][ValidateSet('install', 'status', 'uninstall')][string]$Action, [string]$Root = '', [int]$Port = 0, [switch]$Lan, [int]$PerAddress = 0, [switch]$Force)
$ErrorActionPreference = 'Stop'
# 旧的 Windows PowerShell（5.1）没有查状态要用的两个参数（-NoProxy、-SkipCertificateCheck）：装好了也会报“没有起来”，status 永远说“没在跑”。
if ($PSVersionTable.PSVersion.Major -lt 7) { throw '请用 pwsh（PowerShell 7）运行本脚本，例如：pwsh tools/play-service.ps1 status。Windows 自带的旧 powershell 查不了服务状态。' }
# 服务目录不写就是本脚本所在项目的 .play（放在版本检查后面算：旧 powershell 下要先看到上面那句话）。
if ($Root -eq '') { $Root = Join-Path $PSScriptRoot '..\.play' }
if ($Port -le 0) { $Port = if ($Lan) { 8843 } else { 8800 } }
$task = if ($Lan) { 'Embercrown Royale Play LAN' } else { 'Embercrown Royale Play' }
# 服务目录里跑的那个文件：本机入口是 server.mjs，局域网入口是 lan.mjs（它用旁边的 server.mjs 发文件）；对战由旁边的 host.mjs 和 ws.mjs 接。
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
# 这一版带不带对战（状态页里的 vs；旧脚本的状态页没有这一项，也算不带）。
# 不带对战时说清楚为什么、该做什么（状态页里的 vsWhy，见 tools/play-host.mjs 的 versusStatus）。
function Get-VersusNote($status) {
  if ($status.vs -eq $true) {
    $note = if ($Lan) { '对战开着（网址后面加 ?vs=1）' } else { '对战开着（只有本机进得去，网址后面加 ?vs=1）' }
    if ($status.playing -eq $true) { $note += "；有一局正在打（房间里 $($status.players) 个人），这时不要重装、不要发布新版" }
    return $note
  }
  $again = if ($Lan) { 'pwsh tools/play-service.ps1 install -Lan' } else { 'pwsh tools/play-service.ps1 install' }
  switch ($status.vsWhy) {
    'unpublished' { '不带对战：还没有发布过。先构建，再 node tools/play-publish.mjs' }
    'release' { '不带对战：现在发的这一版没带规则源码（用旧工具发布的）。用现在的工具重新发布一次：node tools/play-publish.mjs' }
    'rules' { '不带对战：这一版的规则源码装载不了。在窗口里跑一次 node tools/play-server.mjs --port 0 --root <服务目录> 看报错，修好以后重新构建、重新发布' }
    'script' { "不带对战：服务目录里的对战脚本没接上。重装一次：$again" }
    default { "不带对战：在跑的还是旧脚本。重装一次：$again" }
  }
}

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
    if (-not (Test-Path $Root)) { throw "找不到服务目录：$Root 。还没有发布过就先跑 node tools/play-publish.mjs；在工作副本（git worktree）里运行时，用 -Root 指到主目录的 .play（例如 -Root <主目录>\.play）。" }
    $Root = (Resolve-Path $Root).Path
    if (-not (Test-Path (Join-Path $Root 'server.mjs'))) { throw '还没有发布过：先跑 node tools/play-publish.mjs' }
    # 自启任务已经指着另一个服务目录：多半是在工作副本里忘了写 -Root。照装的话会停掉正在跑的那个服务、把任务改指到这里，
    # 以后这个目录一删，服务就再也起不来。先停下来说明，确实要换就加 -Force。
    $existing = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
    $was = if ($existing) { @($existing.Actions)[0].WorkingDirectory } else { $null }
    if ($was -and ($was.TrimEnd('\') -ne $Root.TrimEnd('\')) -and -not $Force) {
      throw "没有装：自启任务（$task）现在指着另一个服务目录 $was ，这一次要装的是 $Root 。想重装原来那个，就把 -Root 写成那个目录；确实要换成这个目录，加 -Force。"
    }
    # 房间里有一局正在打：重装要停进程，这一局当场就没了（录像也没有结尾）。等打完再装，确实要现在装就加 -Force。
    $before = Get-PlayStatus
    if ($before -and $before.playing -eq $true -and -not $Force) {
      throw "没有装：有一局正在打（房间里 $($before.players) 个人），重装会把这一局当场掐断。等打完再装；确实要现在装，加 -Force。"
    }
    # 四个脚本按仓库里现在的拷一遍（它们互相要用，必须是一套）：以前发布的那几份可能还没有对战、没有局域网入口要用的函数。发的成品不动。
    # 已经在跑的另一个入口不受影响（它读进内存的是旧文件，行为一样），等它下次重启才换成新的。
    foreach ($name in 'server', 'lan', 'ws', 'host') {
      Copy-Item (Join-Path $PSScriptRoot "play-$name.mjs") (Join-Path $Root "$name.mjs") -Force
    }
    $server = Join-Path $Root $entry
    Stop-PlayServer
    $node = (Get-Command node).Source
    # conhost --headless：不开控制台窗口。
    # 同一个地址最多进几个人：不写就是默认（2 个）。
    $limit = if ($PerAddress -gt 0) { " --per-address $PerAddress" } else { '' }
    $run = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\conhost.exe') -Argument "--headless `"$node`" `"$server`" --port $Port$limit" -WorkingDirectory $Root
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
    "在跑：$((Get-PlayUrls) -join '  ')  版本 $($status.release)  进程 $($status.pid)  $(Get-VersusNote $status)"
  }
  'status' {
    $status = Get-PlayStatus
    if ($status) { "在跑：$((Get-PlayUrls) -join '  ')  版本 $($status.release)  进程 $($status.pid)  已运行 $($status.upSeconds) 秒  $(Get-VersusNote $status)" } else { "没在跑：$url" }
    $found = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
    if ($found) { "自启任务：$($found.State)" } else { '自启任务：没装' }
  }
  'uninstall' {
    Stop-PlayServer
    if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $task -Confirm:$false }
    '已停掉，并取消了自启。'
  }
}
