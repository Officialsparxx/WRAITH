#requires -Version 5.1
# Offline fixtures only. Never enumerate devices, launch a CLI or open ports.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'check-obd.ps1')

function Assert-ObdFixture($Condition, $Description) {
    if (!$Condition) { throw "OBD fixture failed: $Description" }
}

$timeout = @'
    DEVPKEY_Device_InstanceId [String]:
        USB\VID_0918&PID_7104\PRIVATE-SERIAL
    DEVPKEY_Device_FriendlyName [String]:
        PRIVATE-LABEL (COM3)
    DEVPKEY_Device_Class [String]:
        Ports
    DEVPKEY_Device_DevNodeStatus [UINT32]:
        0x01806400 (25191424)
    DEVPKEY_Device_ProblemCode [UINT32]:
        0x0000000A (10)
    DEVPKEY_Device_ProblemStatus [NTSTATUS]:
        0xC00000B5
    DEVPKEY_Device_MatchingDeviceId [String]:
        usb\class_02&subclass_02&prot_01
    DEVPKEY_Device_DriverInfPath [String]:
        usbser.inf
    DEVPKEY_Device_DriverVersion [String]:
        10.0.26100.10248
'@
$ready = $timeout.Replace('0x01806400','0x01806008').Replace('0x0000000A (10)','0x00000000 (0)').Replace('0xC00000B5','0x00000000')
$ftdi = $ready.Replace('USB\VID_0918&PID_7104\','FTDIBUS\VID_0403+PID_6001+').Replace('COM3','com14').Replace('usb\class_02&subclass_02&prot_01','FTDIBUS\VID_0403+PID_6001')
$other = $ready.Replace('USB\VID_0918&PID_7104','BTHENUM\VID_0918&PID_7104')
$rows = @(ConvertFrom-WraithPnp (@($timeout, '', $ftdi, '', $other)) @('COM3','COM14'))
Assert-ObdFixture ($rows.Count -eq 2) 'non-USB device ignored'
$failed = $rows[0]
Assert-ObdFixture ($failed.usbId -ceq '0918:7104' -and $failed.port -ceq 'COM3' -and
    $failed.state -eq 'start_timeout' -and $failed.problemCode -eq 10 -and
    $failed.problemStatus -ceq '0xC00000B5') 'startup timeout overrides stale COM listing'
Assert-ObdFixture ($failed.driver -eq 'usbser.inf' -and $failed.driverVersion -eq '10.0.26100.10248' -and
    $failed.driverMatch -ceq 'USB\CLASS_02&SUBCLASS_02&PROT_01') 'USB CDC driver match'
Assert-ObdFixture ($rows[1].usbId -eq '0403:6001' -and $rows[1].driverMatch -eq '0403:6001' -and
    $rows[1].port -ceq 'COM14' -and $rows[1].state -eq 'listed') 'FTDI child port'
Assert-ObdFixture (($rows | ConvertTo-Json) -notmatch 'PRIVATE|VID_|PID_') 'private details omitted'

$states = @{
    start_failed = $timeout.Replace('0xC00000B5','0xC0000001')
    driver_missing = $timeout.Replace('0x0000000A (10)','0x0000001C (28)').Replace(' (COM3)','').Replace('Ports','Unknown')
    device_error = $timeout.Replace('0x0000000A (10)','0x0000002B (43)')
    start_unconfirmed = $ready.Replace('ProblemCode','MissingCode')
    port_unavailable = $ready.Replace(' (COM3)','')
    listed = $ready
}
foreach ($state in $states.Keys) {
    $row = ConvertFrom-WraithPnp ($states[$state] -split '\r?\n') @('COM3')
    Assert-ObdFixture ($row.state -eq $state -and (Get-WraithUsbAdvice $state)) $state
}
$missing = ConvertFrom-WraithPnp $ready @()
Assert-ObdFixture ($missing.state -eq 'port_unavailable') 'COM label alone is insufficient'
$bindings = @{}
$listed = ConvertFrom-WraithPnp $ready @('COM3') $bindings
Assert-ObdFixture ($bindings.COM3 -ceq 'USB\VID_0918&PID_7104\PRIVATE-SERIAL' -and
    ($listed | ConvertTo-Json) -notmatch 'PRIVATE') 'private binding kept outside the report'

# Model the native request command and its exit status using a local function.
function Invoke-ObdFixtureCli($Mode) {
    Assert-ObdFixture ($Mode -ceq 'request') 'CLI mode'
    $req = ($input | ConvertFrom-Json)
    $script:seen += $req.command
    Assert-ObdFixture ($req.protocolVersion -eq 1) 'protocol version'
    $global:LASTEXITCODE = 0
    if ($req.command -ceq 'adapters.list') {
        $adapter = @{name='COM3'; kind='usb'; usbVid='0918'; usbPid='7104'; portFingerprint=('a' * 64)}
        $result = @{portsOpened=$false; adapters=@($adapter)}
        switch ($script:scenario) {
            'moved' { $adapter.usbPid = '7105' }
            'duplicate' { $result.adapters += $adapter }
            'badHash' { $adapter.portFingerprint = 'not-hex' }
            'opened' { $result.portsOpened = $true }
            'malformed' { return '{' }
        }
    } elseif ($req.command -ceq 'obd.adapter') {
        $connection = $req.args.connection
        Assert-ObdFixture ($connection.port -ceq 'COM3' -and $connection.baudRate -eq 38400 -and
            $connection.expectedPortFingerprint -ceq ('a' * 64)) 'bound adapter request'
        $result = @{port='COM3'; baudRate=38400; resetBanner='TEST'; adapterIdentity='TEST';
            vehicleQueriesSent=0; hardwareVerified=$false}
        switch ($script:scenario) {
            'changed' { $global:LASTEXITCODE = 1; return '{"protocolVersion":1,"ok":false,"error":{"code":"port_changed"}}' }
            'queried' { $result.vehicleQueriesSent = 1 }
            'verified' { $result.hardwareVerified = $true }
            'quotedCount' { $result.vehicleQueriesSent = '0' }
            'quotedRate' { $result.baudRate = '38400' }
            'blankBanner' { $result.resetBanner = ' ' }
        }
    } else { throw "Unexpected command $($req.command)" }
    @{protocolVersion=1; ok=$true; result=$result} | ConvertTo-Json -Depth 6 -Compress
}

function Test-ObdRejection($Case, $Devices, $ExpectedCalls, $ExpectedError) {
    $script:seen = @()
    $script:scenario = $Case
    $message = ''
    try { $null = Invoke-WraithAdapterCheck $Devices '0918:7104' COM3 38400 Invoke-ObdFixtureCli }
    catch { $message = $_.Exception.Message }
    Assert-ObdFixture ($message -match $ExpectedError -and ($script:seen -join ',') -ceq $ExpectedCalls) "$Case ($message)"
}

$script:seen = @()
$script:scenario = 'normal'
$reply = Invoke-WraithAdapterCheck @($listed) '0918:7104' COM3 38400 Invoke-ObdFixtureCli
$both = 'adapters.list,obd.adapter'
Assert-ObdFixture (($script:seen -join ',') -ceq $both -and $reply.adapterIdentity -ceq 'TEST') 'adapter only'
Test-ObdRejection 'absent' @() '' 'No unique'
Test-ObdRejection 'failed' @($failed) '' 'No unique'
Test-ObdRejection 'missing' @($missing) '' 'No unique'
Test-ObdRejection 'ambiguous' @($listed,$listed) '' 'No unique'
Test-ObdRejection 'wrong ID' @(ConvertFrom-WraithPnp ($ready.Replace('0918','1234')) @('COM3')) '' 'No unique'
foreach ($case in 'moved','duplicate','badHash','opened') {
    Test-ObdRejection $case @($listed) 'adapters.list' 'metadata'
}
Test-ObdRejection 'malformed' @($listed) 'adapters.list' 'Invalid JSON'
Test-ObdRejection 'changed' @($listed) $both 'port_changed'
foreach ($case in 'queried','verified','quotedCount','quotedRate','blankBanner') {
    Test-ObdRejection $case @($listed) $both 'Unexpected'
}

# Replace the recheck after Open with synthetic Windows data, including a
# different USB instance reusing the same VID, PID and port.
function Get-WraithUsbSnapshot([hashtable]$Bindings) {
    $Bindings.COM3 = $script:bindings.COM3
    if ($script:scenario -eq 'swapped') { $Bindings.COM3 += '-OTHER' }
    $script:listed
}

function Test-ObdSerial($Case, $Replies, $ExpectedWrites, $ExpectedError, [switch]$OpenOnly, [switch]$Direct, [switch]$Dtr, [switch]$Reset, [int]$Rate=0) {
    $script:scenario = $Case
    $serial = [pscustomobject]@{
        PortName='COM3'; BaudRate=38400; Replies=$Replies; Index=0; Writes=@()
        Opened=$false; Configured=$false; Cleared=$false; Disposed=$false; Signaled=$false; RequestedRate=0
    }
    $serial | Add-Member ScriptMethod Open {
        if ($script:scenario -eq 'denied') { throw [UnauthorizedAccessException]::new() }
        $this.Opened = $true
    }
    $serial | Add-Member ScriptMethod Configure {
        if (!$this.Opened -or $this.Disposed) { throw 'Configure out of order' }
        $this.Configured = $true
        if ($script:scenario -eq 'configFailed') { throw 'SetCommState failed, Win32 121.' }
    }
    $serial | Add-Member ScriptMethod AssertTerminalReady {
        if (!$this.Opened -or $this.Cleared -or $this.Disposed) { throw 'Terminal ready out of order' }
        $this.Signaled = $true
        if ($script:scenario -eq 'dtrFailed') { throw 'SETDTR failed' }
    }
    $serial | Add-Member ScriptMethod RequestHostRate {
        if (!$this.Opened -or $this.Cleared -or $this.Disposed) { throw 'Rate request out of order' }
        $this.RequestedRate = $args[0]
        if ($script:scenario -eq 'rateFailed') { throw 'Host rate request failed' }
    }
    $serial | Add-Member ScriptMethod DiscardInBuffer {
        if ($script:scenario -eq 'stale') { throw 'Unexpected input before ATI' }
        $this.Cleared = $true
    }
    $serial | Add-Member ScriptMethod Write {
        $this.Writes += $args[0]
        if (!$this.Opened -or !$this.Cleared -or $this.Disposed) { throw 'Write out of order' }
    }
    $serial | Add-Member ScriptMethod ReadByte {
        if ($this.Index -ge $this.Replies.Length) {
            Start-Sleep -Milliseconds 50
            throw [TimeoutException]::new()
        }
        $this.Index++
        [int]$this.Replies[$this.Index - 1]
    }
    $serial | Add-Member ScriptMethod Dispose { $this.Disposed = $true }

    $message = ''
    try { $answer = Invoke-WraithSerialIdentity $serial '0918:7104' $script:bindings.COM3 -NoCommands:$OpenOnly -IdentityOnly:$Direct -TerminalReady:$Dtr -ResetBeforeId:$Reset -HostRate $Rate }
    catch { $message = $_.Exception.Message }
    Assert-ObdFixture ($serial.Disposed -and [string]::Equals(($serial.Writes -join '|'), $ExpectedWrites)) "$Case writes and disposal ($message)"
    Assert-ObdFixture ($serial.Signaled -eq ($Dtr -and $Case -notin 'denied','swapped')) "$Case DTR gating"
    $expectedRate = if ($Case -in 'denied','swapped') { 0 } else { $Rate }
    Assert-ObdFixture ($serial.RequestedRate -eq $expectedRate) "$Case host rate gating"
    if ($ExpectedError) {
        Assert-ObdFixture ($message -match $ExpectedError) "$Case error ($message)"
        if ($Case -in 'swapped','denied') { Assert-ObdFixture (!$serial.Configured) "$Case before configuration" }
    } elseif ($Reset) {
        Assert-ObdFixture (!$message -and !$serial.Configured -and $serial.Cleared -and $null -eq $answer.baudRate -and
            $answer.resetBanner -ceq 'ELM327 v1.5' -and $answer.adapterIdentity -ceq 'ELM327 v1.5') 'direct reset and identity'
    } elseif ($Direct) {
        Assert-ObdFixture (!$message -and !$serial.Configured -and $serial.Cleared -and $null -eq $answer.baudRate -and
            !$answer.resetBanner -and $answer.adapterIdentity -ceq 'ELM327 v1.5') 'ATI only, unknown line rate'
    } elseif ($OpenOnly) {
        Assert-ObdFixture (!$message -and $serial.Opened -and $serial.Configured -and !$serial.Cleared -and $serial.Index -eq 0 -and
            $answer.port -ceq 'COM3' -and !$answer.adapterIdentity) 'open only, no reads, writes or banner'
    } else {
        Assert-ObdFixture (!$message -and $answer.resetBanner -ceq 'ELM327 v1.5' -and
            $answer.adapterIdentity -ceq 'ELM327 v1.5') "echo and prompt handling ($message)"
    }
}

Test-ObdSerial 'echo' "ATZ`r`n`0ELM327 v1.5`r>ATI`rELM327 v1.5`r>" "ATZ`r|ATI`r" ''
Test-ObdSerial 'timeout' "ELM327 v1.5`r" "ATZ`r" 'complete prompt'
Test-ObdSerial 'malformed' "ELM327 v1.5`rERROR`r>" "ATZ`r" 'unrecognized identity'
Test-ObdSerial 'garbage' ([string][char]255) "ATZ`r" 'non-ASCII'
Test-ObdSerial 'denied' '' '' 'denied port access'
Test-ObdSerial 'swapped' '' '' 'instance changed'
Test-ObdSerial 'port' '' '' '' -OpenOnly
Test-ObdSerial 'denied' '' '' 'denied port access' -OpenOnly
Test-ObdSerial 'swapped' '' '' 'instance changed' -OpenOnly
Test-ObdSerial 'configFailed' '' '' 'SetCommState failed' -OpenOnly
Test-ObdSerial 'direct' "ATI`rELM327 v1.5`r>" "ATI`r" '' -Direct
Test-ObdSerial 'swapped' '' '' 'instance changed' -Direct
Test-ObdSerial 'stale' '' '' 'Unexpected input' -Direct
Test-ObdSerial 'denied' '' '' 'denied port access' -Direct
Test-ObdSerial 'timeout' '' "ATI`r" 'complete prompt' -Direct
Test-ObdSerial 'error' "ATI`r?`r>" "ATI`r" 'unrecognized identity' -Direct
Test-ObdSerial 'direct' "ATI`rELM327 v1.5`r>" "ATI`r" '' -Direct -Dtr
Test-ObdSerial 'swapped' '' '' 'instance changed' -Direct -Dtr
Test-ObdSerial 'dtrFailed' '' '' 'SETDTR failed' -Direct -Dtr
Test-ObdSerial 'reset' "ATZ`rELM327 v1.5`r>ATI`rELM327 v1.5`r>" "ATZ`r|ATI`r" '' -Direct -Reset
Test-ObdSerial 'error' "ATZ`r?`r>" "ATZ`r" 'unrecognized identity' -Direct -Reset
Test-ObdSerial 'timeout' '' "ATZ`r" 'complete prompt' -Direct -Reset
Test-ObdSerial 'swapped' '' '' 'instance changed' -Direct -Reset
Test-ObdSerial 'rate' "ELM327 v1.5`r>ELM327 v1.5`r>" "ATZ`r|ATI`r" '' -Direct -Reset -Rate 38400
Test-ObdSerial 'rateFailed' '' '' 'Host rate request failed' -Direct -Reset -Rate 38400
Test-ObdSerial 'swapped' '' '' 'instance changed' -Direct -Reset -Rate 38400

# Compile the diagnostic and check native structure size and port validation.
# Never call Open or Configure on a real PortTrace here.
Add-Type -Path (Join-Path $PSScriptRoot 'PortTrace.cs')
$trace = [Wraith.PortTrace]::new('COM3', 38400, $false)
Assert-ObdFixture ($trace.PortName -ceq 'COM3' -and $trace.BaudRate -eq 38400 -and
    !$trace.PSObject.Methods['ReadByte'] -and !$trace.PSObject.Methods['Write']) 'native trace has no data methods'
$trace.Dispose()
$direct = [Wraith.DirectIdentity]::new('COM3', $false)
Assert-ObdFixture ($null -eq $direct.BaudRate) 'direct mode never reports a predetermined baud'
Assert-ObdFixture ([Wraith.DirectIdentity]::StartupLabel([Text.Encoding]::ASCII.GetBytes("`0`rELM327 v1.5`r`n>")) -ceq 'ELM327 v1.5') 'recognize spontaneous banner'
Assert-ObdFixture ([Wraith.DirectIdentity]::StartupLabel([byte[]](0, 0, 13, 10, 62)) -eq 'padding or prompt') 'startup padding'
Assert-ObdFixture ([Wraith.DirectIdentity]::StartupLabel([byte[]](0, 63, 13, 10)) -eq 'startup marker 00-3F-0D-0A') 'QBD startup marker is not an identity'
Assert-ObdFixture ([Wraith.DirectIdentity]::StartupLabel([Text.Encoding]::ASCII.GetBytes('PRIVATE-DATA')) -notmatch 'PRIVATE') 'startup privacy'
$blocked = $false
try { $direct.Configure() } catch { $blocked = $_.Exception.GetBaseException() -is [InvalidOperationException] }
Assert-ObdFixture $blocked 'direct mode cannot change line coding'
foreach ($command in "ATZ`r", "0100`r", "`r", "ATI`r") {
    $blocked = $false
    try { $direct.Write($command) } catch { $blocked = $_.Exception.GetBaseException() -is [InvalidOperationException] }
    Assert-ObdFixture $blocked 'direct mode cannot write before preparation'
}
$direct.Dispose()
foreach ($bad in 'COM0','COM3\other','COM3 ', "COM3`n", 'NUL') {
    $rejected = $false
    try { $null = [Wraith.PortTrace]::new($bad, 38400, $false) }
    catch { $rejected = $_.Exception.GetBaseException() -is [ArgumentException] }
    Assert-ObdFixture $rejected 'invalid native port'
}
'PASS offline USB diagnostics, privacy, CLI and standalone serial checks'
