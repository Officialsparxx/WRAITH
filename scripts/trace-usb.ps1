#requires -Version 5.1
# Manual, local diagnostic. Does not elevate itself.
# https://learn.microsoft.com/windows-hardware/drivers/usbcon/how-to-capture-a-usb-event-trace
[CmdletBinding()]
param([switch]$Preflight, [switch]$ProbeAdapter, [switch]$Request38400)
$ErrorActionPreference = 'Stop'
if ($Request38400 -and !$ProbeAdapter) { throw 'Select ProbeAdapter before requesting a host rate.' }
$logman = Join-Path ([Environment]::SystemDirectory) 'logman.exe'
$providers = 'Microsoft-Windows-USB-UCX','Microsoft-Windows-USB-USBXHCI','Microsoft-Windows-USB-USBHUB3'
$mask = '0x8042' # Rundown + HeadersBusTrace + USBError. Never request partial or full data.
$root = Split-Path -Parent $PSScriptRoot
$name = 'WraithUSB_' + [guid]::NewGuid().ToString('N')
$directory = Join-Path $root ('artifacts\' + $name)
$etl = Join-Path $directory 'headers.etl'
$check = Join-Path $PSScriptRoot 'check-obd.ps1'

function Invoke-WraithLogman([string[]]$Arguments) {
    $output = & $logman @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw ("Logman {0} failed ({1}). {2}" -f $Arguments[0], $LASTEXITCODE, ($output -join ' '))
    }
}

foreach ($provider in $providers) {
    $keywords = & $logman query providers $provider
    if ($LASTEXITCODE -ne 0 -or !($keywords -match '^\s*0x0*40\s+HeadersBusTrace\s*$') -or
        !($keywords -match '^\s*0x0*8000\s+Rundown\s*$') -or !($keywords -match '^\s*0x0*2\s+USBError\s*$')) {
        throw "Cannot verify the header-only capture flags for $provider."
    }
}
$snapshot = & $check -UsbId 0918:7104 -Json | ConvertFrom-Json
if ($snapshot.devices.Count -ne 1 -or $snapshot.devices[0].port -ne 'COM3' -or $snapshot.devices[0].state -ne 'listed') {
    throw 'The expected 0918:7104 device is not ready on COM3. No trace started.'
}
$artifacts = Join-Path $root 'artifacts'
if ((Test-Path -LiteralPath $artifacts) -and
        ((Get-Item -LiteralPath $artifacts).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Choose a project folder with a local artifacts directory.'
}
if ($Preflight) { 'Preflight passed. No USB capture or port access.'; return }
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'No trace started. Use Run as administrator on USB-Headers.cmd for this diagnostic only.'
}
$null = New-Item -ItemType Directory -Path $directory
$created = $false
$started = $false
try {
    # Limit the collector lifetime independently of the port worker.
    Invoke-WraithLogman @('create','trace','-n',$name,'-o',$etl,'-f','bincirc','-max','24',
        '-nb','16','64','-bs','128','-rf','00:00:25')
    $created = $true
    foreach ($provider in $providers) {
        Invoke-WraithLogman @('update','trace','-n',$name,'-p',$provider,$mask,'5')
    }
    "Starting $name. Keep the adapter connected until capture stops."
    Invoke-WraithLogman @('start','-n',$name)
    $started = $true
    $result = Join-Path $directory 'port.log'
    (Get-Date).ToUniversalTime().ToString('o') | Set-Content -LiteralPath $result -Encoding UTF8
    $mode = if ($ProbeAdapter) { @{ DirectIdentity=$true; ResetFirst=$true } } else { @{ OpenOnly=$true; BaudRate=38400 } }
    if ($Request38400) { $mode.BaudRate=38400 }
    & $check -Standalone -UsbId 0918:7104 -CheckAdapter COM3 @mode |
        ForEach-Object { $_; Add-Content -LiteralPath $result -Encoding UTF8 -Value $_ }
    $outcome = "Port test exit $LASTEXITCODE. A timeout is useful evidence."
    $outcome
    Add-Content -LiteralPath $result -Encoding UTF8 -Value $outcome
} finally {
    if ($started) {
        try { Invoke-WraithLogman @('stop','-n',$name); 'Capture stopped.' }
        catch { Write-Warning "Stop was not confirmed. The 25-second duration limit applies. $_" }
    }
    if ($created) {
        try { Invoke-WraithLogman @('delete','-n',$name) }
        catch { Write-Warning "Could not remove the temporary collector $name. $_" }
    }
}
$captures = @(Get-ChildItem -LiteralPath $directory -File -Filter '*.etl' | Where-Object { $_.Length -gt 0 })
if (!$captures.Count) { throw 'No local trace file found.' }
"Local trace in artifacts\$name. Keep the raw ETL private."
