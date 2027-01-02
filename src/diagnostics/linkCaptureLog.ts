// Rev C writes two tab-delimited files per session. Review evidence only.
// Neither the USB bridge nor the listener has an OBD plug-presence sensor.
export const MAX_LINK_BYTES = 8 * 1024 * 1024;
export interface LinkFrame {
  ms: number;
  hex: string;
  result: 'good' | 'crc' | 'long' | 'broken';
}
// Match the image digest recorded by the Rev C 0.1.2 loader. The log
// format alone cannot establish what firmware was selected.
const PASSIVE_LISTENER = 'd3724b7aecb99e5c82b4df19abf2649bbc66820d2411aaf99c0c6d5a71f7cfec';

export interface LinkCaptureSummary {
  startedAt: string;
  status: 'unconfirmed' | 'interrupted' | 'stopped';
  restMv: number;
  ticks: number;
  lastTick: number | null;
  edges: number;
  highMs: number;
  drops: number;
  missingTicks: number;
  invalidSerial: number | null;
  frames: number;
  good: number;
  warnings: string[];
}

export function pairLinkFiles(names: string[]) {
  const health = names.find((n) => /^listen-\d{8}-\d{6}-\d{6}\.health\.tsv$/.test(n));
  const frames = health?.replace(/\.health\.tsv$/, '.txt');
  if (names.length !== 2 || !health || !frames || !names.includes(frames)) {
    throw new Error('Choose the .health.tsv and .txt files with the same listen- timestamp.');
  }
  return { health, frames };
}

function lines(text: string) {
  if (text.length > MAX_LINK_BYTES || /[^\x09\x0a\x0d\x20-\x7e]/.test(text)) {
    throw new Error('Expected a Rev C text log of at most 8 MiB.');
  }
  // Bound allocation even for a file composed entirely of empty rows.
  const rows = text.split(/\r?\n/, 300002);
  if (rows.length === 300002)
    throw new Error('Over 300,000 log lines. Split the recording before review.');
  if (rows.at(-1) === '') rows.pop();
  return rows;
}

function counter(value: string) {
  if (!/^\d{1,10}$/.test(value) || Number(value) > 0xffffffff) {
    throw new Error('Invalid counter in the WRAITH-Link logs.');
  }
  return Number(value);
}

// Raw bytes go only to a caller that explicitly requests them. Keep the
// existing watch command and shareable summary free of private frame data.
export function parseLinkCapture(
  health: string,
  frames: string,
  onFrame?: (frame: LinkFrame) => void,
): LinkCaptureSummary {
  const rows = lines(health);
  const data = lines(frames);
  const header = /^# rev-c\t(\S{1,40})\t([0-9a-f]{64})\trest_mV=(\d{1,4})$/.exec(rows[0]);
  if (
    !header ||
    !Number.isFinite(Date.parse(header[1])) ||
    rows[1] !== 'esp_seconds\tedges\thigh_ms\tdropped_total' ||
    data[0] !== 'milliseconds\tbytes\tresult'
  ) {
    throw new Error('Expected a Rev C listener health log and frame log.');
  }
  const result: LinkCaptureSummary = {
    startedAt: header[1],
    status: 'unconfirmed',
    restMv: Number(header[3]),
    ticks: 0,
    lastTick: null,
    edges: 0,
    highMs: 0,
    drops: 0,
    missingTicks: 0,
    invalidSerial: null,
    frames: data.length - 1,
    good: 0,
    warnings: [],
  };
  for (let i = 1; i < data.length; i++) {
    const fields = data[i].split('\t');
    if (
      fields.length !== 3 ||
      !/^(?:[0-9a-f]{2} ){0,31}[0-9a-f]{2}$/i.test(fields[1]) ||
      !['good', 'crc', 'long', 'broken'].includes(fields[2])
    ) {
      throw new Error('Malformed Rev C frame record.');
    }
    const ms = counter(fields[0]);
    onFrame?.({ ms, hex: fields[1].toUpperCase(), result: fields[2] as LinkFrame['result'] });
    if (fields[2] === 'good') result.good++;
  }

  const footer =
    /^# (stopped|interrupted)\tframes=(\d+)\tinvalid_serial=(\d+)\tmissing_ticks=(\d+)$/.exec(
      rows.at(-1) ?? '',
    );
  if (footer) {
    rows.pop();
    result.status = footer[1] === 'stopped' ? 'stopped' : 'interrupted';
    result.invalidSerial = counter(footer[3]);
  }
  for (let i = 2; i < rows.length; i++) {
    const values = rows[i].split('\t').map(counter);
    const [second, edges, high, drops] = values;
    if (
      values.length !== 4 ||
      second <= (result.lastTick ?? 0) ||
      high > 1000 ||
      drops < result.drops
    ) {
      throw new Error('Invalid heartbeat or counters moved backwards.');
    }
    // The ESP clock starts before the host asks the user to begin recording.
    if (result.lastTick !== null) result.missingTicks += second - result.lastTick - 1;
    result.lastTick = second;
    result.ticks++;
    result.edges += edges;
    result.highMs += high;
    result.drops = drops;
  }
  if (
    footer &&
    (counter(footer[2]) !== result.frames || counter(footer[4]) !== result.missingTicks)
  ) {
    throw new Error('The recorded totals disagree. Check the pair and retry after recording ends.');
  }
  const warnings = result.warnings;
  if (!footer) warnings.push('No closing record. This may be a running or incomplete capture.');
  if (result.status === 'interrupted') warnings.push('The listener stopped unexpectedly.');
  if (result.restMv > 150)
    warnings.push('Startup GPIO10 exceeded the Rev C 0.1.2 limit of 150 mV.');
  if (result.missingTicks || result.invalidSerial || result.drops) {
    warnings.push('Missing heartbeats, serial errors or dropped records may affect the capture.');
  }
  if (result.ticks < 3) warnings.push('Fewer than three heartbeats were recorded.');
  if (header[2] === PASSIVE_LISTENER) {
    warnings.push('Rev C 0.1.2 listens only. This firmware sends no diagnostic requests.');
  }
  if (!result.frames) {
    warnings.push(
      result.edges || result.highMs
        ? 'Input activity was recorded without any decoded frames.'
        : result.ticks
          ? 'No GPIO10 transitions recorded. A quiet input cannot confirm whether the plug was connected or the vehicle transmitted.'
          : 'No heartbeats recorded. Input activity is unknown.',
    );
  } else if (!result.good) {
    warnings.push('The listener marked no frames as good.');
  }
  return result;
}
