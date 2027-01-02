#requires -Version 5.1
<#
.SYNOPSIS
Inspect Windows 11 USB serial devices without opening any ports.
.DESCRIPTION
Run from the portable or source folder. Watch mode prints changes only.
-CheckAdapter COMn requires the confirmed USB ID and either a trusted
WRAITH CLI or -Standalone. Add -OpenOnly to -Standalone to skip ATZ/ATI.
Use -DirectIdentity with -Standalone for ATI only. It inherits the line settings
unless -BaudRate is explicitly supplied for a single Windows host rate request.
Add -ResetFirst to require a valid ATZ response before that direct ATI.
The interactive menu requires an explicit port and test before opening.
.EXAMPLE
.\scripts\check-obd.ps1 -WatchSeconds 30
.EXAMPLE
.\scripts\check-obd.ps1 -UsbId 0918:7104 -Json
.EXAMPLE
.\scripts\check-obd.ps1 -UsbId 0918:7104 -CheckAdapter COM3 -CliPath .\wraith.exe
.EXAMPLE
.\scripts\check-obd.ps1 -UsbId 0918:7104 -CheckAdapter COM3 -Standalone
.EXAMPLE
.\scripts\check-obd.ps1 -UsbId 0918:7104 -CheckAdapter COM3 -Standalone -OpenOnly
#>
[CmdletBinding(DefaultParameterSetName='Scan')]
param(
    [Parameter(ParameterSetName='Menu',Mandatory)]
    [switch]$Interactive,
    [Parameter(ParameterSetName='Scan')]
    [ValidateRange(0,600)][int]$WatchSeconds = 0,
    [Parameter(ParameterSetName='Scan')]
    [Parameter(ParameterSetName='Check',Mandatory)]
    [Parameter(ParameterSetName='Standalone',Mandatory)]
    [ValidatePattern('^[0-9a-fA-F]{4}:[0-9a-fA-F]{4}\z')][string]$UsbId,
    [Parameter(ParameterSetName='Check',Mandatory)]
    [Parameter(ParameterSetName='Standalone',Mandatory)]
    [ValidatePattern('^COM[1-9][0-9]{0,4}\z')][string]$CheckAdapter,
    [Parameter(ParameterSetName='Check',Mandatory)]
    [string]$CliPath,
    [Parameter(ParameterSetName='Standalone',Mandatory)]
    [switch]$Standalone,
    [Parameter(ParameterSetName='Standalone')]
    [switch]$OpenOnly,
    [Parameter(ParameterSetName='Standalone')]
    [switch]$DirectIdentity,
    [Parameter(ParameterSetName='Standalone')]
    [switch]$ResetFirst,
    [Parameter(ParameterSetName='Standalone')]
    [switch]$AssertDtr,
    [Parameter(ParameterSetName='Check')]
    [Parameter(ParameterSetName='Standalone')]
    [ValidateRange(1200,2000000)][int]$BaudRate = 38400,
    [Parameter(ParameterSetName='Scan')]
    [Parameter(ParameterSetName='Check')]
    [Parameter(ParameterSetName='Standalone')]
    [switch]$Json
)

function ConvertFrom-WraithPnp {
    param([string[]]$Lines, [string[]]$Ports, [hashtable]$Bindings)

    # Use invariant property keys rather than localized PnPUtil headings.
    # Never export raw instance IDs, arbitrary device labels or serial numbers.
    foreach ($block in (($Lines -join [Environment]::NewLine) -split '\r?\n[ \t]*\r?\n')) {
        $props = @{}
        foreach ($item in [regex]::Matches($block, '(?m)^[ \t]+DEVPKEY_Device_(\w+)[ \t]+\[[^\r\n]+\]:[ \t]*\r?\n[ \t]+([^\r\n]+)')) {
            $props[$item.Groups[1].Value] = $item.Groups[2].Value.Trim()
        }
        if ($props.InstanceId -notmatch '^(USB|FTDIBUS)\\VID_([0-9A-F]{4})[&+]PID_([0-9A-F]{4})(?=[&+\\])') { continue }
        $id = "$($Matches[2]):$($Matches[3])".ToUpperInvariant()
        $match = $null
        if ($props.MatchingDeviceId -match '^USB\\Class_[a-f0-9]{2}(&SubClass_[a-f0-9]{2}(&Prot_[a-f0-9]{2})?)?$') {
            $match = $props.MatchingDeviceId.ToUpperInvariant()
        } elseif ($props.MatchingDeviceId -match '^(USB|FTDIBUS)\\VID_([a-f0-9]{4})[&+]PID_([a-f0-9]{4})\b') {
            $match = "$($Matches[2]):$($Matches[3])".ToUpperInvariant()
        }
        $port = $null
        if ($props.FriendlyName -match '\((COM[1-9][0-9]{0,4})\)$') { $port = $Matches[1].ToUpperInvariant() }
        $code = $null
        if ($props.ProblemCode -match '^0x([0-9a-f]{8})\b') { $code = [Convert]::ToUInt32($Matches[1],16) }
        $status = $null
        if ($props.ProblemStatus -match '^0x([0-9a-f]{8})\b') { $status = '0x' + $Matches[1].ToUpperInvariant() }
        $started = $false
        if ($props.DevNodeStatus -match '^0x([0-9a-f]{8})\b') {
            # cfg.h DN_STARTED and DN_HAS_PROBLEM
            $started = ([Convert]::ToUInt32($Matches[1],16) -band 0x408) -eq 8
        }
        if (!$port -and $props.Class -ne 'Ports' -and $props.Service -ne 'usbser' -and !$code) { continue }
        if ($null -ne $Bindings -and $port) {
            # Keep private instance identity in memory only for the recheck after open.
            $Bindings[$port] = $props.InstanceId
        }

        $state = if ($code -eq 10 -and $status -eq '0xC00000B5') { 'start_timeout' }
                 elseif ($code -eq 10) { 'start_failed' }
                 elseif ($code -eq 28) { 'driver_missing' }
                 elseif ($code) { 'device_error' }
                 elseif (!$started -or $null -eq $code) { 'start_unconfirmed' }
                 elseif (!$port -or $Ports -notcontains $port) { 'port_unavailable' }
                 else { 'listed' }

        [pscustomobject]@{
            usbId = $id
            port = $port
            state = $state
            problemCode = $code
            problemStatus = $status
            driverMatch = $match
            driver = $(if ($props.DriverInfPath -match '^[a-z0-9_-]+\.inf$') { $props.DriverInfPath })
            driverVersion = $(if ($props.DriverVersion -match '^\d+(\.\d+){1,3}$') { $props.DriverVersion })
        }
    }
}

function Get-WraithUsbSnapshot([hashtable]$Bindings) {
    # /properties and /bus require Windows 11 22H2 or later. Include FTDI
    # child COM devices via the Ports class. Ignore non-USB ports.
    $pnp = Join-Path ([Environment]::SystemDirectory) 'pnputil.exe'
    $usb = & $pnp /enum-devices /connected /bus USB /properties
    if ($LASTEXITCODE -ne 0 -or !($usb -match 'DEVPKEY_Device_InstanceId ')) {
        throw 'No usable USB properties from PnPUtil. Check Device Manager or use Windows 11 22H2 or newer.'
    }
    $serial = & $pnp /enum-devices /connected /class Ports /properties
    if ($LASTEXITCODE -ne 0) { throw 'Could not enumerate the Windows Ports class.' }
    $ports = [System.IO.Ports.SerialPort]::GetPortNames()
    $rows = @(ConvertFrom-WraithPnp $usb $ports $Bindings)
    # The USB bus query already included direct USB serial devices.
    foreach ($block in (($serial -join [Environment]::NewLine) -split '\r?\n[ \t]*\r?\n')) {
        if ($block -match '(?im)^\s*FTDIBUS\\VID_') {
            $rows += @(ConvertFrom-WraithPnp $block $ports $Bindings)
        }
    }
    $rows | Sort-Object usbId,port,state
}

function Get-WraithUsbAdvice([string]$State) {
    switch ($State) {
        'start_timeout' { 'Windows timed out starting the device. Try a different direct USB port and check the adapter power requirements.' }
        'start_failed' { 'Windows could not start the device. Check Device Manager, the adapter instructions and Windows Update.' }
        'driver_missing' { 'No driver installed. Use Windows Update or the manufacturer driver for this hardware ID.' }
        'device_error' { 'Check this problem code in Device Manager. Confirm which USB device it belongs to.' }
        'start_unconfirmed' { 'Windows has not confirmed startup. Reconnect, wait and rescan.' }
        'port_unavailable' { 'No matching serial port is available. Check the driver and rescan.' }
        'listed' { 'Confirm the cable by unplugging and rescanning before using Check adapter. ELM and vehicle support are unverified.' }
    }
}

function Test-WraithInteger($Value) {
    # ConvertFrom-Json emits Int32 on Windows PowerShell and Int64 on PowerShell 7.
    $Value -is [int] -or $Value -is [long]
}

function Invoke-WraithRequest($Path, [ValidateSet('adapters.list','obd.adapter')]$Command, $Arguments) {
    $request = @{ protocolVersion = 1; command = $Command; args = $Arguments }
    $reply = $request | ConvertTo-Json -Depth 5 -Compress | & $Path request
    $exitCode = $LASTEXITCODE
    try { $response = ($reply -join '') | ConvertFrom-Json -ErrorAction Stop }
    catch { throw 'Invalid JSON from WRAITH.' }
    if ($exitCode -ne 0 -or !(Test-WraithInteger $response.protocolVersion) -or
        $response.protocolVersion -ne 1 -or $response.ok -isnot [bool] -or !$response.ok) {
        $reason = if ($response.error.code -match '^[a-z_]{1,64}$') { $response.error.code } else { 'invalid_response' }
        throw "WRAITH $Command failed ($reason)."
    }
    $response.result
}

function Assert-WraithSelection($Devices, $Id, $Port) {
    $selected = @($Devices | Where-Object { $_.port -eq $Port })
    if ($selected.Count -ne 1 -or $selected[0].usbId -ne $Id -or $selected[0].state -ne 'listed') {
        throw 'No unique, started USB device matches that COM port and ID. Rescan before checking the adapter.'
    }
}

function Invoke-WraithAdapterCheck($Devices, $Id, $Port, $Rate, $Path) {
    Assert-WraithSelection $Devices $Id $Port
    $scan = Invoke-WraithRequest $Path 'adapters.list' @{}
    $ports = @($scan.adapters | Where-Object { $_.name -ceq $Port })
    $p = $ports[0]
    if ($scan.portsOpened -isnot [bool] -or $scan.portsOpened -or $ports.Count -ne 1 -or
        $p.kind -ne 'usb' -or "$($p.usbVid):$($p.usbPid)" -ne $Id -or
        $p.portFingerprint -isnot [string] -or $p.portFingerprint -notmatch '^[a-f0-9]{64}\z') {
        throw 'WRAITH could not verify the selected USB port metadata. Rescan and check the cable.'
    }

    # The Rust transport rechecks this fingerprint before and after opening.
    $connection = @{ port = $Port; expectedPortFingerprint = $p.portFingerprint; baudRate = $Rate }
    $check = Invoke-WraithRequest $Path 'obd.adapter' @{ connection = $connection }
    if ($check.port -isnot [string] -or $check.port -cne $Port -or
        !(Test-WraithInteger $check.baudRate) -or $check.baudRate -ne $Rate -or
        !(Test-WraithInteger $check.vehicleQueriesSent) -or $check.vehicleQueriesSent -ne 0 -or
        $check.hardwareVerified -isnot [bool] -or $check.hardwareVerified) {
        throw 'Unexpected adapter check response. Discard this result.'
    }
    foreach ($banner in @($check.resetBanner, $check.adapterIdentity)) {
        if ($banner -isnot [string] -or $banner.Length -gt 256 -or $banner -match '\p{Cc}' -or $banner -notmatch '[a-z]') {
            throw 'Unexpected adapter check response. Discard this result.'
        }
    }
    $check
}

function Read-WraithIdentity($Device, [ValidateSet('ATZ','ATI')][string]$Command, [switch]$ShowSteps,
    [ValidateRange(100,4000)][int]$WaitMs=1500) {
    # Never send a bare CR, retry, or continue past a missing prompt.
    if ($ShowSteps) { Write-Host "Sending $Command to the adapter..." }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $Device.Write($Command + [char]13)
    if ($ShowSteps) { Write-Host "Waiting for the $Command prompt..." }
    $text = [Text.StringBuilder]::new()
    for ($count = 0; $count -lt 8192 -and $timer.ElapsedMilliseconds -lt $WaitMs; $count++) {
        try { $b = $Device.ReadByte() }
        catch {
            if ($_.Exception.GetBaseException() -is [TimeoutException]) { continue }
            throw
        }
        if ($b -eq 0) { continue }
        if ($b -eq 62) {
            $lines = @($text.ToString() -split '[\r\n]+' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
            if ($lines.Count -eq 2 -and $lines[0] -eq $Command) { $lines = @($lines[1]) }
            # Narrow standalone check. Leave unfamiliar banners to the Rust CLI.
            if ($lines.Count -ne 1 -or $lines[0] -notmatch '^(ELM|STN|OBD|VLINK|QBD)[a-z0-9. ()/_-]{1,125}$') {
                throw "$Command returned an unrecognized identity. Check stopped."
            }
            return $lines[0]
        }
        if ($b -notin @(10,13) -and ($b -lt 32 -or $b -gt 126)) {
            throw "$Command returned non-ASCII data. Check stopped."
        }
        [void]$text.Append([char]$b)
    }
    throw "$Command did not return a complete prompt within the limits. Check power and the documented baud rate."
}

function Invoke-WraithSerialIdentity($Device, $Id, $Instance, [switch]$ShowSteps, [switch]$NoCommands,
    [switch]$IdentityOnly, [switch]$TerminalReady, [switch]$ResetBeforeId, [int]$HostRate=0) {
    try {
        if ($ShowSteps) {
            if ($IdentityOnly) { Write-Host "Opening $($Device.PortName) with inherited settings (baud unknown)..." }
            else { Write-Host "Opening $($Device.PortName), requested rate $($Device.BaudRate) baud..." }
        }
        try { $Device.Open() }
        catch {
            if ($_.Exception.GetBaseException() -isnot [UnauthorizedAccessException]) { throw }
            throw 'Windows denied port access. Close other serial or scan programs and check access in your local session.'
        }
        if ($ShowSteps) { Write-Host 'Port open. Confirming the USB device again...' }
        $current = @{}
        $rows = @(Get-WraithUsbSnapshot $current)
        Assert-WraithSelection $rows $Id $Device.PortName
        if (!$Instance -or $current[$Device.PortName] -cne $Instance) {
            throw 'USB instance changed. No commands sent. Confirm the cable and rescan.'
        }
        if ($NoCommands) {
            $Device.Configure()
            return [pscustomobject]@{ port=$Device.PortName; baudRate=$Device.BaudRate }
        }
        if ($IdentityOnly -and $HostRate) { $Device.RequestHostRate($HostRate) }
        if ($IdentityOnly -and $TerminalReady) { $Device.AssertTerminalReady() }
        if ($ShowSteps) { Write-Host 'USB ID confirmed. Clearing old input...' }
        $Device.DiscardInBuffer()
        if ($IdentityOnly) {
            $reset = $null
            if ($ResetBeforeId) {
                $reset = Read-WraithIdentity $Device ATZ -ShowSteps:$ShowSteps -WaitMs 4000
                if ($ShowSteps) { Write-Host "ATZ response with prompt: $reset" }
            }
            $identity = Read-WraithIdentity $Device ATI -ShowSteps:$ShowSteps -WaitMs 4000
            if ($ShowSteps) { Write-Host "ATI response with prompt: $identity" }
            return [pscustomobject]@{ port=$Device.PortName; baudRate=$null; resetBanner=$reset; adapterIdentity=$identity }
        }
        $reset = Read-WraithIdentity $Device ATZ -ShowSteps:$ShowSteps
        $identity = Read-WraithIdentity $Device ATI -ShowSteps:$ShowSteps
        [pscustomobject]@{ port=$Device.PortName; baudRate=$Device.BaudRate; resetBanner=$reset; adapterIdentity=$identity }
    } catch {
        # Closing some CDC interfaces can stall even after a response or
        # error. Preserve the original step before starting cleanup.
        if ($ShowSteps -and ($IdentityOnly -or $NoCommands)) {
            Write-Host ("Stopped before cleanup: " + $_.Exception.GetBaseException().Message)
        }
        throw
    } finally {
        if ($ShowSteps) { Write-Host 'Releasing the port handle...' }
        $Device.Dispose()
    }
}

# SerialPort.ReadTimeout cannot bound Windows driver startup or Dispose.
# Run the explicit standalone test in a child with the same permissions.
# Only this worker can be terminated, never a process already using a port.
function Invoke-WraithBoundedCheck {
    $shell = if ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh.exe' } else { 'powershell.exe' }
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = Join-Path $PSHOME $shell
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.EnvironmentVariables['WRAITH_SERIAL_WORKER'] = '1'
    # Only validated COM, hexadecimal USB ID and numeric baud values are passed.
    $start.Arguments = '-NoProfile -NonInteractive -File "' + $PSCommandPath +
        '" -Standalone -CheckAdapter ' + $CheckAdapter + ' -UsbId ' + $UsbId
    if ($DirectIdentity) { $start.Arguments += ' -DirectIdentity' }
    if (!$DirectIdentity -or $explicitRate) { $start.Arguments += ' -BaudRate ' + $BaudRate }
    if ($AssertDtr) { $start.Arguments += ' -AssertDtr' }
    if ($ResetFirst) { $start.Arguments += ' -ResetFirst' }
    if ($Json) { $start.Arguments += ' -Json' }
    if ($OpenOnly) { $start.Arguments += ' -OpenOnly' }
    $worker = [Diagnostics.Process]::Start($start)
    try {
        $deadline = [Diagnostics.Stopwatch]::StartNew()
        $errors = $worker.StandardError.ReadToEndAsync()
        $line = $worker.StandardOutput.ReadLineAsync()
        while ($deadline.ElapsedMilliseconds -lt 15000) {
            if (!$line.Wait(100)) { continue }
            if ($null -eq $line.Result) {
                if ($worker.WaitForExit(100) -and $errors.Wait(100)) {
                    if ($worker.ExitCode -ne 0) {
                        $message = ($errors.Result -split '\r?\n(?:At |\s*\+)')[0].Trim()
                        if (!$message) { $message = 'The standalone test could not finish.' }
                        throw $message
                    }
                    return
                }
                continue
            }
            Write-Output $line.Result
            $line = $worker.StandardOutput.ReadLineAsync()
        }
        throw 'Standalone check timed out after 15 seconds. Review the last step shown. No automatic retry.'
    } finally {
        if (!$worker.HasExited) { $worker.Kill() }
        $worker.Dispose()
    }
}

# Dot-sourcing loads the functions for offline fixture tests only.
if ($MyInvocation.InvocationName -eq '.') { return }
$ErrorActionPreference = 'Stop'
if ($AssertDtr -and !$DirectIdentity) { throw 'AssertDtr requires DirectIdentity.' }
if ($ResetFirst -and (!$DirectIdentity -or $AssertDtr)) { throw 'ResetFirst requires DirectIdentity without AssertDtr.' }
$explicitRate = if ($DirectIdentity -and $PSBoundParameters.ContainsKey('BaudRate')) { $BaudRate } else { 0 }
if ($DirectIdentity -and ($OpenOnly -or ($AssertDtr -and $explicitRate))) {
    throw 'Do not combine DirectIdentity with OpenOnly or both DTR and an explicit rate.'
}
if ($Interactive) {
    'WRAITH USB test | Close other scanning programs first.'
    $available = @(Get-WraithUsbSnapshot | Where-Object { $_.state -eq 'listed' })
    if (!$available.Count) { throw 'No started USB serial port found. Check the cable and power.' }
    foreach ($row in $available) { "$($row.port)   USB $($row.usbId)   $($row.driver)" }
    $port = (Read-Host 'Enter the confirmed OBD port (e.g. COM3) or press Enter to cancel').Trim().ToUpperInvariant()
    if (!$port) { return }
    $selected = @($available | Where-Object { $_.port -ceq $port })
    if ($selected.Count -ne 1) { throw 'Choose one listed OBD port. Nothing was opened.' }
    $id = $selected[0].usbId
    "Selected $port, USB $id. No vehicle queries."
    '1  Test opening and closing only at 38400. Send no serial commands.'
    '2  Reset and identify the adapter at 38400 (ATZ, ATI).'
    '3  Reset and identify the adapter at 115200 (ATZ, ATI).'
    '4  Reset and identify the adapter at 9600 (ATZ, ATI).'
    $choice = Read-Host 'Choose a test or press Enter to cancel'
    if ($choice -notin '1','2','3','4') { return }
    $rate = @{'1'=38400; '2'=38400; '3'=115200; '4'=9600}[$choice]
    & $PSCommandPath -Standalone -CheckAdapter $port -UsbId $id -BaudRate $rate -OpenOnly:($choice -eq '1')
    return
}
if ($Standalone -and $env:WRAITH_SERIAL_WORKER -ne '1') {
    try { Invoke-WraithBoundedCheck }
    catch {
        [Console]::Error.WriteLine($_.Exception.Message)
        exit 1
    }
    return
}
if (!$Json -and $CheckAdapter) { Write-Host "Checking Windows USB and serial status for $UsbId on $CheckAdapter..." }
$timer = [Diagnostics.Stopwatch]::StartNew()
$previous = $null
do {
    $bindings = @{}
    $devices = @(Get-WraithUsbSnapshot $bindings)
    $visible = @($devices | Where-Object { !$UsbId -or $_.usbId -eq $UsbId })
    $report = [ordered]@{ devices = $visible; adapterCheck = 'not_run'; vehicleQueriesSent = 0 }
    if ($CheckAdapter) {
        $port = $CheckAdapter.ToUpperInvariant()
        if ($Standalone) {
            Assert-WraithSelection $devices $UsbId $port
            if ($DirectIdentity) {
                if (!$Json) {
                    if ($ResetFirst) { Write-Host 'Direct adapter reset. ATI only after a recognized ATZ prompt. No vehicle query.' }
                    else { Write-Host 'Direct test. One ATI only. No reset or vehicle query.' }
                }
                Add-Type -Path (Join-Path $PSScriptRoot 'PortTrace.cs')
                $device = [Wraith.DirectIdentity]::new($port, !$Json, [bool]$ResetFirst)
            } elseif ($OpenOnly) {
                if (!$Json) { Write-Host 'Preparing Windows port trace. No serial commands will be sent.' }
                Add-Type -Path (Join-Path $PSScriptRoot 'PortTrace.cs')
                $device = [Wraith.PortTrace]::new($port, $BaudRate, !$Json)
            } else {
                $device = [System.IO.Ports.SerialPort]::new($port, $BaudRate, [System.IO.Ports.Parity]::None, 8, [System.IO.Ports.StopBits]::One)
                $device.Handshake = [System.IO.Ports.Handshake]::None
                $device.DtrEnable = $false
                $device.RtsEnable = $false
                $device.ReadTimeout = 100
                $device.WriteTimeout = 500
            }
            $check = Invoke-WraithSerialIdentity $device $UsbId $bindings[$port] -ShowSteps:(!$Json) -NoCommands:$OpenOnly -IdentityOnly:$DirectIdentity -TerminalReady:$AssertDtr -ResetBeforeId:$ResetFirst -HostRate $explicitRate
            $report.transport = if ($ResetFirst) { 'direct_atz_ati' } elseif ($DirectIdentity) { 'direct_ati' } else { 'standalone' }
        } else {
            $exe = Get-Item -LiteralPath $CliPath
            if ($exe.PSIsContainer -or $exe.Name -ne 'wraith.exe') { throw 'Select your trusted wraith.exe CLI.' }
            if (!$Json) { Write-Host 'Checking the current port selection and adapter with WRAITH...' }
            $check = Invoke-WraithAdapterCheck $devices $UsbId $port $BaudRate $exe.FullName
            $report.transport = 'wraith-cli'
        }
        $report.checkedPort = $check.port
        $report.baudRate = $check.baudRate
        if ($DirectIdentity) {
            $report.adapterCheck = if ($ResetFirst) { 'responded' } else { 'identity_only' }
            if ($ResetFirst) { $report.bannersMatch = $check.resetBanner -eq $check.adapterIdentity }
            $report.dtrRequested = [bool]$AssertDtr
            if ($explicitRate) { $report.requestedHostRate = $explicitRate }
        } elseif ($OpenOnly) {
            $report.portCheck = 'opened_and_closed'
        } else {
            $report.adapterCheck = 'responded'
            $report.bannersMatch = $check.resetBanner -eq $check.adapterIdentity
        }
    }
    $summary = ConvertTo-Json -InputObject $report -Depth 4 -Compress
    if ($previous -ne $summary) {
        $previous = $summary
        if ($Json) { $summary }
        else {
            if ($WatchSeconds) { Get-Date -Format 'HH:mm:ss' }
            if (!$visible.Count) { 'No matching USB serial or problem devices. Check the cable and power, then reconnect.' }
            foreach ($row in $visible) {
                $line = "$($row.usbId)  $($row.port)  $($row.state)  $($row.driver) $($row.driverVersion)"
                if ($row.problemCode) { $line += "  Code $($row.problemCode) $($row.problemStatus)" }
                $line.Trim()
                if ($row.driverMatch) { "Driver matched $($row.driverMatch)" }
                if (!$CheckAdapter) { Get-WraithUsbAdvice $row.state }
            }
            if ($DirectIdentity) {
                if ($ResetFirst) { "ATZ: $($check.resetBanner)" }
                "ATI: $($check.adapterIdentity)"
                "Response on $port. Actual baud and vehicle support unverified."
            } elseif ($OpenOnly) {
                "$port opened and closed at $BaudRate baud. No serial commands sent. Adapter speed and identity are unverified."
            } elseif ($CheckAdapter) {
                "Adapter response at $BaudRate baud on $($check.port). No vehicle queries sent."
                "ATZ: $($check.resetBanner)"
                "ATI: $($check.adapterIdentity)"
                'These banners are self-reported. Vehicle protocol support remains unverified.'
            }
            else { 'Passive scan. No ports opened.' }
        }
    }
    if ($timer.Elapsed.TotalSeconds -ge $WatchSeconds) { break }
    Start-Sleep -Milliseconds 850
} while ($timer.Elapsed.TotalSeconds -lt $WatchSeconds)
