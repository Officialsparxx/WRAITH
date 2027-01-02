import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';

async function readRecord(path, limit) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > limit)
    throw new Error('Use a regular file of the expected size.');
  const handle = await open(path, 'r');
  try {
    const data = Buffer.alloc(stat.size + 1);
    let n = 0;
    while (n < data.length) {
      const { bytesRead } = await handle.read(data, n, data.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    const now = await handle.stat();
    if (
      n !== stat.size ||
      now.size !== stat.size ||
      now.mtimeMs !== stat.mtimeMs ||
      now.ino !== stat.ino
    )
      throw new Error(
        'The recording changed during review. Select it after the recorder has closed.',
      );
    const content = data.subarray(0, n);
    return {
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content),
      bytes: n,
      sha256: createHash('sha256').update(content).digest('hex'),
    };
  } finally {
    await handle.close();
  }
}

// Only read regular local files explicitly supplied by the operator.
export async function readRecordPair(args, identify) {
  if (args.length < 1 || args.length > 2)
    throw new Error('Choose one file or a single matching pair.');
  const records = args.map((arg) => {
    const path = resolve(arg),
      name = basename(path);
    const match = identify(name);
    if (
      !match ||
      /^[/\\]{2}/.test(path) ||
      path.replace(/^[A-Za-z]:/, '').includes(':') ||
      path.split(/[\\/]/).some((s) => /^(?:CON|NUL|AUX|PRN|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(s))
    )
      throw new Error('Choose original local record files with the expected names.');
    return { path, name, ...match };
  });
  if (
    records.length === 2 &&
    (records[0].kind === records[1].kind ||
      records[0].key !== records[1].key ||
      dirname(records[0].path) !== dirname(records[1].path))
  )
    throw new Error('Choose two different parts of the same recording in one folder.');
  const inputs = {},
    files = {};
  for (const { path, kind, limit } of records) {
    const { text, ...info } = await readRecord(path, limit);
    inputs[kind] = text;
    files[kind] = info;
  }
  return { inputs, files, first: records[0].name };
}
