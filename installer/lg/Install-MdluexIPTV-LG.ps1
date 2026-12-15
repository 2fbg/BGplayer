<#
  Mdluex IPTV - one-click installer for LG Smart TVs (webOS 6 and newer)
  by Mahmoud Salah / Mdluex Industries - https://github.com/mdluex/mdluex-iptv

  What it does:
    1. Finds your LG TV on the network (or uses the address you type)
    2. Gets the TV's developer key with the passphrase shown in the TV's Developer Mode app
    3. Copies Mdluex IPTV to the TV, installs it and opens it
  It uses LG's own Developer Mode connection (the same one LG's developer tools use) and the SSH tool that comes
  with Windows 10 and 11. Nothing else is installed.

  Before running, on the TV: install "Developer Mode" from the LG Content Store, sign in with an LG account,
  turn on Dev Mode Status (the TV restarts), then open Developer Mode again and turn on Key Server.

  Optional parameters (for advanced users):
    -TvIp 192.168.1.25       skip the network search
    -Passphrase ABC123       skip the question
    -Ipk path\to\file.ipk    install another file
#>
param(
  [string]$TvIp = '',
  [string]$Passphrase = '',
  [string]$Ipk = '',
  [switch]$Unattended,         # no "press Enter" pauses (for testing / scripts)
  [string]$User = 'prisoner',                    # LG's developer account (changed only for testing)
  [string]$RemoteDir = '/media/developer/temp'   # where the file waits on the TV (changed only for testing)
)
$ErrorActionPreference = 'Stop'
try { $Host.UI.RawUI.WindowTitle = 'Mdluex IPTV Installer for LG' } catch {}
$here  = Split-Path -Parent $MyInvocation.MyCommand.Path
$appId = 'com.mdluex.iptv'
$sshPort = 9922; $keyPort = 9991

function Say($t, $c = 'Gray') { Write-Host $t -ForegroundColor $c }
function Step($n, $t) { Write-Host ''; Write-Host "[$n/5] $t" -ForegroundColor Cyan }
function Pause-Here($t) { if (-not $Unattended) { Read-Host $t | Out-Null } }
# the temporary folder with the TV's key: the key is read-only for SSH, so it is opened up again to be deleted
$work = $null
function Clean-Up {
  if (-not $work -or -not (Test-Path $work)) { return }
  try { icacls $work /grant:r "${env:USERNAME}:F" /T /C /Q | Out-Null } catch {}
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
function Fail($t) { Clean-Up; Write-Host ''; Write-Host "X  $t" -ForegroundColor Red; Write-Host ''; Pause-Here 'Press Enter to close'; exit 1 }

Write-Host ''
Write-Host '  Mdluex IPTV - installer for LG TVs' -ForegroundColor White
Write-Host '  ----------------------------------'
Say '  On the TV first: the Developer Mode app with Dev Mode Status ON and Key Server ON.'
Say '  Keep that screen open: it shows the TV''s IP address and a 6-letter passphrase.'

# ---------------------------------------------------------------- 1. the SSH tool of Windows
Step 1 'Checking this PC'
$ssh = Join-Path $env:WINDIR 'System32\OpenSSH\ssh.exe'
$keygen = Join-Path $env:WINDIR 'System32\OpenSSH\ssh-keygen.exe'
if (-not (Test-Path $ssh)) {
  $c = Get-Command ssh.exe -ErrorAction SilentlyContinue; if ($c) { $ssh = $c.Source; $keygen = Join-Path (Split-Path $ssh) 'ssh-keygen.exe' }
}
if (-not (Test-Path $ssh) -or -not (Test-Path $keygen)) {
  Fail ('Windows'' SSH tool is missing. Open Settings > Apps > Optional features > Add a feature, ' +
        'install "OpenSSH Client", then run this installer again.')
}
Say "  OK - $ssh" 'DarkGray'

if (-not $Ipk) {
  $Ipk = Get-ChildItem -Path $here -Filter '*.ipk' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $Ipk -or -not (Test-Path $Ipk)) { Fail 'The app file (.ipk) is not next to this installer. Unzip the whole download and run it from there.' }
Say ('  App file: ' + (Split-Path $Ipk -Leaf)) 'DarkGray'

# ---------------------------------------------------------------- 2. find the TV
Step 2 'Finding your LG TV'
function Test-Port($ip, $port, $ms) {
  $c = New-Object System.Net.Sockets.TcpClient
  try { $a = $c.BeginConnect($ip, $port, $null, $null); if ($a.AsyncWaitHandle.WaitOne($ms) -and $c.Connected) { return $true } } catch {} finally { $c.Close() }
  return $false
}
if (-not $TvIp) {
  # every address on this PC's home networks (x.x.x.1 - x.x.x.254), many at once
  $nets = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -match '^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))' -and $_.PrefixLength -ge 16 } |
    ForEach-Object { ($_.IPAddress -split '\.')[0..2] -join '.' } | Select-Object -Unique
  $found = @()
  foreach ($n in $nets) {
    Say "  Looking on $n.x ..." 'DarkGray'
    $jobs = @()
    foreach ($i in 1..254) {
      $c = New-Object System.Net.Sockets.TcpClient
      $jobs += [pscustomobject]@{ ip = "$n.$i"; c = $c; a = $c.BeginConnect("$n.$i", $sshPort, $null, $null) }
    }
    Start-Sleep -Milliseconds 1500
    foreach ($j in $jobs) { try { if ($j.a.IsCompleted -and $j.c.Connected) { $found += $j.ip } } catch {} ; $j.c.Close() }
  }
  if ($found.Count -eq 1) { $TvIp = $found[0]; Say "  Found an LG TV in Developer Mode at $TvIp" 'Green' }
  elseif ($found.Count -gt 1) {
    Say '  Found more than one:' 'Yellow'; $k = 1; foreach ($f in $found) { Say "    $k) $f"; $k++ }
    $pick = Read-Host '  Type the number of your TV'; $TvIp = $found[[int]$pick - 1]
  } else {
    Say '  No TV found automatically.' 'Yellow'
    $TvIp = (Read-Host '  Type the IP address shown in the TV''s Developer Mode app (e.g. 192.168.1.25)').Trim()
  }
}
if ($TvIp -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { Fail "`"$TvIp`" is not an IP address." }
if (-not (Test-Port $TvIp $sshPort 3000)) {
  Fail ("The TV at $TvIp doesn't answer. Check that the TV is on, Dev Mode Status is ON in the Developer Mode app, " +
        'and this PC is on the same Wi-Fi / network.')
}

# ---------------------------------------------------------------- 3. the TV's developer key
Step 3 'Getting the TV''s developer key'
if (-not (Test-Port $TvIp $keyPort 3000)) {
  Fail 'Key Server is off. In the TV''s Developer Mode app turn Key Server ON, then run this installer again.'
}
$work = Join-Path ([IO.Path]::GetTempPath()) ('mdluex-lg-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $work | Out-Null
$key = Join-Path $work 'tv_key'
try { Invoke-WebRequest -UseBasicParsing -Uri "http://${TvIp}:$keyPort/webos_rsa" -OutFile $key -TimeoutSec 15 }
catch { Fail "Couldn't get the key from the TV ($($_.Exception.Message)). Turn Key Server off and on again in Developer Mode." }
# Windows' SSH accepts a key only when it alone may read it
icacls $key /inheritance:r /grant:r "${env:USERNAME}:R" | Out-Null
if (-not $Passphrase) { $Passphrase = (Read-Host '  Type the passphrase shown in the TV''s Developer Mode app (6 letters, capitals matter)').Trim() }
icacls $key /grant:r "${env:USERNAME}:F" | Out-Null
# (a program's error message must not stop the script here: Windows PowerShell would, with ErrorAction Stop)
$ErrorActionPreference = 'Continue'
$out = & $keygen -p -f $key -P $Passphrase -N '""' 2>&1
if ($LASTEXITCODE -ne 0 -and "$out" -notmatch 'incorrect passphrase') {
  # some Windows versions want an empty new passphrase without the quotes
  $out = & $keygen -p -f $key -P $Passphrase -N '' 2>&1
}
$ok = $LASTEXITCODE -eq 0
$ErrorActionPreference = 'Stop'
if (-not $ok) { Fail 'Wrong passphrase. Type it exactly as the Developer Mode app shows it (capital letters matter).' }
icacls $key /inheritance:r /grant:r "${env:USERNAME}:R" | Out-Null
Say '  OK' 'Green'

# one SSH connection to the TV's developer account; old webOS keys and host keys use the older RSA signatures
$sshArgs = @('-i', $key, '-p', $sshPort, '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=NUL',
  '-o', 'HostKeyAlgorithms=+ssh-rsa', '-o', 'PubkeyAcceptedAlgorithms=+ssh-rsa', '-o', 'ConnectTimeout=10',
  '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', "$User@$TvIp")
function On-Tv([string]$script) {
  # the commands go in through the input: no quoting of quotes through three programs
  $f = Join-Path $work 'cmd.sh'
  [IO.File]::WriteAllText($f, $script.Replace("`r`n", "`n"))
  $argLine = ($sshArgs | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '
  $r = cmd /c "`"$ssh`" $argLine sh -s < `"$f`" 2>&1"
  return ($r -join "`n")
}
$hello = On-Tv 'echo connected'
if ($hello -notmatch 'connected') { Clean-Up; Fail "Couldn't connect to the TV: $hello" }

# ---------------------------------------------------------------- 4. copy and install
Step 4 'Installing Mdluex IPTV on the TV'
$remote = "$RemoteDir/mdluex-iptv.ipk"
$argLine = ($sshArgs | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '
Say '  Copying the app ...' 'DarkGray'
$copy = cmd /c "`"$ssh`" $argLine `"mkdir -p $RemoteDir && cat > $remote`" < `"$Ipk`" 2>&1"
$size = (Get-Item $Ipk).Length
$check = On-Tv "wc -c < $remote"
if ($check.Trim() -ne "$size") { Clean-Up; Fail "Copying to the TV failed ($copy $check)." }
Say '  Installing ...' 'DarkGray'
$install = On-Tv @"
luna-send-pub -w 120000 -i 'luna://com.webos.appInstallService/dev/install' '{"id":"com.ares.defaultName","ipkUrl":"$remote","subscribe":true}' 2>&1 | while read -r line; do
  echo "`$line"
  case "`$line" in *'"installed"'*|*'"statusValue":30'*|*FAILED*|*'"errorCode"'*|*'"returnValue":false'*) break ;; esac
done
rm -f $remote
"@
if ($install -match '"installed"|statusValue"\s*:\s*30') { Say '  Installed' 'Green' }
else {
  $why = ([regex]'"(errorText|details|reason)"\s*:\s*"([^"]+)"').Match($install).Groups[2].Value
  Clean-Up
  Fail ("The TV did not install the app" + $(if ($why) { ": $why" } else { '.' }) + "`n   TV said: " + ($install -split "`n" | Select-Object -Last 3) -join ' ')
}

# ---------------------------------------------------------------- 5. open it
Step 5 'Opening Mdluex IPTV'
$launch = On-Tv "luna-send-pub -n 1 'luna://com.webos.applicationManager/launch' '{`"id`":`"$appId`"}' 2>&1"
Clean-Up
Write-Host ''
Write-Host '  Done! Mdluex IPTV is on your TV (Home > Apps).' -ForegroundColor Green
Say '  Keep the TV''s Developer Mode session going: press Extend in the Developer Mode app before it runs out,'
Say '  or the TV removes apps installed this way. To get new versions, run this installer again.'
Write-Host ''
Pause-Here 'Press Enter to close'
