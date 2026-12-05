import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { fileCollections, readJsonLines } from './archive-files.mjs';
import { MemoryIndex, openSqliteIndex } from './archive-index.mjs';

const schemaDirectory = new URL('../schemas/01/', import.meta.url);
const schemaBase = 'https://cultivatabase.org/schema/01/';
const itemSchemas = {
  records: 'records.json#/$defs/record',
  entities: 'entity.json',
  citations: 'records.json#/$defs/citation',
  assets: 'records.json#/$defs/asset',
};

async function loadSchemas() {
  // Conditional required lists refer to properties declared by their parent schemas.
  const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
  addFormats(ajv);

  const names = (await readdir(schemaDirectory)).filter(name => name.endsWith('.json')).sort();
  const schemas = await Promise.all(names.map(async name =>
    JSON.parse(await readFile(new URL(name, schemaDirectory), 'utf8'))));
  for (const schema of schemas) ajv.addSchema(schema);

  // Compile every module, including definitions that the examples do not exercise.
  for (const schema of schemas) {
    ajv.getSchema(schema.$id);
    for (const definition of Object.keys(schema.$defs ?? {})) {
      ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
    }
  }
  return ajv;
}

function checkShape(validate, value, path, report) {
  if (validate(value)) return true;
  for (const error of validate.errors) {
    report(`${path}${error.instancePath}` || '/', `${error.message} ${JSON.stringify(error.params)}`);
  }
  return false;
}

function inlineValidator(ajv) {
  const validateStructure = ajv.getSchema(`${schemaBase}archive.json`);
  return bundle => {
    const errors = [];
    const report = (path, message) => errors.push({ path, message });
    if (!checkShape(validateStructure, bundle, '', report)) return errors;
    const index = new MemoryIndex();
    for (const collection of ['datasets', ...fileCollections]) {
      for (const [position, item] of (bundle[collection] ?? []).entries()) {
        registerEntry(index, collection, item, `/${collection}/${position}`, report);
      }
    }
    validateIntegrity(index, report);
    return errors;
  };
}

export async function createValidator() {
  return inlineValidator(await loadSchemas());
}

function manifestValidator(ajv) {
  const validateManifest = ajv.getSchema(`${schemaBase}manifest.json`);
  const validators = Object.fromEntries(Object.entries(itemSchemas).map(([collection, schema]) =>
    [collection, ajv.getSchema(`${schemaBase}${schema}`)]));

  return async (file, manifest) => {
    const errors = [];
    let omitted = 0;
    const report = (path, message) => {
      if (errors.length < 100) errors.push({ path, message });
      else omitted++;
    };
    const counts = { records: 0, entities: 0 };
    if (!checkShape(validateManifest, manifest, '#', report)) return { errors, counts };
    const directory = await realpath(dirname(file));
    const temporary = await mkdtemp(join(tmpdir(), 'cultivatabase-validation-'));
    try {
      const index = await openSqliteIndex(join(temporary, 'archive.sqlite'));
      try {
        for (const [position, dataset] of manifest.datasets.entries()) {
          registerEntry(index, 'datasets', dataset, `#/datasets/${position}`, report);
        }
        const paths = new Set();
        for (const [collection, parts] of Object.entries(manifest.files)) {
          counts[collection] = 0;
          for (const part of parts) {
            if (paths.has(part.path)) {
              report('#/files', `File listed more than once: ${part.path}`);
              continue;
            }
            paths.add(part.path);
            try {
              const target = await realpath(join(directory, part.path));
              const local = relative(directory, target);
              if (!local || isAbsolute(local) || local === '..' || local.startsWith(`..${sep}`)) {
                report(part.path, 'File must resolve inside the archive directory');
                continue;
              }
              const observed = await readJsonLines(target, (line, number) => {
                const path = `${part.path}:${number}`;
                let item;
                try {
                  item = JSON.parse(line);
                } catch (error) {
                  report(path, `Invalid JSONL entry: ${error.message}`);
                  return;
                }
                if (checkShape(validators[collection], item, path, report)) {
                  registerEntry(index, collection, item, path, report, line);
                }
              });
              counts[collection] += observed.count;
              if (observed.count !== part.count) {
                report(part.path, `Expected ${part.count} entries, found ${observed.count}`);
              }
              if (observed.sha256 !== part.sha256) report(part.path, 'SHA-256 checksum mismatch');
            } catch (error) {
              report(part.path, error.message);
            }
          }
        }
        if (!errors.length) validateIntegrity(index, report);
      } finally {
        index.close();
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
    if (omitted) errors.push({ path: '#', message: `${omitted} additional errors omitted` });
    return { errors, counts };
  };
}

export async function createArchiveValidator() {
  const validate = manifestValidator(await loadSchemas());
  return async file => validate(file, JSON.parse(await readFile(file, 'utf8')));
}

export function readPointer(value, pointer) {
  let current = value;
  if (pointer === '') return { found: true, value: current };

  for (const encoded of pointer.slice(1).split('/')) {
    const key = encoded.replaceAll('~1', '/').replaceAll('~0', '~');
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) {
      return { found: false };
    }
    if (Array.isArray(current) && !/^(0|[1-9][0-9]*)$/.test(key)) {
      return { found: false };
    }
    current = current[key];
  }
  return { found: true, value: current };
}

function escapePointer(key) {
  return String(key).replaceAll('~', '~0').replaceAll('/', '~1');
}

function walk(value, path, visit) {
  if (value === null || typeof value !== 'object') return;
  visit(value, path);
  for (const [key, child] of Object.entries(value)) {
    // These fields intentionally preserve arbitrary source or application data.
    if (['data', 'original', 'extensions'].includes(key)) continue;
    walk(child, `${path}/${escapePointer(key)}`, visit);
  }
}

function registerEntry(index, collection, item, path, report, line) {
  function add(entry) {
    const previous = index.add(entry);
    if (previous !== undefined) {
      report(`${entry.path}/id`, `Duplicate ID ${entry.id}, first declared at ${previous}/id`);
    }
  }
  add({ collection, id: item.id, path, item, line });
  if (collection === 'entities') {
    walk(item, path, (value, statementPath) => {
      if (!Object.hasOwn(value, 'provenance') || !Object.hasOwn(value, 'value')) return;
      add({
        collection: 'statements', id: value.id, path: statementPath, owner: item.id,
        item: { derivation: value.derivation },
      });
    });
  }
}

const referenceCollections = new Map(Object.entries({
  dataset_id: 'datasets', record_id: 'records', entity_id: 'entities', asset_id: 'assets',
  citation_ids: 'citations', input_statement_ids: 'statements',
  derived_from_record_ids: 'records', derived_from_asset_ids: 'assets',
  derived_from_citation_ids: 'citations',
}));

function validateValues(item, rootPath, index, report) {
  walk(item, rootPath, (value, path) => {
    for (const [key, child] of Object.entries(value)) {
      const collection = referenceCollections.get(key);
      if (!collection) continue;
      const references = Array.isArray(child) ? child : [child];
      for (const id of references) {
        if (!index.has(collection, id)) {
          report(`${path}/${key}`, `Unknown ${collection} reference ${id}`);
        }
      }
    }

    if (Object.hasOwn(value, 'record_id') && Object.hasOwn(value, 'path')) {
      const record = index.get('records', value.record_id)?.item;
      if (record && Object.hasOwn(record.payload, 'data')) {
        const result = readPointer(record.payload.data, value.path);
        if (!result.found) report(path, `Source pointer ${value.path} does not exist in ${value.record_id}`);
        else if (Object.hasOwn(value, 'original') && !isDeepStrictEqual(value.original, result.value)) {
          report(`${path}/original`, `Original value differs from ${value.record_id}${value.path}`);
        }
        if (result.found && value.locator?.type === 'text_quote' &&
            (typeof result.value !== 'string' || !result.value.includes(value.locator.value))) {
          report(`${path}/locator`, 'Quoted passage does not occur at the source pointer');
        }
      }
    }

    if (typeof value.min === 'number' && typeof value.max === 'number' && value.min > value.max) {
      report(path, 'Minimum exceeds maximum');
    }
    if (typeof value.mean === 'number' &&
        (value.mean < value.min || value.mean > value.max)) {
      report(`${path}/mean`, 'Mean falls outside the reported bounds');
    }
    if (typeof value.count === 'number' && typeof value.sample_size === 'number' &&
        value.count > value.sample_size) {
      report(`${path}/count`, 'Count exceeds the declared sample size');
    }
    if (typeof value.rating === 'number' && typeof value.scale === 'object' && value.scale !== null) {
      if (value.rating < value.scale.min || value.rating > value.scale.max) {
        report(path, 'Rating falls outside its declared scale');
      }
    }
    if (value.kind === 'days_of_year' && value.wraps_year !== (value.start_day > value.end_day)) {
      report(path, 'wraps_year must agree with the order of start_day and end_day');
    }
  });
}

function validateIntegrity(index, report) {
  for (const collection of ['datasets', ...fileCollections]) {
    for (const { item, path } of index.entries(collection)) validateValues(item, path, index, report);
  }

  for (const { item: record, path } of index.entries('records')) {
    if (record.supersedes) {
      const previous = index.get('records', record.supersedes)?.item;
      if (!previous) report(`${path}/supersedes`, `Unknown record ${record.supersedes}`);
      else if (previous.dataset_id !== record.dataset_id || previous.original_id !== record.original_id) {
        report(`${path}/supersedes`, 'A revision must supersede the same original dataset record');
      }
    }
    for (const [fieldIndex, field] of (record.unmapped ?? []).entries()) {
      if (Object.hasOwn(record.payload, 'data') && !readPointer(record.payload.data, field.path).found) {
        report(`${path}/unmapped/${fieldIndex}`, `Unmapped source pointer ${field.path} does not exist`);
      }
    }
    for (const input of record.derivation?.input_pointers ?? []) {
      if (!record.derived_from_record_ids.includes(input.record_id)) {
        report(`${path}/derivation`, 'Input pointers must identify declared source records');
      }
    }
  }

  for (const { item: asset, path } of index.entries('assets')) {
    const record = index.get('records', asset.record_id)?.item;
    if (record && Object.hasOwn(record.payload, 'data') &&
        !readPointer(record.payload.data, asset.source_path).found) {
      report(`${path}/source_path`, `Source pointer ${asset.source_path} does not exist in ${asset.record_id}`);
    }
  }

  for (const { item: citation, path } of index.entries('citations')) {
    const record = index.get('records', citation.record_id)?.item;
    if (record && Object.hasOwn(record.payload, 'data') && citation.scope !== undefined &&
        !readPointer(record.payload.data, citation.scope).found) {
      report(`${path}/scope`, `Citation scope ${citation.scope} does not exist in ${citation.record_id}`);
    }
  }

  for (const { item: entity, path: entityPath } of index.entries('entities')) {
    for (const match of entity.source_matches) {
      if (match.status !== 'exact') continue;
      const identity = JSON.stringify([match.record_id, match.path]);
      const owner = index.claimSource(identity, entity.id);
      if (owner && owner !== entity.id) {
        report(`${entityPath}/source_matches`, `Exact source identity also belongs to ${owner}`);
      }
    }
    const selectedProperties = new Set();
    for (const [selectionIndex, selection] of (entity.selections ?? []).entries()) {
      const path = `${entityPath}/selections/${selectionIndex}`;
      if (selectedProperties.has(selection.property)) {
        report(path, `Duplicate selection for ${selection.property}`);
      }
      selectedProperties.add(selection.property);
      const result = readPointer(entity, selection.property);
      if (!result.found || !Array.isArray(result.value) ||
          !result.value.every(item => typeof item?.id === 'string' && index.has('statements', item.id))) {
        report(path, 'A selection property must point to an array of statements');
        continue;
      }
      const eligible = new Set(result.value.map(statement => statement.id));
      for (const id of selection.statement_ids) {
        if (!eligible.has(id) || index.get('statements', id)?.owner !== entity.id) {
          report(path, `Selected statement ${id} does not belong to ${selection.property} on this entity`);
        }
      }
    }
  }

  // Dependency cycles prevent a finite, reproducible evidence trail.
  checkCycles('statements', statement => statement.derivation?.input_statement_ids ?? [], 'statement derivation');
  checkCycles('records', record => [record.supersedes, ...(record.derived_from_record_ids ?? [])].filter(Boolean), 'record lineage');
  checkCycles('assets', asset => asset.derived_from_asset_ids ?? [], 'asset derivation');
  checkCycles('citations', citation => citation.derived_from_citation_ids ?? [], 'citation derivation');

  function checkCycles(collection, dependencies, label) {
    const active = 1;
    const complete = 2;
    const stack = [];

    function enter({ id, item }) {
      index.setVisit(id, active);
      stack.push({ id, children: dependencies(item).values() });
    }

    for (const entry of index.entries(collection)) {
      if (index.visit(entry.id) === complete) continue;
      enter(entry);
      while (stack.length) {
        const current = stack.at(-1);
        const child = current.children.next();
        if (child.done) {
          index.setVisit(current.id, complete);
          stack.pop();
          continue;
        }
        const state = index.visit(child.value);
        if (state === complete) continue;
        const next = index.get(collection, child.value);
        if (!next) continue;
        if (state === active) report(next.path, `Cycle in ${label} at ${next.id}`);
        else enter(next);
      }
    }
  }
}

async function main() {
  const arguments_ = process.argv.slice(2);
  const files = arguments_.length ? arguments_ : [
    fileURLToPath(new URL('../examples/01-minimal/manifest.json', import.meta.url)),
    fileURLToPath(new URL('../examples/01-minimal.json', import.meta.url)),
    fileURLToPath(new URL('../examples/01.json', import.meta.url)),
  ];
  const ajv = await loadSchemas();
  const validateInline = inlineValidator(ajv);
  const validateManifest = manifestValidator(ajv);
  let failed = false;
  for (const file of files) {
    try {
      const bundle = JSON.parse(await readFile(file, 'utf8'));
      const { errors, counts } = basename(file) === 'manifest.json' || (bundle && Object.hasOwn(bundle, 'files'))
        ? await validateManifest(file, bundle)
        : { errors: validateInline(bundle), counts: { records: bundle?.records?.length, entities: bundle?.entities?.length } };
      if (errors.length) {
        failed = true;
        for (const error of errors) console.error(`${file}: ${error.path} ${error.message}`);
      } else {
        console.log(`Valid ${file} (${counts.records} source records, ${counts.entities} entities)`);
      }
    } catch (error) {
      failed = true;
      console.error(`${file} ${error.message}`);
    }
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
