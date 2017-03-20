import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const schemaDirectory = new URL('../schemas/01/', import.meta.url);
const archiveSchemaId = 'https://cultivatabase.org/schema/01/archive.json';

export async function createValidator() {
  // Conditional required lists refer to properties declared by their parent schemas.
  const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
  addFormats(ajv);

  for (const name of (await readdir(schemaDirectory)).filter(name => name.endsWith('.json')).sort()) {
    const schema = JSON.parse(await readFile(new URL(name, schemaDirectory), 'utf8'));
    ajv.addSchema(schema);
  }

  // Compile every module, including definitions that the examples do not exercise.
  for (const name of (await readdir(schemaDirectory)).filter(name => name.endsWith('.json'))) {
    const schema = JSON.parse(await readFile(new URL(name, schemaDirectory), 'utf8'));
    ajv.getSchema(schema.$id);
    for (const definition of Object.keys(schema.$defs ?? {})) {
      ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
    }
  }

  const validateStructure = ajv.getSchema(archiveSchemaId);
  return bundle => {
    if (!validateStructure(bundle)) {
      return validateStructure.errors.map(error => ({
        path: error.instancePath || '/',
        message: `${error.message} ${JSON.stringify(error.params)}`,
      }));
    }
    return validateIntegrity(bundle);
  };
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

function validateIntegrity(bundle) {
  const errors = [];
  const report = (path, message) => errors.push({ path, message });
  const allIds = new Map();
  const registries = {};

  function register(id, path) {
    if (allIds.has(id)) report(path, `Duplicate ID ${id}, first declared at ${allIds.get(id)}`);
    else allIds.set(id, path);
  }

  for (const collection of ['datasets', 'records', 'citations', 'assets', 'entities']) {
    const registry = new Map();
    for (const [index, item] of (bundle[collection] ?? []).entries()) {
      register(item.id, `/${collection}/${index}/id`);
      registry.set(item.id, item);
    }
    registries[collection] = registry;
  }

  const statements = new Map();
  const statementOwners = new Map();
  for (const [index, entity] of bundle.entities.entries()) {
    walk(entity, `/entities/${index}`, (value, path) => {
      if (!Object.hasOwn(value, 'provenance') || !Object.hasOwn(value, 'value')) return;
      register(value.id, `${path}/id`);
      statements.set(value.id, value);
      statementOwners.set(value.id, entity.id);
    });
  }
  registries.statements = statements;

  const referenceCollections = {
    dataset_id: 'datasets', record_id: 'records', entity_id: 'entities', asset_id: 'assets',
    citation_ids: 'citations', input_statement_ids: 'statements',
    derived_from_record_ids: 'records', derived_from_asset_ids: 'assets',
    derived_from_citation_ids: 'citations',
  };

  walk(bundle, '', (value, path) => {
    for (const [key, child] of Object.entries(value)) {
      const collection = referenceCollections[key];
      if (!collection) continue;
      const references = Array.isArray(child) ? child : [child];
      for (const id of references) {
        if (!registries[collection].has(id)) {
          report(`${path}/${key}`, `Unknown ${collection} reference ${id}`);
        }
      }
    }

    if (Object.hasOwn(value, 'record_id') && Object.hasOwn(value, 'path')) {
      const record = registries.records.get(value.record_id);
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
    if (Object.hasOwn(value, 'rating') && typeof value.rating === 'number' && value.scale) {
      if (value.rating < value.scale.min || value.rating > value.scale.max) {
        report(path, 'Rating falls outside its declared scale');
      }
    }
    if (value.kind === 'days_of_year' && value.wraps_year !== (value.start_day > value.end_day)) {
      report(path, 'wraps_year must agree with the order of start_day and end_day');
    }
  });

  for (const [index, record] of bundle.records.entries()) {
    if (record.supersedes) {
      const previous = registries.records.get(record.supersedes);
      if (!previous) report(`/records/${index}/supersedes`, `Unknown record ${record.supersedes}`);
      else if (previous.dataset_id !== record.dataset_id || previous.original_id !== record.original_id) {
        report(`/records/${index}/supersedes`, 'A revision must supersede the same original dataset record');
      }
    }
    for (const [fieldIndex, field] of (record.unmapped ?? []).entries()) {
      if (Object.hasOwn(record.payload, 'data') && !readPointer(record.payload.data, field.path).found) {
        report(`/records/${index}/unmapped/${fieldIndex}`, `Unmapped source pointer ${field.path} does not exist`);
      }
    }
    for (const input of record.derivation?.input_pointers ?? []) {
      if (!record.derived_from_record_ids.includes(input.record_id)) {
        report(`/records/${index}/derivation`, 'Input pointers must identify declared source records');
      }
    }
  }

  for (const [index, asset] of (bundle.assets ?? []).entries()) {
    const record = registries.records.get(asset.record_id);
    if (record && Object.hasOwn(record.payload, 'data') &&
        !readPointer(record.payload.data, asset.source_path).found) {
      report(`/assets/${index}/source_path`, `Source pointer ${asset.source_path} does not exist in ${asset.record_id}`);
    }
  }

  for (const [index, citation] of (bundle.citations ?? []).entries()) {
    const record = registries.records.get(citation.record_id);
    if (record && Object.hasOwn(record.payload, 'data') && citation.scope !== undefined &&
        !readPointer(record.payload.data, citation.scope).found) {
      report(`/citations/${index}/scope`, `Citation scope ${citation.scope} does not exist in ${citation.record_id}`);
    }
  }

  const sourceIdentities = new Map();
  for (const [index, entity] of bundle.entities.entries()) {
    for (const match of entity.source_matches) {
      if (match.status !== 'exact') continue;
      const identity = JSON.stringify([match.record_id, match.path]);
      const owner = sourceIdentities.get(identity);
      if (owner && owner !== entity.id) {
        report(`/entities/${index}/source_matches`, `Exact source identity also belongs to ${owner}`);
      }
      sourceIdentities.set(identity, entity.id);
    }
    const selectedProperties = new Set();
    for (const [selectionIndex, selection] of (entity.selections ?? []).entries()) {
      const path = `/entities/${index}/selections/${selectionIndex}`;
      if (selectedProperties.has(selection.property)) {
        report(path, `Duplicate selection for ${selection.property}`);
      }
      selectedProperties.add(selection.property);
      const result = readPointer(entity, selection.property);
      if (!result.found || !Array.isArray(result.value) ||
          !result.value.every(item => item && statements.has(item.id))) {
        report(path, 'A selection property must point to an array of statements');
        continue;
      }
      const eligible = new Set(result.value.map(statement => statement.id));
      for (const id of selection.statement_ids) {
        if (!eligible.has(id) || statementOwners.get(id) !== entity.id) {
          report(path, `Selected statement ${id} does not belong to ${selection.property} on this entity`);
        }
      }
    }
  }

  // Dependency cycles prevent a finite, reproducible evidence trail.
  checkCycles(statements, statement => statement.derivation?.input_statement_ids ?? [], 'statement derivation');
  checkCycles(registries.records, record => [record.supersedes, ...(record.derived_from_record_ids ?? [])].filter(Boolean), 'record lineage');
  checkCycles(registries.assets, asset => asset.derived_from_asset_ids ?? [], 'asset derivation');
  checkCycles(registries.citations, citation => citation.derived_from_citation_ids ?? [], 'citation derivation');

  function checkCycles(registry, dependencies, label) {
    const completed = new Set();
    const active = new Set();
    function visit(id) {
      if (active.has(id)) {
        report(allIds.get(id), `Cycle in ${label} at ${id}`);
        return;
      }
      if (completed.has(id) || !registry.has(id)) return;
      active.add(id);
      for (const dependency of dependencies(registry.get(id))) visit(dependency);
      active.delete(id);
      completed.add(id);
    }
    for (const id of registry.keys()) visit(id);
  }

  return errors;
}

async function main() {
  const arguments_ = process.argv.slice(2);
  const files = arguments_.length ? arguments_ : [
    fileURLToPath(new URL('../examples/01-minimal.json', import.meta.url)),
    fileURLToPath(new URL('../examples/01.json', import.meta.url)),
  ];
  const validate = await createValidator();
  let failed = false;
  for (const file of files) {
    try {
      const bundle = JSON.parse(await readFile(file, 'utf8'));
      const errors = validate(bundle);
      if (errors.length) {
        failed = true;
        for (const error of errors) console.error(`${file}${error.path} ${error.message}`);
      } else {
        console.log(`Valid ${file} (${bundle.records.length} source records, ${bundle.entities.length} entities)`);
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
