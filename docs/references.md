# Research references

Initial research from 2026-11-09 and follow-up from 2026-12-25. These sources informed feasibility and architecture. Listing a project does not imply that WRAITH includes its code, firmware or definitions.

Detailed follow-up audits: [L67 Riviera stock-image acquisition](riviera-backup-research.md), including pinned PCM Hammer release/development commits and kernel licensing; [ESP32 adapter options](esp32-adapter-research.md), including OpenDIAG hardware/firmware license and transfer limits. No upstream implementation was copied into the backup layer.

| Source | Why it matters | Reuse boundary |
| --- | --- | --- |
| [SAE J2534-1 scope](https://saemobilus.sae.org/standards/j2534-1_5_00-recommended-practice-pass-thru-vehicle-programming) | Separates the standardized interface from vehicle-specific programming software | Public scope is a reference; do not redistribute the paid standard |
| [ELM327 manufacturer datasheet](https://www.elmelectronics.com/wp-content/uploads/2016/07/ELM327DS.pdf) | Documents adapter commands and electrical/protocol support | Reference documentation; not proof that a generic clone implements it correctly |
| [PCM Hammer repository](https://github.com/PcmHammer/PcmHammer/) | Current family/operation matrix and adapter guidance | Check current README; older website descriptions are narrower |
| [PCM Hammer license](https://raw.githubusercontent.com/PcmHammer/PcmHammer/develop/LICENSE) | GPLv3 application with an explicit exception for PCM-executed code | PCM-executed code is not open source and has redistribution restrictions; no kernels copied or bundled |
| [PCM Hammer developer testing](https://pcmhacking.net/forums/viewtopic.php?start=300&t=8008) | Firsthand 1997 controller testing and image-validation findings | Applies to the tested controller only. No attached binaries used. |
| [Universal Patcher](https://github.com/joukoy/UniversalPatcher/) and [license](https://raw.githubusercontent.com/joukoy/UniversalPatcher/master/LICENSE) | Calibration tooling and definition-format research | GPLv3; individual bundled artifacts require provenance review before reuse |
| [OBDX Pro manufacturer](https://obdxpro.com/) and [downloads](https://obdxpro.com/downloads/) | Published protocol support and developer-resource entry point | Device/driver licensing is separate; developer downloads currently require an account |
| [Tactrix Openport 2.0 pinout](https://www.tactrix.com/index.php?FontSize=font-large&Itemid=53&id=76%3Awhat-are-pinout-and-pin-functions-of-the-openport-20&option=com_content&view=article) | J1850 is marked support pending despite J2534 branding | Documentation reference; not a VPW adapter recommendation |
| [EcuFlash distribution terms](https://www.tactrix.com/index.php?FontSize=font-large&Itemid=58&id=36&layout=blog&option=com_content&view=cATegory) | Demonstrates definition-driven editing and hardware-specific licensing | Do not assume free download means unrestricted reuse |
| [GM response to NHTSA, pp. 1–2](https://static.nhtsa.gov/odi/inv/2002/INRL-EA02030-15755P.pdf) | Distinguishes 32U and P04 hardware for the covered L36 vehicles | Scope does not identify an unknown engine or replacement PCM |
| [GM TechLink, April 2003](https://www.centerlearning.com/tmswebtree/techlink/images/issues/apr03/TLApr03e.html) | Manufacturer's P04 application table includes 1998–1999 Riviera | Historical reference, not proof of installed hardware |

## December integration and verification

- The [1997 Riviera DLC diagnosis](https://charm.li/Buick/1997/Riviera%20V6-3.8L%20SC%20VIN%201/Repair%20and%20Diagnosis/Powertrain%20Management/Computers%20and%20Control%20Systems/Testing%20and%20Inspection/Component%20Tests%20and%20General%20Diagnostics/Data%20Link%20Connector%20Diagnosis/) and [Class 2 bus overview](https://www.public.asu.edu/~pheanis/documents/VBI_CLASS2.pdf) support trying J1850 VPW first. [HP Tuners’ vehicle list](https://www.hptuners.com/vehicles/gm-tuning/) and [interface setup](https://docs.hptuners.com/VCM_Editor/Introduction/Getting_Started/) describe a commercial route through the connector. Verify the installed controller, software and adapter separately. See the [protocol notes](obd-references.md) for ELM commands, J1979 evidence and frame validation.
- Native integration follows [Tauri command invocation](https://v2.tauri.app/develop/calling-rust/) and [window close events](https://v2.tauri.app/reference/javascript/api/namespacewindow/#oncloserequested). The native check uses [Playwright for WebView2](https://playwright.dev/docs/webview2) with an isolated local profile. Windows requires a compatible [WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/).
- For local model clients see the [MCP Rust SDK](https://github.com/modelcontextprotocol/rust-sdk) and [Codex configuration](https://developers.openai.com/codex/mcp/). WRAITH independently limits the tools and visible data as described in [assistant setup](assistant.md).

## Source and license boundaries

WRAITH's original source is GPL-3.0-or-later. Its demonstration maps are original synthetic data. No upstream ECU kernels, OEM binaries, proprietary tuning files, or third-party calibration definitions are included. Dependency licenses remain applicable.

Future third-party contributions must record the exact source/revision, author, license, attribution requirements, and modifications. A public download link, forum attachment, or source-visible repository is not by itself a redistribution grant. Keep factual protocol research distinct from copying an implementation.
