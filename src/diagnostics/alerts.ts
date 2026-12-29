// Only known categories can enter shareable reports. Never parse the error
// message or include arbitrary adapter text. See the ELM327 v2.3 manual, pp. 91–93.
const advice = {
  unrecognized_command:
    'The adapter did not understand this command. Verify its ELM command set and serial settings. A rejected command cannot establish vehicle compatibility.',
  stopped:
    'The adapter reported an interrupted transaction. Check for another program using the interface and repeat the adapter check before discovery.',
  unable_to_connect:
    'No vehicle connection was established. Verify ignition state, protocol and the interface electronics before retrying.',
  bus_busy:
    'The adapter could not find an idle bus. Stop and check the interface and wiring. A continuously active input can look like heavy traffic.',
  bus_init_error:
    'Bus initialization failed. Confirm the protocol and vehicle-side interface before trying another session.',
  bus_error:
    'The adapter reported a bus error. Stop and verify the vehicle-side interface, wiring and protocol.',
  can_error:
    'CAN communication failed. Confirm the vehicle protocol and adapter wiring before continuing.',
  data_error:
    'The adapter flagged damaged data. The affected reply was discarded. Check the interface before continuing.',
  buffer_full:
    'The adapter ran out of buffer space. Some replies may have been lost. Check the documented serial rate and interface capacity before retesting.',
  low_voltage_reset:
    'The adapter reported a low-voltage reset. Stop and check its power and wiring. This is not a vehicle battery measurement. Repeat the adapter check and discovery after resolving the reset.',
  activity_alert:
    'The adapter reported inactivity. Check its standby settings and recheck the interface before discovery.',
  low_power_alert:
    'The adapter reported a pending switch to standby. Follow its documented wake procedure before checking it again.',
  receive_error:
    'The adapter flagged a receive error. The affected reply was discarded. Check the interface and wiring before continuing.',
  feedback_error:
    'The adapter could not confirm its own transmitted signal. Stop and check the vehicle-side electronics and wiring.',
  can_reset:
    'The adapter reported a CAN reset. Stop and check the interface and vehicle protocol. Earlier adapter settings may have been lost.',
  internal_error:
    'The adapter reported an internal error. Stop and check the adapter documentation before further queries.',
};

export type AdapterAlert = keyof typeof advice;

export function knownAlert(value?: string): AdapterAlert | undefined {
  return value && Object.hasOwn(advice, value) ? (value as AdapterAlert) : undefined;
}

export function alertAdvice(value?: string): string | undefined {
  const key = knownAlert(value);
  return key && advice[key];
}
