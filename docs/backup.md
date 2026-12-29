# Offline backup integrity

WRAITH can hash an existing image, verify it against a manifest, and assemble already supplied chunks with exact coverage checks. These commands never open a vehicle, read a file, write a file, upload a kernel or restore a PCM. The caller supplies bytes and metadata. A live stock-tune read for the 1997 supercharged Riviera remains research-only; see [Riviera backup research](riviera-backup-research.md).

## Desktop workflow

Use **Files** to inspect the baseline binary. Record its acquisition details before any edits. Enter the actual coverage and metadata, create a manifest, save it and keep the binary separately. A file size or a service-number lead is insufficient to assign the original ECU addresses. Only use the built-in practice data for invented addresses. Use **Open manifest** and **Verify image** to compare a separately acquired copy against the declaration. Check the status and any regions that disagree.

**Compare second image** compares exact file offsets without interpreting the data. For an offline CLI comparison use `firmware.compare` with `baselineHex` and `candidateHex`. Encode two hexadecimal digits per byte with no separators or prefix. Files are capped at 4 MiB each. The baseline must be nonempty. A zero-length candidate represents a fully truncated copy.

```json
{"protocolVersion":1,"command":"firmware.compare","args":{"baselineHex":"00010203FF","candidateHex":"00020203"}}
```

This changes one byte in the shared prefix and drops one byte at the end. Inspect `changedBytes` for unequal overlapping positions and `missingTailBytes` or `extraTailBytes` for length differences. `firstDifference` and `lastDifference` are inclusive offsets and can include a tail. Contiguous ranges use an exclusive upper bound. At most 128 ranges are returned, with `rangeCount` and `rangesTruncated` describing omissions. Byte counts cover the entire inputs. A shifted insertion can make every following offset differ. An unequal comparison exits successfully, so check `identical`.

Use [table definitions](table-definitions.md) only for an independently identified image. A manifest and a table definition serve different purposes.

## Commands and limits

Use the [CLI request envelope](cli.md) with `protocolVersion:1`, a command and `args`. JSON byte arrays contain integers from 0 to 255. The entire UTF-8 request, including whitespace and metadata, must fit within 20 MiB; compact JSON is preferable for large images. An image may contain at most 4 MiB (4,194,304 bytes). Unknown fields are rejected.

| Command | Arguments | Result |
|---|---|---|
| `backup.manifest` | `{context,regions,bytes}` | A manifest for exactly the supplied bytes |
| `backup.verify` | `{manifest,bytes}` | A verification report; a valid report can describe a mismatch |
| `backup.assemble` | `{context,regions,blockSize,chunks:[{address,bytes}]}` | `{bytes,manifest}` after complete ordered assembly |
| `firmware.read_plan` | `{target:"buick-riviera-1997-l67"}` | An unexecuted research plan; `liveReadSupported:false`, `memoryLayout:null` |

`context` requires all these fields:

| Field | Meaning and validation |
|---|---|
| `vehicleLabel`, `controllerLabel`, `adapterLabel`, `acquisitionTool` | Caller-supplied labels; each nonblank and at most 256 UTF-16 code units |
| `capturedAtUnixMs` | Caller-supplied acquisition timestamp, integer 0–9,007,199,254,740,991; the program does not verify it |
| `source` | `imported-file`, `scripted-fixture` or `transport-capture`; a caller assertion, not proof of acquisition |

Declare 1–32 `regions`, each `{name,startAddress,length}`. Names must be unique, nonblank and at most 64 UTF-16 code units. Addresses and lengths are unsigned 32-bit integers; lengths must be nonzero, regions must be sorted by ascending address without overlap, and no region may extend past the 32-bit address space. Combined lengths must not exceed 4 MiB.

The image is the **concatenation of the declared regions**, in order. Its length must equal their combined lengths. Gaps in ECU address space do not add padding to the file. WRAITH derives contiguous `fileOffset` values starting at zero. These declarations describe the caller's intended coverage; they do not establish the PCM's actual memory layout or include undeclared storage automatically.

For `backup.assemble`, `blockSize` must be 16–65,536. Each chunk must begin at the next expected address and contain exactly `min(blockSize, remaining bytes in that region)` bytes. A chunk cannot cross a region boundary. Missing, duplicate, reordered, extra or incorrectly sized chunks reject the operation; no padding or partial image is returned. This is offline assembly, not a command to acquire those chunks.

## Manifest and verification fields

The manifest contains:

| Field | Value |
|---|---|
| `schemaVersion`, `artifactType` | `1`, `"wraith-firmware-backup-manifest"` |
| `context` | The supplied acquisition metadata |
| `sizeBytes`, `sha256` | Total length and SHA-256 of the complete supplied image |
| `regions` | `{name,startAddress,length,fileOffset,sha256}` for each region |
| `stockStatus`, `recoveryStatus` | Both `"unverified"` |
| `ecuChecksumStatus`, `restoreSupported` | `"not-checked"`, `false` |
| `contentWarnings` | `[]`, `["all-00"]` or `["all-ff"]` for a uniformly filled whole image |

Verification checks the manifest's structure, supported schema and fixed status values before comparing the bytes. Unsupported claims such as `restoreSupported:true` are rejected. Hash strings must contain 64 hexadecimal characters; comparison accepts either case.

The verification report contains `schemaVersion`, `matches`, `expectedSizeBytes`, `actualSizeBytes`, `sizeMatches`, `expectedSha256`, `actualSha256`, `sha256Matches`, `mismatchedRegions` (region names), and recomputed `contentWarnings`. It also always returns `identityVerified:false`, `stockStatus:"unverified"`, `recoveryStatus:"unverified"`, `ecuChecksumStatus:"not-checked"`, and `restoreSupported:false`.

`matches` requires matching size, whole-image hash and every region hash. Empty, truncated, extended or changed input produces `matches:false`; input larger than 4 MiB or a malformed manifest produces an API error. An extended image can have no mismatched regions while still failing the size and whole-image checks. A uniform-fill warning is a reason to inspect the source data, not proof that it is invalid.

For `backup.verify`, inspect all three signals:

| Outcome | Envelope | Process exit code |
|---|---|---|
| Bytes match | `ok:true`, `result.matches:true` | 0 |
| Valid comparison, bytes differ | `ok:true`, `result.matches:false` | 1 |
| Invalid input or manifest | `ok:false`, `error:{code,message}` | 1 |

## Synthetic three-byte example

This fixture is the ASCII text `abc`, **not a Riviera image or memory range**. Address 4096 is arbitrary test metadata. Send this complete request to `wraith request`:

```json
{
  "protocolVersion": 1,
  "id": "fixture-manifest",
  "command": "backup.manifest",
  "args": {
    "context": {
      "vehicleLabel": "Synthetic fixture",
      "controllerLabel": "No controller",
      "adapterLabel": "No adapter",
      "acquisitionTool": "Documentation fixture",
      "capturedAtUnixMs": 0,
      "source": "scripted-fixture"
    },
    "regions": [{"name":"fixture","startAddress":4096,"length":3}],
    "bytes": [97,98,99]
  }
}
```

The successful envelope's `result` is:

```json
{
  "schemaVersion": 1,
  "artifactType": "wraith-firmware-backup-manifest",
  "context": {
    "vehicleLabel": "Synthetic fixture",
    "controllerLabel": "No controller",
    "adapterLabel": "No adapter",
    "acquisitionTool": "Documentation fixture",
    "capturedAtUnixMs": 0,
    "source": "scripted-fixture"
  },
  "sizeBytes": 3,
  "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  "regions": [{
    "name": "fixture",
    "startAddress": 4096,
    "length": 3,
    "fileOffset": 0,
    "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  }],
  "stockStatus": "unverified",
  "recoveryStatus": "unverified",
  "ecuChecksumStatus": "not-checked",
  "restoreSupported": false,
  "contentWarnings": []
}
```

## PowerShell workflow

These examples require PowerShell 7+ and a CLI built with `cargo build -p wraith-cli`. They keep results in memory and never save or overwrite a file. The helper captures the process status before parsing the reply; it preserves mismatch reports for inspection.

```powershell
$cliPath = (Resolve-Path -LiteralPath '.\target\debug\wraith.exe').Path
function Invoke-WraithRequest {
    param([string]$Command, [hashtable]$Arguments)
    # A mismatch exits 1 intentionally; inspect the JSON before deciding what to do.
    $PSNativeCommandUseErrorActionPreference = $false
    $requestText = @{
        protocolVersion = 1
        command = $Command
        args = $Arguments
    } | ConvertTo-Json -Depth 32 -Compress
    $rawReply = $requestText | & $cliPath request
    $processCode = $LASTEXITCODE
    if (-not $rawReply) { throw 'WRAITH returned no JSON response' }
    $reply = ($rawReply -join "`n") | ConvertFrom-Json -ErrorAction Stop
    [pscustomobject]@{ ExitCode = $processCode; Reply = $reply }
}

$fixtureContext = @{
    vehicleLabel = 'Synthetic fixture'
    controllerLabel = 'No controller'
    adapterLabel = 'No adapter'
    acquisitionTool = 'Documentation fixture'
    capturedAtUnixMs = 0
    source = 'scripted-fixture'
}
$fixtureRegions = @(@{ name = 'fixture'; startAddress = 4096; length = 3 })
$fixtureBytes = @(97, 98, 99)
$created = Invoke-WraithRequest 'backup.manifest' @{
    context = $fixtureContext; regions = $fixtureRegions; bytes = $fixtureBytes
}
if ($created.ExitCode -ne 0 -or -not $created.Reply.ok) {
    throw ($created.Reply | ConvertTo-Json -Depth 32 -Compress)
}
$manifest = $created.Reply.result
$verified = Invoke-WraithRequest 'backup.verify' @{
    manifest = $manifest; bytes = $fixtureBytes
}
if ($verified.ExitCode -ne 0 -or -not $verified.Reply.ok -or
    $verified.Reply.result.matches -ne $true) {
    throw ($verified.Reply | ConvertTo-Json -Depth 32 -Compress)
}
$verified.Reply.result
```

Replacing the verification bytes with `@(97,98,100)` yields `ok:true`, `matches:false`, `mismatchedRegions:["fixture"]`, and exit code 1. To exercise assembly, use the same fixture context and regions with `blockSize=16` and `chunks=@(@{address=4096;bytes=$fixtureBytes})`; the final short chunk is exactly three bytes.

For an existing image, prepare a context JSON object with the fields above and a region JSON array **from its acquisition documentation**. Use `source:"imported-file"`; record the actual known acquisition information without treating file modification time as capture time. Unknown identity details may be labeled as unknown, but do not invent an address map. WRAITH currently supplies no verified Riviera map. The following paths are placeholders for caller-owned files, not bundled examples:

```powershell
$imagePath = 'C:\Captures\capture.bin'
$contextPath = 'C:\Captures\capture-context.json'
$regionsPath = 'C:\Captures\capture-regions.json'
$imageFile = Get-Item -LiteralPath $imagePath -ErrorAction Stop
if ($imageFile.PSIsContainer -or $imageFile.Length -lt 1 -or
    $imageFile.Length -gt 4194304) {
    throw 'Choose a nonempty image file no larger than 4 MiB'
}
# File access is explicit caller code, outside WRAITH's request handler.
$imageBytes = [System.IO.File]::ReadAllBytes($imageFile.FullName)
$captureContext = Get-Content -LiteralPath $contextPath -Raw -ErrorAction Stop |
    ConvertFrom-Json -ErrorAction Stop
$captureRegions = @(Get-Content -LiteralPath $regionsPath -Raw -ErrorAction Stop |
    ConvertFrom-Json -ErrorAction Stop)
$created = Invoke-WraithRequest 'backup.manifest' @{
    context = $captureContext; regions = $captureRegions; bytes = $imageBytes
}
if ($created.ExitCode -ne 0 -or -not $created.Reply.ok) {
    throw ($created.Reply | ConvertTo-Json -Depth 32 -Compress)
}
$verified = Invoke-WraithRequest 'backup.verify' @{
    manifest = $created.Reply.result; bytes = $imageBytes
}
if ($verified.ExitCode -ne 0 -or -not $verified.Reply.ok -or
    $verified.Reply.result.matches -ne $true) {
    throw ($verified.Reply | ConvertTo-Json -Depth 32 -Compress)
}
$created.Reply.result
```

This immediate round trip checks the supplied artifact against its newly created manifest. Later integrity checks must use the previously retained manifest; generating a new manifest for an altered file merely records its new hash. Preserve original acquisition artifacts and metadata separately before editing. This example intentionally leaves persistence to the caller.

## What a matching backup establishes

A manifest is untrusted, unsigned metadata. Anyone able to replace both it and the image can create a matching pair. Even changing a region's address can leave the hashes matching if the declaration remains structurally valid. Matching hashes do not prove factory-stock contents, the correct vehicle/controller, valid ECU checksums, actual address coverage, or complete recovery capability.

A future capture workflow should perform two independent reads from the same identified controller and unchanged configuration, retaining both acquisition records and comparing their bytes and coverage. Copying the first file or re-verifying it twice is not a second capture. Agreement is useful evidence against inconsistent transfers; it does not replace a validated memory layout, excluded-storage inventory, ECU checksum checks or demonstrated recovery procedure.

`firmware.read_plan` lists the missing identification, adapter, kernel, bench-test and recovery evidence for the stock supercharged Riviera research target. It contains no executable read sequence or invented PCM ranges. Full-image acquisition may require uploaded RAM code and transient controller/bus changes; ordinary OBD measurement support does not establish that capability. No upstream kernel, firmware binary or calibration map is copied or licensed through these APIs. See the [source and license audit](riviera-backup-research.md) before considering a live implementation.
