import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { Script } from 'node:vm';

const root = new URL('../', import.meta.url);
const schemas = {};
for (const name of (await readdir(new URL('schemas/01/', root))).filter(name => name.endsWith('.json')).sort()) {
  const schema = JSON.parse(await readFile(new URL(`schemas/01/${name}`, root), 'utf8'));
  schemas[schema.$id] = schema;
}
const examples = {};
for (const name of ['01-minimal', '01']) {
  examples[name] = JSON.parse(await readFile(new URL(`examples/${name}.json`, root), 'utf8'));
}
// Escape HTML-sensitive characters so source payloads remain inert JSON in the page.
const data = JSON.stringify({ schemas, examples }).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026');
const template = await readFile(new URL('schema-explorer.html.in', import.meta.url), 'utf8');
const placeholder = '{"schemas":{},"examples":{}}';
if (template.split(placeholder).length !== 2) throw new Error('Missing or duplicate data placeholder');
const html = template.replace(placeholder, () => data);
const embedded = html.match(/<script id="schema-data" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
const parsed = JSON.parse(embedded);
if (Object.keys(parsed.schemas).length !== Object.keys(schemas).length || !parsed.examples['01-minimal'] || !parsed.examples['01']) {
  throw new Error('Generated HTML is missing schema modules or examples');
}
for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(script[1]);
await mkdir(new URL('dist/', root), { recursive: true });
await writeFile(new URL('dist/cultivatabase-v1-explorer.html', root), html);
await writeFile(new URL('cultivatabase-v1-explorer.html', root), html);
console.log(`Created cultivatabase-v1-explorer.html and dist/cultivatabase-v1-explorer.html (${Buffer.byteLength(html).toLocaleString()} bytes each); verified embedded schema data and JavaScript syntax.`);
