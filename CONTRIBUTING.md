# Contributing

WRAITH combines an offline calibration workspace with experimental read-only diagnostics. Physical compatibility is unverified. Start with the [architecture](docs/architecture.md) and [compatibility record](docs/compatibility.md).

## Scope and evidence

Keep changes focused and explain the behavior they enable, the evidence behind it, and how they were checked. Preserve explicit demo labeling. Do not describe synthetic maps as stock calibrations, a detected serial port as a connected ECU, or upstream support as WRAITH support.

Protocol and definition contributions need a primary reference or reproducible observation. State the exact ECU hardware/firmware, adapter model/firmware, operation, and test environment. Redact VINs, serial numbers, and personal paths from public logs. Distinguish simulator tests from bench tests and vehicle tests.

New programming operations require a reviewed design and bench evidence for identity checks, image validation, interruption handling, read-back verification, and recovery. Do not enable writes by removing a disabled button or capability guard.

## Source and data licensing

Original contributions use GPL-3.0-or-later. Submit only material you have authority to contribute. For reused material, include its origin, exact revision, license, required notices, and changes. See [references](docs/references.md).

Do not submit OEM firmware dumps, proprietary definition packs, or copied PCM Hammer kernels. PCM Hammer's PCM-executed code has separate restrictions despite the application's GPL license. Use synthetic fixtures for parser/editor tests unless a real fixture has documented redistribution permission.

## Local checks

Follow the [setup instructions](README.md) and [software verification matrix](docs/validation.md). Add regression coverage alongside the change. Run the Windows desktop check for native integration work. Never point an automated test at a real serial device. Keep replay and browser previews explicitly labeled.

For validation or format changes, cover malformed/truncated data, size bounds, nonfinite values, matrix orientation, and Rust/TypeScript agreement where relevant. For interface changes, inspect both wide and narrow layouts and keyboard operation. Add tests for meaningful behavior and failure modes, not component implementation details.

Report which checks ran and any limitations. A successful build does not establish vehicle compatibility.
