#requires -Version 5.1
<#
.SYNOPSIS
Summarize QBD transfers in a local Windows x64 USB-Headers, USB-Rate or USB-Data trace.
.DESCRIPTION
Offline, no administrator rights. This is a narrow decoder for the observed
uncompressed 128 KiB ETL buffers, x64 EVENT_HEADER and UCX v0/v1 transfer layout.
It refuses incomplete or unrecognized captures. Never prints device paths,
USB serial numbers, handles, other devices' transfers or packet data.
#>
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Path, [switch]$Json)
$ErrorActionPreference = 'Stop'
$file = Get-Item -LiteralPath $Path
if ($file.Extension -ne '.etl' -or $file.Length -gt 24MB -or $file.Length -lt 256KB -or
    $file.Length % 128KB -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Expected a completed local QBD ETL, 128 KiB buffers, maximum 24 MiB.'
}
$bytes = [IO.File]::ReadAllBytes($file.FullName)
function Read-U16([int]$pos) { [BitConverter]::ToUInt16($bytes, $pos) }
function Read-U32([int]$pos) { [BitConverter]::ToUInt32($bytes, $pos) }
function Read-U64([int]$pos) { [BitConverter]::ToUInt64($bytes, $pos) }

# First buffer: WMI_BUFFER_HEADER, system event, TRACE_LOGFILE_HEADER.
$frequency = Read-U64 0x168
$startTick = Read-U64 0x58
$end = Read-U64 0x78
$start = Read-U64 0x170
if ((Read-U32 0x68) -ne 128KB -or (Read-U32 0x94) -ne 8 -or (Read-U32 0x178) -ne 1 -or
    (Read-U32 0x8c) -ne ($bytes.Length / 128KB) -or !$frequency -or $end -le $start) {
    throw 'Unsupported ETL clock, format or incomplete trace.'
}
if ((Read-U32 0x98) -or (Read-U32 0x17c)) { throw 'Trace reports lost events or buffers.' }
# Subtract and scale in decimal so half-microsecond timestamps round identically
# under .NET Framework and modern .NET. Round intervals only after subtraction.
$duration = ([decimal]$end - [decimal]$start) / 10000
$transfers = [Collections.Generic.List[object]]::new()
$devices = @{}
$rundown = @{}
for ($base=128KB; $base -lt $bytes.Length; $base+=128KB) {
    $used = Read-U32 ($base + 48)
    if ((Read-U32 $base) -ne 128KB -or $used -gt 128KB -or $used -lt 72) { throw 'Invalid buffer.' }
    $cursor = $base + 72
    while ($cursor -lt $base + $used) {
        $offset = $cursor
        $length = Read-U16 $offset
        $limit = $offset + $length
        if ($length -lt 80 -or $limit -gt $base + $used -or (Read-U16 ($offset + 2)) -ne 0xc013) {
            throw 'Unsupported ETL record.'
        }
        $cursor += ($length + 7) -band (-8)
        $id = Read-U16 ($offset + 40)
        if ($id -notin 4,6,20,21,23,24,26,27) { continue }
        $provider = [guid]::new([byte[]]$bytes[($offset+24)..($offset+39)])
        $data = $offset + 80
        if ((Read-U16 ($offset + 4)) -band 1) {
            do {
                if ($data + 8 -gt $limit) { throw 'Truncated extended header.' }
                $span = Read-U16 $data
                if ($span -lt 8 -or $data + $span -gt $limit) { throw 'Invalid extended header.' }
                $more = (Read-U16 ($data+4)) -band 1
                $data += $span
            } while ($more)
        }
        # Match the QBD descriptor in both hub and host-controller rundown.
        if ($provider -eq [guid]'ac52ad17-cc01-4f85-8df5-4dce4333c99b' -and $id -eq 6 -and $limit-$data -ge 34) {
            if ([BitConverter]::ToString($bytes,$data,$limit-$data).Contains('12-01-10-01-02-00-00-08-18-09-04-71-00-01')) {
                $devices[(Read-U64 ($data+8))] = $true
            }
        } elseif ($provider -eq [guid]'30e1d284-5d88-459c-83fd-6345b39b19ec' -and $id -eq 4 -and $limit-$data -ge 90) {
            if ([BitConverter]::ToString($bytes,$data+72,14) -eq '12-01-10-01-02-00-00-08-18-09-04-71-00-01') {
                $rundown[(Read-U64 ($data+16))] = $true
            }
        } elseif ($provider -eq [guid]'36da592d-e43a-4e28-af6f-4bc57c5a11e8' -and $id -ge 20) {
            $expectedVersion = if ($id -in 20,23,26) { 0 } else { 1 }
            if ($limit-$data -lt 80 -or $bytes[$offset+42] -ne $expectedVersion) { throw 'Unknown UCX transfer layout.' }
            $transfers.Add([pscustomobject]@{ id=$id; tick=(Read-U64 ($offset+16)); ptr=$data; end=$limit })
        }
    }
}
if ($devices.Count -ne 1 -or $rundown.Count -ne 1) { throw 'Expected one QBD in both Windows USB inventories.' }
$key = @($devices.Keys)[0]
if (!$key -or !$rundown.ContainsKey($key)) { throw 'USB device records disagree.' }
$pending = @{}
$rows = [Collections.Generic.List[object]]::new()
foreach ($eventRow in $transfers | Sort-Object tick) {
    $p = $eventRow.ptr
    if ((Read-U64 ($p+8)) -ne $key) { continue }
    # The two request identifiers can be reused after completion.
    $pair = '{0}-{1}' -f (Read-U64 ($p+24)),(Read-U64 ($p+32))
    $urb = $p + 40
    $size = Read-U16 $urb
    $kind = Read-U16 ($urb+2)
    $status = Read-U32 ($urb+4)
    if ($urb+$size -gt $eventRow.end -or (Read-U64 ($urb+8)) -ne $key -or
        !(($kind -eq 9 -and $size -eq 128) -or ($kind -in 8,50 -and $size -eq 136))) {
        throw 'Unrecognized USB request block.'
    }
    $ms = ([decimal]$eventRow.tick - [decimal]$startTick) * 1000 / [decimal]$frequency
    $count = Read-U32 ($urb+36)
    if ($eventRow.id -in 20,23,26) {
        if ($status -ne 0x40000000 -or $pending.ContainsKey($pair)) { throw 'Unexpected request sequence.' }
        $label = if ((Read-U32 ($urb+32)) -band 1) { 'Data IN' } else { 'Data OUT' }
        if ($kind -ne 9) {
            $label = switch ([BitConverter]::ToString($bytes,$urb+$size-8,8)) {
                'A1-21-00-00-00-00-07-00' { 'GET_LINE_CODING' }
                '21-20-00-00-00-00-07-00' { 'SET_LINE_CODING' }
                { $_ -match '^21-22-0[0-3]-00-00-00-00-00$' } { 'SET_CONTROL_LINE_STATE' }
                default { 'Other control' }
            }
        }
        $row = [pscustomobject]@{ timeMs=[math]::Round($ms,3); request=$label; requested=$count; transferred=$null;
            status='no completion in trace'; elapsedMs=[math]::Round($duration-$ms,3) }
        $pending[$pair] = @{ row=$row; startMs=$ms }
        $rows.Add($row)
    } elseif ($pending.ContainsKey($pair)) {
        $row = $pending[$pair].row
        $row.transferred = $count
        $row.status = '0x{0:X8}' -f $status
        $row.elapsedMs = [math]::Round($ms-$pending[$pair].startMs,3)
        $pending.Remove($pair)
    }
}
if (!$rows.Count) { throw 'No QBD transfers in this capture.' }
$duration = [math]::Round($duration,3)
if ($Json) {
    [pscustomobject]@{ usbId='0918:7104'; durationMs=$duration; transfers=$rows.ToArray() } |
        ConvertTo-Json -Depth 5
} else {
    "QBD 0918:7104, $duration ms. Elapsed time runs to completion or end of capture."
    $rows.ToArray() | Format-Table -AutoSize
}
