import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

export const fileCollections = ['records', 'entities', 'citations', 'assets'];

// The caller owns the staging directory and publishes it after validation.
export async function writeArchive(directory, { schema_version, datasets, extensions, ...collections }) {
  const files = {};
  for (const collection of fileCollections) {
    const items = collections[collection];
    if (items === undefined && collection !== 'records' && collection !== 'entities') continue;
    const path = `${collection}.jsonl`;
    const hash = createHash('sha256');
    let count = 0;
    async function* lines() {
      for await (const item of items ?? []) {
        const line = Buffer.from(`${JSON.stringify(item)}\n`);
        hash.update(line);
        count++;
        yield line;
      }
    }
    await pipeline(lines(), createWriteStream(join(directory, path), { flags: 'wx' }));
    files[collection] = [{ path, count, sha256: hash.digest('hex') }];
  }
  const manifest = { schema_version, datasets, files };
  if (extensions !== undefined) manifest.extensions = extensions;
  await writeFile(join(directory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  return manifest;
}

export async function fileSha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

// Hash the same bytes we parse. Decode incrementally so split UTF-8 characters
// survive chunk boundaries, and keep only the current chunk and unfinished line.
export async function readJsonLines(path, onLine) {
  const hash = createHash('sha256');
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let pending = [];
  let count = 0;

  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    const decoded = decoder.decode(chunk, { stream: true });
    const lines = decoded.split('\n');
    if (lines.length > 1) {
      pending.push(lines[0]);
      onLine(pending.join(''), ++count);
      for (let index = 1; index < lines.length - 1; index++) onLine(lines[index], ++count);
      pending = [];
    }
    pending.push(lines.at(-1));
  }
  pending.push(decoder.decode());
  const last = pending.join('');
  if (last.length) onLine(last, ++count);
  return { count, sha256: hash.digest('hex') };
}
