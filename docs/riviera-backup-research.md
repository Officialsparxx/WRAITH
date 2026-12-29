# 1997 Riviera backup research

Initial research **2026-11-09**, evidence update **2026-12-25**. No hardware was connected, no ECU commands were sent, and no upstream code or binaries were incorporated into WRAITH. This is a design and evidence record, not a procedure for flashing a vehicle.

## Target and identity

The research target is a **1997 Buick Riviera** reported to be stock and supercharged. GM's original owner's manual identifies the supercharged engine as **L67**, distinguishes the naturally aspirated L36 on printed page 6-10, and identifies engine code 1 as L67 on page 6-70. The inspected copy is a mirror of the GM-authored document because the historical Buick-hosted URL was unavailable. [1997 Riviera owner's manual, PDF pages 247 and 307](https://dezosmanuals.com/wp-content/uploads/2021/07/1997-Buick-Riviera.pdf)

That establishes the expected engine variant, not the installed PCM service number, hardware revision, operating-system ID, flash chip, or firmware originality. A mechanically stock car can have replacement hardware or a dealer-updated calibration. Until measured, call any future capture an **as-read image**, not a proven factory image.

GM's often-cited 2003 response identifies 1996–1997 **32U** hardware and 1998–2003 **P04** hardware, but its subject population is explicitly **L36**. It must not be used to identify this L67 car. Community terminology `P04_Early` is broader than that GM document's P04 designation. [GM response to NHTSA, pages 1–2](https://static.nhtsa.gov/odi/inv/2002/INRL-EA02030-15755P.pdf)

No GM-primary source inspected here establishes this specific L67 car's PCM service number or OSID. Exact labels and measured identifiers remain required. HP Tuners lists 1997–1999 Riviera 3.8 support; that is evidence of its own product coverage, not WRAITH support or proof that a generic adapter can produce a complete backup. [HP Tuners GM coverage](https://www.hptuners.com/vehicles/gm-tuning/)

## Evidence to collect before attempting acquisition

A [Go-Parts application listing](https://www.go-parts.com/hl-product.php?make=Buick&model=Riviera&sku=590-04482-3800122) suggests service number **16227797** for the supercharged application. A [GMPartsGiant listing](https://www.gmpartsgiant.com/parts/gm-module-19109047.html) references replacement number **19109047**. These are secondary fitment leads. A service number, a replacement part number, a software ID and a flash part number have different meanings. Neither page establishes what is installed. Do not select a memory map from these leads.

[First session](first-session.md) covers the CmeRto USB adapter and the expected GM Class 2 transport. The desktop and CLI can save adapter identity, protocol, source addresses, PID support, separate emissions evidence, optional Mode 09 calibration identifiers and a short baseline log. A CALID describes software as reported by the selected ECU. It may be unsupported or late. It does not automatically identify a GM OSID or the physical controller. The actual installed label and corroborating service information remain necessary.

The offline [manifest and comparison](backup.md) tools are available now. A [read-only definition](table-definitions.md) must point to an exact supplied image. No Riviera offset has been guessed. A real acquisition still needs the hardware and operational evidence below.

## Pinned upstream evidence

PCM Hammer is useful implementation evidence, with separately licensed host and PCM-executed components:

- Published release inspected: **2.0.0**, released 2026-06-13, commit [`34d3984b9b0ad3790616f995552ba47229ae1558`](https://github.com/PcmHammer/PcmHammer/commit/34d3984b9b0ad3790616f995552ba47229ae1558). [Release notes](https://github.com/PcmHammer/PcmHammer/releases/tag/2.0.0)
- Development snapshot inspected: [`ac45d15958cfd8591bf0c47ceae9040394e25e2b`](https://github.com/PcmHammer/PcmHammer/commit/ac45d15958cfd8591bf0c47ceae9040394e25e2b), committed 2026-10-17. Development behavior below must not be assumed identical to the published release.

The current README advertises P04-family read, clone write, loader use, and boot-sector support, while segment/recovery write are marked N/A. These are distinct capability labels; they do not establish recovery after every interruption. [Pinned support matrix](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/ReadMe.md)

The OSID database supplies these profiles:

| Profile | Declared flash size | Evidence and limitation |
| --- | --- | --- |
| `P04_Early` default | 256 KiB | Described as 1996/1997 V6; not a safe year-only sizing rule |
| `P04_Early` OSID overrides | 512 KiB | Groups mention service numbers 16207326, 16217058, and 16227797; some service-number assignments are explicitly ambiguous |
| Later `P04` | 512 KiB | Described as 1998+ V6; different profile from early hardware |

Both the [release database](https://github.com/PcmHammer/PcmHammer/blob/34d3984b9b0ad3790616f995552ba47229ae1558/Apps/PcmLibrary/Misc/PcmInfo.cs) and [development database](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/Misc/PcmInfo.cs#L505-L550) contain early 256/512 KiB distinctions. The latter's [512 KiB overrides](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/Misc/PcmInfo.cs#L1776-L1781) are candidate identifiers to compare with observed evidence, not a declaration that this Riviera has one of those units. Do not hardcode 256 KiB from the year or select an early profile merely to bypass failed identification.

A tester reports a full read of a 1997 early 512 KiB controller with CarDAQ Plus3 and OBDLink SX, but failures with AllPro. The report does not establish a match to the target Riviera. This is firsthand, device-specific test evidence, not universal compatibility. Later discussion also identifies incomplete distributed images as a source of failure. [PCM Hammer P04 testing discussion](https://pcmhacking.net/forums/viewtopic.php?start=300&t=8008)

## What a full read actually does

The development VPW implementation uploads a loader when required, uploads a PCM-specific RAM kernel, identifies the flash chip, reads blocks, and compares flash-range CRCs. It can switch VPW speed; it is a different operation from requesting ordinary Mode 01 sensor values. Its maximum read block is the smaller of the adapter receive allowance minus protocol overhead and the kernel limit. [VPW session implementation](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/VpwKernelSession.cs#L45-L199)

The reader uses the detected flash capacity when it differs from the profile, with family-specific exceptions. It attempts the entire configured flash span and invokes cleanup on exit. A general-purpose implementation can also represent unreadable regions with fill bytes for other PCM families, so file size alone is never proof that every byte was acquired. [Full-image reader](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/KernelReader.cs)

Two concrete audit cautions at this development snapshot:

1. The VPW verifier's mismatch/default branch logs a warning but returns `ResponseStatus.Success`; its timeout branch returns `Unverified`. Consequently, an upstream success status alone is insufficient evidence of integrity. [Verification branch](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/VpwKernelSession.cs#L183-L197) The save path marks unverified reads with `_badread`. [Read manager](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/ReadManager.cs#L63-L83)
2. Cleanup returns to normal mode **and clears DTCs**. Reusing that workflow would exceed WRAITH's current diagnostic contract, which excludes intentional ECU state-changing commands. [Cleanup implementation](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/Vehicle.Kernel.cs#L247-L261), [interface dispatch](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/Vehicle.Commands.cs#L58-L67)

The file validator also treats early and later parameter layouts differently. A later-P04 parameter-block rule is not a complete validator for an early image. [Parameter validation](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/Misc/FileValidator.cs#L1136-L1172)

## Adapter requirements

USB is only the host connection. Backup transport needs validated long-message transmit/receive behavior, bounded timing, and a matching physical VPW interface. A genuine ELM327's `ATAL` permits only **eight outgoing data bytes**; it does not create the extended upload capability of enhanced interfaces. [Elm manufacturer datasheet, page 12](https://www.elmelectronics.com/wp-content/uploads/2020/05/ELM327DSL.pdf)

These are **upstream implementation limits**, not WRAITH-tested specifications:

| Interface path | VPW behavior relevant to investigation |
| --- | --- |
| Unidentified ordinary ELM | PCM Hammer's ELM path recognizes AllPro or ScanTool extensions and rejects an unrecognized device. A generic cable is not established as usable for backup. |
| ScanTool/OBDLink | Initial payload allowances are 192 bytes transmit and 500 bytes receive; detected newer variants can use larger allowances. VPW 4x is disabled. |
| AllPro | Declares 1,024-byte payload allowances and 4x support; reported compatibility still varies by controller and operation. |
| OBDX Pro | Common path allows 4,096-byte payloads and 4x; VC is reduced to 2,048. A P04/P04_Early exception forces VT to 1x. |
| J2534 | Must qualify the exact device, driver, firmware, VPW mode, packet sizes, and timing. The API label alone is insufficient. |

Sources: [ELM recognition](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/Devices/ElmDevice.cs#L147-L195), [ScanTool limits](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/Devices/ScanToolDeviceImplementation.cs#L31-L47), [AllPro limits](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/Devices/AllProDeviceImplementation.cs#L30-L42), [OBDX limits](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/Devices/OBDXProDevice.cs#L137-L147), [VT exception](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Apps/PcmLibrary/Vehicle.Kernel.cs#L687-L717).

1x operation can be valid; 4x is a performance capability, not proof of correctness or a universal prerequisite. Neither mode makes a short-packet-only adapter suitable for kernel upload.

## Backup acceptance and recovery coverage

The following are WRAITH design requirements, not claims about completed implementation:

- **Calibration capture:** preserves explicitly identified calibration regions. It is not enough to recover missing OS/boot/security data.
- **Complete addressed flash capture:** every byte in a verified chip/address span was acquired, with a coverage manifest and no silently filled gaps. Preserve boot, OS, calibration, and relevant vehicle-specific regions without assuming later-family layouts.
- **Verified backup:** at least two independent reads agree; transfer integrity, region coverage, file checksum validation, and ECU-versus-file comparison each have separate recorded results. SHA-256 establishes artifact identity, not correctness of the read or engine calibration.
- **Demonstrated recovery:** a separate capability established on matched spare hardware with a working recovery path. Possessing a full image does not prove that a damaged bootloader can accept it, or that all persistent state outside that flash span was captured.

Keep unknown, failed, unverified, and incomplete states distinct. Retain original logs and never publish an image containing VIN/security material by default.

## Licensing boundary

The [repository LICENSE](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/LICENSE) excludes PCM-executed software from its open-source grant and limits redistribution to official releases. Inspected host files including `PcmInfo.cs`, `KernelReader.cs`, `VpwKernelSession.cs`, and adapter classes declare **GPL-3.0-only**. The inspected P04 [kernel](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Kernels/68k-VPW-Asm-P04/Kernel.S) and [loader](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/Kernels/68k-VPW-Asm-P04/Loader.S) do not provide a contrary open-source license in their headers. Publicly readable source is not permission to relicense or redistribute it.

WRAITH's original code remains GPL-3.0-or-later. Any future reuse requires a file-level license review and preservation of applicable terms; this research imports nothing. A fully open implementation needs an independently implemented, appropriately licensed loader/read kernel or an explicit compatible grant from its authors. Vendor drivers, firmware images, and calibration definitions require independent provenance review. [Upstream third-party notices](https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/THIRD-PARTY-NOTICES)

## Gates before live backup implementation

1. Record the installed service/hardware labels, engine code, observed protocol/source, OS/calibration identifiers where reliably available, and exact adapter identity/firmware. Do not infer them from a synthetic project, filename, or year.
2. Match those observations to a documented profile, including chip size and memory coverage. Ambiguous or unknown matches remain blocked for backup, while ordinary supported diagnostics remain separate.
3. Resolve the loader/kernel licensing path. Specify exactly which commands change execution state, what cleanup does, and how normal operation is restored without silently clearing DTCs.
4. Build a fixture-tested transport and read state machine covering malformed/duplicate/out-of-order blocks, bounded retries, cancellation, timeouts, truncated saves, independent verification failure, and restoration failure. Do not mark partial artifacts as successful backups.
5. Qualify on matched spare bench hardware with documented wiring and stable power; demonstrate repeatable full reads and normal-mode restoration. Preserve the exact software revision and adapter firmware in evidence.
6. Only then consider an explicitly scoped vehicle backup experiment. Flash editing, erase/write commands, interruption recovery, and tuning validation are later milestones with their own evidence.

No public source inspected proves compatibility with the target Riviera's installed PCM and cable. The evidence supports a practical investigation path, especially for the early P04 family, without promising a universal flash reader.
