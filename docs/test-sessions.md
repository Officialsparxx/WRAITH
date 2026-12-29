# Dyno and closed-course sessions

WRAITH supports **planning templates** for both environments. These templates do not control a dyno, record a vehicle, establish safe limits, or tune an engine. `session.plan` in the CLI and `get_session_plan` in the desktop app share the same Rust implementation. Browser preview uses generated copies checked against that implementation.

The useful distinction is equipment and evidence, rather than professional versus amateur.

| Environment | Evidence it can provide | Limits to record |
| --- | --- | --- |
| Load-bearing dyno, steady state | Repeatable observations at selected RPM/load operating points | Requires suitable absorber/load control, cooling, instrumentation, and an operator; selecting this mode in WRAITH provides none of those |
| Dyno acceleration sweep | Measured dyno power/torque and behavior during a defined ramp | A sweep is not complete steady-state map coverage; record ramp, gear, temperatures, corrections and test setup |
| Authorized closed course, pass or lap | Launches, shifts, transients, thermal behavior, elapsed time and speed | A pass samples a limited region of the map; traction, weather and setup affect comparisons; timing slips do not directly measure wheel power |

Mainline documents controlled RPM/speed sites and ramp tests in its [dyno guide, pages 8–10](https://www.mainlinedyno.com.au/images/downloads/Booklet.pdf). Dynojet explains [inertia measurement from drum acceleration](https://www.dynojet.com/amfile/file/download/file/144/category/177/). Holding a fixed operating point requires a way to absorb sustained engine power; inertia-only measurement does not provide that capability. This last distinction follows from the measurement principle.

Haltech's [Quick-Tune documentation](https://support.haltech.com/portal/en/kb/articles/quick-tune) uses measured versus target lambda and tracks visited RPM/load cells. It demonstrates why a log must expose its coverage: unvisited cells have no observed evidence. A visually smooth map is not evidence of a safe or complete tune.

## Evidence an AI assistant should track

Record the exact controller/calibration identity, adapter, sensor sources, units, validity, timestamps, sample rate, missing samples, operating conditions, and the unchanged baseline. Distinguish measured wideband lambda from commanded lambda, and distinguish dyno-measured power from ECU modelled torque or acceleration estimates.

Missing knock data means **unknown**, not zero knock. Knock interpretation depends on sensor installation and configuration, as described in [Haltech's knock-control guide](https://support.haltech.com/portal/en/kb/articles/knock-control-user-s-guide). Do not turn procedures requiring deliberate detonation into a novice wizard.

Operating limits and stop conditions are vehicle-specific. Fuel/oil pressure, mixture, and thermal measurements can matter; [Haltech's engine-protection overview](https://support.haltech.com/portal/en/kb/articles/don-t-blow-your-engine) illustrates that instrumentation and thresholds must match the application. This software supplies no guessed universal limits. A generic OBD adapter may not provide all relevant channels or suitable sampling rates.

The **Live data** review can show how often engine speed and manifold pressure were both reported during one polling cycle. These are sequential readings, potentially separated in time. A populated bin says only that the log covered that region. It does not establish steady state, load suitability, measured power, mixture quality or a safe map change.

The initial AI workflow is discovery → identify missing evidence → plan measurements → review results → propose an offline change → human review. A separate experimental [OBD logger](obd.md) now records generic diagnostic measurements through an explicitly selected adapter. It has no physical hardware validation, automatic run interpretation, dyno control, real calibration changes, or programming. The templates do not launch it. Preserve the difference between proposed, approved, applied, and verified; a model's confidence is not a measurement.

Sources checked 2026-11-09. No third-party calibration tables or test procedures were copied into the application.
