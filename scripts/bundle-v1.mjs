import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';

// Keep reusable definitions and cycles as local references, without fetching URLs.
const sourceDirectory = new URL('../schemas/01/', import.meta.url);
const filename = 'cultivatabase-v1.schema.json';
const outputDirectory = new URL('../dist/', import.meta.url);
const modules = new Map();

for (const name of (await readdir(sourceDirectory)).filter(name => name.endsWith('.json')).sort()) {
  const schema = JSON.parse(await readFile(new URL(name, sourceDirectory), 'utf8'));
  const key = name.slice(0, -5);
  modules.set(schema.$id, { key, schema, pointer: key === 'archive' ? '' : `/$defs/${key}` });
}

function relocate(value, sourceId) {
  if (Array.isArray(value)) return value.map(item => relocate(item, sourceId));
  if (value === null || typeof value !== 'object') return value;
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === '$id' || key === '$anchor' || key === '$dynamicRef' || key === '$dynamicAnchor') {
      throw new Error(`Unsupported nested identifier or dynamic reference in ${sourceId}`);
    }
    if (key !== '$ref') {
      result[key] = relocate(child, sourceId);
      continue;
    }
    const target = new URL(child, sourceId);
    const fragment = target.hash.slice(1);
    target.hash = '';
    const destination = modules.get(target.href);
    if (!destination || (fragment && !fragment.startsWith('/'))) {
      throw new Error(`Cannot resolve reference ${child} in ${sourceId}`);
    }
    result.$ref = `#${destination.pointer}${fragment}`;
  }
  return result;
}

function convert({ schema }) {
  const { $id, $schema, ...body } = schema;
  return relocate(body, $id);
}

const archive = [...modules.values()].find(module => module.key === 'archive');
if (!archive || archive.schema.$defs) throw new Error('Expected archive entry point without $defs');
const bundle = {
  $schema: archive.schema.$schema,
  $id: new URL(filename, archive.schema.$id).href,
  ...convert(archive),
  $defs: Object.fromEntries([...modules.values()]
    .filter(module => module !== archive)
    .map(module => [module.key, convert(module)])),
};

// Check every rewritten reference against the generated document before writing.
let referenceCount = 0;
function checkReferences(value) {
  if (value === null || typeof value !== 'object') return;
  if (typeof value.$ref === 'string') {
    let target = bundle;
    const pointer = decodeURIComponent(value.$ref.slice(1));
    for (const segment of pointer ? pointer.slice(1).split('/') : []) {
      const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
      if (target === null || typeof target !== 'object' || !Object.hasOwn(target, key)) {
        throw new Error(`Unresolved bundled reference ${value.$ref}`);
      }
      target = target[key];
    }
    referenceCount++;
  }
  Object.values(value).forEach(checkReferences);
}
checkReferences(bundle);
await mkdir(outputDirectory, { recursive: true });
const serialized = `${JSON.stringify(bundle, null, 2)}\n`;
await writeFile(new URL(filename, outputDirectory), serialized);
await writeFile(new URL(`../${filename}`, import.meta.url), serialized);
console.log(`Bundled ${modules.size} modules with ${referenceCount} local references into ${filename} and dist/${filename}.`);
