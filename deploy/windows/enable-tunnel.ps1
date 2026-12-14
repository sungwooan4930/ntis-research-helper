<#
.SYNOPSIS
  Connect this PC to the Cloudflare Tunnel (installs the cloudflared Windows service) ONLY after the external-connection gate passes.
  -Disable removes the service. Nothing here runs by itself: every step that changes the PC needs your typed Y.
.DESCRIPTION
  Flow (enable):
    1. Gate (deploy/lib/tunnel-gate.js via the Node CLI): the newest benchmark-results.json passed, the newest test-results.json
       has gatewayAuth / unauthBlocked / outputValid strictly true, both are at most 7 days old, and the token file exists.
       Anything missing is listed and the script exits 4. Nothing else happens.
    2. Restricted Y/N that says exactly what will happen (-Yes does not exist; there is no auto-accept switch).
    3. Administrator check. Not elevated: it prints how to rerun from an elevated PowerShell and exits 5. It never elevates itself.
    4. cloudflared must already be installed. Missing: it prints the winget command and exits 6. It never installs it.
    5. cloudflared service install <token>. The token is read from <secretsDir>\cloudflared-token.txt and is never printed or
       logged. NOTE: `cloudflared service install` registers the Windows service as `tunnel run --token <token>`, so the
       token stays in the service ImagePath (visible with `sc qc cloudflared`) and in the running service's command line,
       not only while the installer runs. Acceptable on a single-user personal PC; rotate the token in the Cloudflare
       dashboard if it may have leaked. The installer's own stdout/stderr go to temp files, are scrubbed of the token,
       shown, and deleted.
    6. It prints how to verify (Get-Service cloudflared, dashboard tunnel status).

  Create the token file yourself (see START-HERE.md / docs\CLOUDFLARE.md): paste the token into Notepad and save it as
  <dataDir>\secrets\cloudflared-token.txt. Never type the token on a command line and never paste it into a chat.

  -Disable: restricted Y/N, administrator check, then cloudflared service uninstall.
.PARAMETER ConfigPath
  config\local.json (default: repo config\local.json).
.PARAMETER Disable
  Remove the cloudflared Windows service instead of installing it.
.NOTES
  Exit codes: 0 done, 1 error, 2 declined, 3 config missing, 4 gate not passed (missing items listed), 5 not administrator,
  6 cloudflared not installed, 7 cloudflared command failed.
#>
param(
  [string]$ConfigPath,
  [switch]$Disable
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

function Stop-Tunnel([string]$Message, [int]$Code = 1) {
  Write-Host "[FAIL] $Message" -ForegroundColor Red
  exit $Code
}
function Get-TunnelText([string]$Key) {
  $r = Invoke-NtisCli -CliArgs @('tunnel-text', $Key)
  if ($r.Code -ne 0) { Stop-Tunnel "tunnel-text $Key failed (exit $($r.Code)): $($r.Err)" 1 }
  return $r.Out.TrimEnd()
}
function Test-IsAdmin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
function Find-Cloudflared {
  $c = Get-Command cloudflared -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)})) {
    if (-not $base) { continue }
    $p = Join-Path $base 'cloudflared\cloudflared.exe'
    if (Test-Path -LiteralPath $p) { return $p }
  }
  return $null
}

# Runs cloudflared with the given arguments; stdout/stderr go to temp files, are scrubbed of $Secret, printed, and deleted.
# Returns the exit code. Never echoes the arguments.
function Invoke-CloudflaredScrubbed {
  param([Parameter(Mandatory)][string]$Exe, [Parameter(Mandatory)][string[]]$CfArgs, [string]$Secret)
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('ntis-cf-' + [Guid]::NewGuid().ToString('N'))
  $outF = "$tmp.out"; $errF = "$tmp.err"
  $code = 1
  try {
    try {
      $p = Start-Process -FilePath $Exe -ArgumentList $CfArgs -WindowStyle Hidden -PassThru -Wait `
        -RedirectStandardOutput $outF -RedirectStandardError $errF
      $code = [int]$p.ExitCode
    } catch {
      Write-Host '[FAIL] could not start cloudflared (details withheld: the message could contain the command line)' -ForegroundColor Red
      return 7
    }
    foreach ($f in @($outF, $errF)) {
      if (-not (Test-Path -LiteralPath $f)) { continue }
      $t = Get-Content -Raw -LiteralPath $f -ErrorAction SilentlyContinue
      if ($t) {
        if ($Secret) { $t = $t.Replace($Secret, '[REDACTED]') }
        Write-Host $t.TrimEnd()
      }
    }
  } finally {
    Remove-Item -LiteralPath $outF, $errF -Force -ErrorAction SilentlyContinue
  }
  return $code
}

try { $cfg = Get-NtisConfig -ConfigPath $ConfigPath }
catch {
  if ($_.Exception.Message -like 'NOT_CONFIGURED*') { Stop-Tunnel $_.Exception.Message 3 }
  Stop-Tunnel $_.Exception.Message 1
}

$tokenFile = Join-Path $cfg.secretsDir 'cloudflared-token.txt'

if (-not $Disable) {
  # ---- 1. gate ----
  $g = Invoke-NtisCli -CliArgs @('tunnel-gate', '--config', $cfg.ConfigPath)
  if ($g.Code -ne 0 -and $g.Code -ne 4) { Stop-Tunnel "tunnel-gate failed (exit $($g.Code)): $($g.Err)" 1 }
  $gate = $g.Out | ConvertFrom-Json
  if (-not [bool]$gate.ok) {
    Write-Host (Get-TunnelText 'gate-failed') -ForegroundColor Yellow
    foreach ($m in @($gate.missing)) { Write-Host "  - $m" -ForegroundColor Yellow }
    Write-Host ''
    Write-Host ('Token file expected at: ' + $tokenFile)
    Write-Host '[GATE] not passed: nothing was changed (exit 4).'
    exit 4
  }
  Write-Host '[OK] gate passed: benchmark, tests and token file are present and recent'
}

# ---- 2. restricted Y/N ----
$q = if ($Disable) { Get-TunnelText 'confirm-disable' } else { Get-TunnelText 'confirm' }
if (-not (Confirm-Ntis -Question $q -Kind restricted)) {
  Write-Host '[DECLINED] nothing was changed.'
  exit 2
}

# ---- 3. administrator ----
if (-not (Test-IsAdmin)) {
  Write-Host (Get-TunnelText 'not-admin') -ForegroundColor Yellow
  $self = $PSCommandPath
  $extra = if ($Disable) { ' -Disable' } else { '' }
  Write-Host ('  powershell -NoProfile -ExecutionPolicy Bypass -File "{0}"{1}' -f $self, $extra)
  exit 5
}

# ---- 4. cloudflared present? ----
$exe = Find-Cloudflared
if (-not $exe) {
  Write-Host (Get-TunnelText 'no-cloudflared') -ForegroundColor Yellow
  exit 6
}

if ($Disable) {
  $code = Invoke-CloudflaredScrubbed -Exe $exe -CfArgs @('service', 'uninstall')
  if ($code -ne 0) { Stop-Tunnel "cloudflared service uninstall failed (exit $code)" 7 }
  Write-Host '[OK] cloudflared service uninstall finished' -ForegroundColor Green
  Write-Host (Get-TunnelText 'verify-disable')
  exit 0
}

# ---- 5. install with the token from the file ----
$token = $null
try {
  $token = ((Get-Content -Raw -LiteralPath $tokenFile -Encoding UTF8) -replace ('^\s*' + [char]0xFEFF), '').Trim()
} catch { Stop-Tunnel 'cannot read the token file' 1 }
if (-not $token -or $token -notmatch '^[A-Za-z0-9_\-+/=.]+$') {
  $token = $null
  Stop-Tunnel 'the token file is empty or has an unexpected format (it must hold only the token string; check for extra lines or quotes)' 1
}
Write-Host (Get-TunnelText 'token-note')
Write-Host '[RUN] cloudflared service install <token from file> (the token is not shown)'
$code = Invoke-CloudflaredScrubbed -Exe $exe -CfArgs @('service', 'install', $token) -Secret $token
$token = $null
if ($code -ne 0) { Stop-Tunnel "cloudflared service install failed (exit $code). If a cloudflared service already exists, run this script with -Disable first." 7 }
Write-Host '[OK] cloudflared service installed' -ForegroundColor Green

# ---- 6. how to verify ----
Write-Host ''
Write-Host (Get-TunnelText 'verify')
exit 0
