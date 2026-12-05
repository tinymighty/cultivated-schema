import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { writeArchive } from './archive-files.mjs';
import { createArchiveValidator, createValidator, readPointer } from './validate-v1.mjs';

const validate = await createValidator();
const minimal = JSON.parse(await readFile(new URL('../examples/01-minimal.json', import.meta.url), 'utf8'));
const merged = JSON.parse(await readFile(new URL('../examples/01.json', import.meta.url), 'utf8'));

function ph(bundle) {
  return bundle.entities[0].environment.preferences.growing_medium[0];
}

function reject(name, fixture, mutate, expected) {
  test(name, () => {
    const copy = structuredClone(fixture);
    mutate(copy);
    const errors = validate(copy);
    assert.ok(errors.length, 'Expected the invalid bundle to be rejected');
    if (expected) assert.match(JSON.stringify(errors), expected);
  });
}

test('all schema modules compile and sparse bundles with fractional pH validate', () => {
  assert.deepEqual(validate(minimal), []);
  const copy = structuredClone(minimal);
  delete copy.entities[0].environment;
  delete copy.entities[0].external_matches;
  assert.deepEqual(validate(copy), []);
});

test('heterogeneous imports retain source disagreements and unresolved evidence', () => {
  assert.deepEqual(validate(merged), []);
  assert.deepEqual(merged.entities[0].lifecycle.map(item => item.value.foliage), ['deciduous', 'evergreen']);
  assert.equal(merged.entities[0].propagation[0].value.requires_stratification, false);
  assert.match(merged.entities[0].propagation[1].value.advice.content, /cold stratification/);
  assert.equal(merged.citations.find(item => item.original_token === 'K').status, 'unresolved');
});

test('unknown fields survive in payloads and namespaced extensions', () => {
  const copy = structuredClone(minimal);
  copy.records[0].payload.data.unknown_source_field = { flags: null, values: ['custom', 5] };
  copy.entities[0].extensions = { 'example:custom': { record_id: 'uninterpreted-source-value' } };
  assert.deepEqual(validate(copy), []);
});

test('a missing imported target uses its dataset identifier without fabricating an entity', () => {
  const collection = merged.entities.find(entity => entity.kind === 'collection');
  assert.equal(collection.members[0].value.target.dataset_id, 'dataset:candide');
  assert.deepEqual(validate(merged), []);
});

test('external matches allow different scopes using only local evidence', () => {
  const copy = structuredClone(minimal);
  const matches = copy.entities[0].external_matches;
  const source = copy.records[0];
  source.payload.data.otherMatches = [
    { uri: 'https://encyclopedia.example/pages/678', match: 'broader' },
    { uri: 'https://encyclopedia.example/pages/679', match: 'narrower' },
  ];
  for (const [index, value] of source.payload.data.otherMatches.entries()) {
    matches.push({
      id: `statement:example:other-match:${index}`,
      value,
      provenance: [{ record_id: source.id, path: `/otherMatches/${index}` }],
    });
  }
  assert.deepEqual(validate(copy), []);
});

reject('external matches require an absolute URI', minimal, bundle => {
  bundle.entities[0].external_matches[0].value.uri = '/entity/Q123';
}, /format.*uri/);
reject('external matches require a supported scope', minimal, bundle => {
  bundle.entities[0].external_matches[0].value.match = 'related';
}, /allowedValues/);
reject('external matches require provenance', minimal, bundle => {
  delete bundle.entities[0].external_matches[0].provenance;
}, /provenance/);

test('language tags support three-letter languages, regions, scripts, and und', () => {
  for (const language of ['en', 'gl', 'pt-PT', 'ast', 'zh-Hant', 'und']) {
    const copy = structuredClone(merged);
    const nettle = copy.entities.find(entity => entity.id === 'plant:urtica-urens');
    nettle.names.common[0].value.language = language;
    assert.deepEqual(validate(copy), [], language);
  }
});

test('external raw artifacts can replace inline payloads with a checksum and locator', () => {
  const copy = structuredClone(minimal);
  copy.records[0].payload = { artifact: { uri: 'raw/source.json', sha256: 'a'.repeat(64), media_type: 'application/json' } };
  assert.deepEqual(validate(copy), []);
});

test('JSON pointers resolve escaped keys, null, and canonical array indexes', () => {
  const data = { 'a/b': { '~c': [null, 4] } };
  assert.deepEqual(readPointer(data, '/a~1b/~0c/0'), { found: true, value: null });
  assert.equal(readPointer(data, '/a~1b/~0c/01').found, false);
  assert.equal(readPointer(data, '/a~1b/~0c/-').found, false);
  assert.equal(readPointer(data, '/missing').found, false);
});

reject('pH bounds are enforced', minimal, bundle => { ph(bundle).value.ph.value = 15; });
reject('pH requires its own unit', minimal, bundle => { ph(bundle).value.ph.unit = 'm'; });
test('environment claims retain their context, meaning, and typed measurements', () => {
  const { preferences, tolerances } = minimal.entities[0].environment;
  assert.equal(preferences.light[0].context.location.country_code, 'GB');
  assert.equal(tolerances.temperature[0].value.air_temperature.min, -10);
  assert.equal(tolerances.temperature[0].context.exposure_duration.unit, 'hour');

  const arbutus = merged.entities[0].environment;
  assert.equal(arbutus.tolerances.water[0].value.tolerated, false);
  assert.ok(arbutus.guidance.growing_medium[1].value.drainage.includes('Moist but well-drained'));

  const africanViolets = merged.entities.find(entity => entity.id === 'taxon-group:plantlightdb:african-violets');
  assert.deepEqual(africanViolets.environment.guidance.light.map(item => Object.keys(item.value)[0]), [
    'dli', 'ppfd', 'photoperiod',
  ]);
  assert.deepEqual(validate(minimal), []);
  assert.deepEqual(validate(merged), []);
});

reject('light metrics enforce their units without requiring an exposure label', merged, bundle => {
  const entity = bundle.entities.find(item => item.id === 'taxon-group:plantlightdb:african-violets');
  entity.environment.guidance.light[0].value.dli.unit = 'hour';
});
reject('photoperiod cannot exceed 24 hours per day', merged, bundle => {
  const entity = bundle.entities.find(item => item.id === 'taxon-group:plantlightdb:african-violets');
  entity.environment.guidance.light[2].value.photoperiod.max = 25;
});
reject('tolerance polarity belongs only in tolerances', minimal, bundle => {
  bundle.entities[0].environment.preferences.light[0].value.tolerated = false;
});
reject('temperature thresholds require temperature units', minimal, bundle => {
  bundle.entities[0].environment.tolerances.temperature[0].value.air_temperature.unit = 'mm';
});
reject('temperature no longer has a separate minimum-temperature field', minimal, bundle => {
  const environment = bundle.entities[0].environment;
  environment.minimum_temperature = environment.tolerances.temperature;
});
reject('exposure duration must use a time unit', minimal, bundle => {
  bundle.entities[0].environment.tolerances.temperature[0].context.exposure_duration.unit = 'm';
});

const growingEvidence = structuredClone(minimal);
{
  const [plant] = growingEvidence.entities;
  const [source] = growingEvidence.records;
  const statement = (field, value) => ({
    id: `statement:example:${field}`,
    value,
    provenance: [{ record_id: source.id, path: '' }],
  });
  plant.cultivation = [
    {
      ...statement('transplanting-window', {
        calendar: {
          event: 'transplanting',
          kind: 'recommendation',
          timing: { kind: 'days_of_year', start_day: 70, end_day: 90, wraps_year: false },
        },
      }),
      context: { location: { name: 'Kentucky zone 6a' }, season: 'spring' },
    },
    statement('observed-sowing', {
      calendar: {
        event: 'sowing',
        kind: 'observation',
        timing: { kind: 'months', months: [3] },
        frequency: { kind: 'grade', grade: 'peak', scale: 'Folia growing calendar frequency' },
      },
    }),
    statement('observed-maturity', {
      days_to_maturity_summary: { unit: 'day', basis: 'unspecified', min: 12, mean: 107, max: 298, sample_size: 126 },
    }),
  ];
  plant.harvest = [statement('harvest-opening', {
    opening: { kind: 'reported', timing: { kind: 'relative', relative_to: 'flowering', offset: { value: 3, unit: 'month' } } },
    window: { kind: 'until_event', event: 'end_of_season' },
  })];
  plant.propagation = [
    statement('sowing-depth', { sowing_depth: { kind: 'absolute', depth: { min: 9, max: 12, unit: 'mm', meaning: 'reported_range' } } }),
    statement('relative-depth', { sowing_depth: { kind: 'relative', relative_to: 'seed_diameter', factor: { value: 3, unit: 'ratio' } } }),
    statement('germination', { germination_time_summary: { unit: 'day', min: 3, mean: 12, max: 31, sample_size: 279 } }),
  ];
  plant.environment.preferences.water = [statement('annual-rainfall', {
    precipitation: {
      amount: { min: 600, max: 1200, unit: 'mm', meaning: 'recommended_range' },
      period: { value: 1, unit: 'year' },
    },
  })];
  plant.environment.guidance = { growing_medium: [statement('soil-depths', {
    rooting_depth: { category: 'deep', quantity: { min: 150, unit: 'cm', meaning: 'reported_range', approximate: true } },
    minimum_soil_depth: { quantity: { value: 36, unit: 'in' } },
    nutrient_rating: { scale: 'source nutrient rating', rating: 3 },
  })] };
  plant.environment.observations = { light: [statement('observed-exposure', {
    exposure: 'sun', frequency: { kind: 'count', count: 7, sample_size: 8 },
  })] };
}

test('cultivation calendars, harvest openings, environmental conditions and observations validate together', () => {
  assert.deepEqual(validate(growingEvidence), []);
});

reject('cultivation calendars enforce year wrapping', growingEvidence, bundle => {
  bundle.entities[0].cultivation[0].value.calendar.timing.wraps_year = true;
}, /wraps_year must agree/);
reject('calendar frequency requires a documented observation', growingEvidence, bundle => {
  bundle.entities[0].cultivation[1].value.calendar.kind = 'recommendation';
});
reject('sowing depth uses physical units for an absolute depth', growingEvidence, bundle => {
  bundle.entities[0].propagation[0].value.sowing_depth.depth.unit = 'ratio';
});
reject('sowing depth uses a dimensionless ratio for a seed-diameter rule', growingEvidence, bundle => {
  bundle.entities[0].propagation[1].value.sowing_depth.factor.unit = 'mm';
});
reject('precipitation requires a period', growingEvidence, bundle => {
  delete bundle.entities[0].environment.preferences.water[0].value.precipitation.period;
});
reject('an ordinal environmental rating requires a named scale', growingEvidence, bundle => {
  delete bundle.entities[0].environment.guidance.growing_medium[0].value.nutrient_rating.scale;
});
reject('a frequency count cannot exceed the declared sample size', growingEvidence, bundle => {
  bundle.entities[0].environment.observations.light[0].value.frequency.sample_size = 6;
}, /Count exceeds the declared sample size/);
reject('a duration mean must be within the observed bounds', growingEvidence, bundle => {
  bundle.entities[0].propagation[2].value.germination_time_summary.mean = 2;
}, /Mean falls outside the reported bounds/);
reject('a maturity duration summary requires its evidence basis', growingEvidence, bundle => {
  delete bundle.entities[0].cultivation[2].value.days_to_maturity_summary.basis;
});
reject('provenance is required for every imported statement', minimal, bundle => { delete ph(bundle).provenance; });
reject('the source field must exist', minimal, bundle => { ph(bundle).provenance[0].path = '/missing'; }, /Source pointer/);
reject('retained original values must agree with the source field', minimal, bundle => { ph(bundle).provenance[0].original = 7; }, /Original value differs/);
reject('record references must resolve', minimal, bundle => { ph(bundle).provenance[0].record_id = 'record:missing'; }, /Unknown records reference/);
reject('citation references must resolve', minimal, bundle => { ph(bundle).provenance[0].citation_ids = ['citation:missing']; }, /Unknown citations reference/);
reject('dataset references must resolve', minimal, bundle => { bundle.records[0].dataset_id = 'dataset:missing'; }, /Unknown datasets reference/);
reject('IDs are unique across registries and statements', minimal, bundle => { ph(bundle).id = bundle.records[0].id; }, /Duplicate ID/);
reject('known fields reject misspellings', minimal, bundle => { bundle.entities[0].life_cycle = []; });
reject('extensions have explicit namespaces', minimal, bundle => { bundle.entities[0].extensions = { accidentalTypo: true }; });
reject('quantities reject reversed bounds', minimal, bundle => {
  ph(bundle).value.ph = { min: 7, max: 5, unit: 'pH', meaning: 'reported_range' };
}, /Minimum exceeds maximum/);
reject('intervals declare their meaning', minimal, bundle => { ph(bundle).value.ph = { min: 5, max: 7, unit: 'pH' }; });
reject('an editorial selection must select the referenced property', merged, bundle => {
  bundle.entities[0].selections[0].statement_ids = [bundle.entities[0].lifecycle[0].id];
}, /does not belong/);
reject('editorial choices cannot select two contradictory policies for the same property', merged, bundle => {
  bundle.entities[0].selections.push(structuredClone(bundle.entities[0].selections[0]));
}, /Duplicate selection/);
reject('derivation inputs must resolve', minimal, bundle => {
  ph(bundle).derivation = { method: 'normalization', version: '1', input_statement_ids: ['statement:missing'] };
}, /Unknown statements reference/);
reject('statement derivation cycles are rejected', minimal, bundle => {
  ph(bundle).derivation = { method: 'normalization', version: '1', input_statement_ids: [ph(bundle).id] };
}, /Cycle in statement derivation/);
reject('record lineage cycles are rejected', minimal, bundle => {
  bundle.records[0].derived_from_record_ids = [bundle.records[0].id];
}, /Cycle in record lineage/);
reject('record revision chains preserve the original identity', minimal, bundle => {
  const previous = structuredClone(bundle.records[0]);
  previous.id = 'record:example:previous';
  previous.original_id = 'different';
  bundle.records.push(previous);
  bundle.records[0].supersedes = previous.id;
}, /same original dataset record/);
reject('decoded record inputs must appear in their lineage', merged, bundle => {
  const decoded = bundle.records.find(record => record.derivation);
  decoded.derived_from_record_ids = [bundle.records[0].id];
}, /Input pointers/);
reject('media source pointers are checked', merged, bundle => {
  bundle.assets[0].source_path = '/missing';
}, /Source pointer/);
reject('exact source identity cannot belong to two entities in a bundle', minimal, bundle => {
  bundle.entities[0].source_matches[0].status = 'exact';
  const duplicate = structuredClone(bundle.entities[0]);
  duplicate.id = 'plant:duplicate';
  delete duplicate.environment;
  bundle.entities.push(duplicate);
}, /Exact source identity/);
reject('maturity durations retain their measurement basis', merged, bundle => {
  const lettuce = bundle.entities.find(entity => entity.id === 'crop:lettuce');
  delete lettuce.cultivation[0].value.days_to_maturity.basis;
});
reject('spacing rejects temperature units', merged, bundle => {
  const lettuce = bundle.entities.find(entity => entity.id === 'crop:lettuce');
  lettuce.cultivation[0].value.plant_spacing.unit = 'celsius';
});

test('harvest windows accept duration ranges and local season endpoints', () => {
  const copy = structuredClone(merged);
  const lettuce = copy.entities.find(entity => entity.id === 'crop:lettuce');
  const hyssop = copy.entities.find(entity => entity.id === 'crop:anise-hyssop');
  const fixed = lettuce.harvest[0];
  const seasonal = hyssop.harvest[0];
  assert.deepEqual(fixed.value.window, { kind: 'duration', duration: { value: 14, unit: 'day' } });
  assert.deepEqual(seasonal.value.window, { kind: 'until_event', event: 'end_of_season' });
  assert.equal(seasonal.context, undefined);
  fixed.value.window.duration = { min: 1, max: 2, unit: 'week', meaning: 'reported_range' };
  seasonal.context = { location: { name: 'Galicia', country_code: 'ES' }, cultivation: ['outdoors'] };
  assert.deepEqual(validate(copy), []);
});

for (const [description, window] of [
  ['both a duration and an event', {
    kind: 'duration', duration: { value: 14, unit: 'day' }, event: 'end_of_season',
  }],
  ['an unspecified event', { kind: 'until_event' }],
  ['an unsupported event', { kind: 'until_event', event: 'first_frost' }],
  ['a negative duration', { kind: 'duration', duration: { value: -1, unit: 'day' } }],
  ['a non-time unit', { kind: 'duration', duration: { value: 14, unit: 'cm' } }],
  ['an earlier bare duration', { value: 14, unit: 'day' }],
]) {
  reject(`harvest windows reject ${description}`, merged, bundle => {
    const lettuce = bundle.entities.find(entity => entity.id === 'crop:lettuce');
    lettuce.harvest[0].value.window = window;
  }, /harvest\/0\/value\/window/);
}

reject('cultivation rejects the earlier harvest window field', merged, bundle => {
  const lettuce = bundle.entities.find(entity => entity.id === 'crop:lettuce');
  lettuce.cultivation[0].value.harvest_window = { value: 14, unit: 'day' };
}, /additionalProperty.*harvest_window/);

reject('image rights declarations retain a license', merged, bundle => { delete bundle.assets[0].rights.license; });
reject('language tags use hyphens', merged, bundle => {
  const nettle = bundle.entities.find(entity => entity.id === 'plant:urtica-urens');
  nettle.names.common[0].value.language = 'en_GB';
});
reject('day-of-year intervals represent year wrapping explicitly', merged, bundle => {
  const nettle = bundle.entities.find(entity => entity.id === 'plant:urtica-urens');
  nettle.phenology.flowering[0].value.timing = { kind: 'days_of_year', start_day: 300, end_day: 40, wraps_year: false };
}, /wraps_year/);

test('passage locators retain a verifiable quote from a source field', () => {
  const copy = structuredClone(merged);
  const nettle = copy.entities.find(entity => entity.id === 'plant:urtica-urens');
  nettle.descriptions.overview[0].provenance[0].locator = { type: 'text_quote', value: 'annual nettle' };
  assert.deepEqual(validate(copy), []);
  nettle.descriptions.overview[0].provenance[0].locator.value = 'absent passage';
  assert.match(JSON.stringify(validate(copy)), /Quoted passage/);
});

reject('local bibliography scopes identify existing source sections', merged, bundle => {
  bundle.citations[0].scope = '/absent-bibliography';
}, /Citation scope/);

test('a reported season retains its unknown hemisphere', () => {
  const nettle = merged.entities.find(entity => entity.id === 'plant:urtica-urens');
  assert.equal(nettle.phenology.flowering[0].context, undefined);
  assert.deepEqual(validate(merged), []);
});

test('confidence and ratings have explicit, enforced scales', () => {
  const copy = structuredClone(minimal);
  const entity = copy.entities[0];
  ph(copy).assessment = { confidence: 0.8, reason: 'Synthetic test assessment' };
  entity.subjective_qualifiers = { difficulty: [{
    id: 'statement:example:difficulty', value: { rating: 3, scale: { id: 'example', min: 1, max: 5 } },
    provenance: [{ record_id: copy.records[0].id, path: '' }],
  }] };
  assert.deepEqual(validate(copy), []);
  entity.subjective_qualifiers.difficulty[0].value.rating = 6;
  assert.match(JSON.stringify(validate(copy)), /outside its declared scale/);
  ph(copy).assessment.confidence = 2;
  assert.ok(validate(copy).length);
});

test('the command-line entry point accepts valid bundles and exits unsuccessfully for invalid bundles', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cultivatabase-v1-test-'));
  try {
    const file = join(directory, 'bundle.json');
    const script = fileURLToPath(new URL('./validate-v1.mjs', import.meta.url));
    await writeFile(file, JSON.stringify(minimal));
    const valid = spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
    assert.equal(valid.status, 0, valid.stderr);
    assert.match(valid.stdout, /Valid/);
    const invalid = structuredClone(minimal);
    ph(invalid).provenance[0].record_id = 'record:missing';
    await writeFile(file, JSON.stringify(invalid));
    const rejected = spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /Unknown records reference/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function stagedArchive(t, bundle) {
  const directory = await mkdtemp(join(tmpdir(), 'cultivatabase-jsonl-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const manifest = await writeArchive(directory, bundle);
  const file = join(directory, 'manifest.json');
  const validateArchive = await createArchiveValidator();
  return {
    directory,
    manifest,
    validate: () => validateArchive(file),
    saveManifest: () => writeFile(file, JSON.stringify(manifest)),
  };
}

async function writePart(directory, path, text, count) {
  await writeFile(join(directory, path), text);
  return { path, count, sha256: createHash('sha256').update(text).digest('hex') };
}

test('JSONL validation resolves forward references across shards and checks lineage', async t => {
  const bundle = structuredClone(minimal);
  const first = bundle.records[0];
  const second = { ...first, id: 'record:example:second\u0000revision' };
  first.derived_from_record_ids = [second.id];
  const archive = await stagedArchive(t, bundle);
  const { directory, manifest } = archive;
  await mkdir(join(directory, 'parts'));
  const path = 'parts/records-2.jsonl';
  const secondPart = await writePart(directory, path, JSON.stringify(second), 1);
  manifest.files.records.push(secondPart);
  await archive.saveManifest();
  const valid = await archive.validate();
  assert.deepEqual(valid.errors, []);
  assert.equal(valid.counts.records, 2);

  second.derived_from_record_ids = [first.id];
  manifest.files.records[1] = await writePart(directory, path, JSON.stringify(second), 1);
  await archive.saveManifest();
  assert.match(JSON.stringify((await archive.validate()).errors), /Cycle in record lineage/);
});

test('JSONL validation checks entry framing, counts, and the original file bytes', async t => {
  const archive = await stagedArchive(t, { ...minimal, entities: [] });
  const { directory, manifest } = archive;
  const path = 'records.jsonl';
  const payload = JSON.stringify(minimal.records[0]);
  manifest.files.records[0] = await writePart(directory, path, `${payload}\r\n`, 1);
  await archive.saveManifest();
  assert.deepEqual((await archive.validate()).errors, []);

  await writeFile(join(directory, path), `${payload}\n\n`);
  const { errors } = await archive.validate();
  assert.ok(errors.some(error => error.path === 'records.jsonl:2' && /Invalid JSONL/.test(error.message)));
  assert.ok(errors.some(error => /Expected 1 entries, found 2/.test(error.message)));
  assert.ok(errors.some(error => /SHA-256 checksum mismatch/.test(error.message)));
});

test('JSONL validation preserves provenance checks and identifies their file and line', async t => {
  const bundle = structuredClone(minimal);
  ph(bundle).provenance[0].original = 10;
  const archive = await stagedArchive(t, bundle);
  const { errors } = await archive.validate();
  assert.ok(errors.some(error =>
    error.path.startsWith('entities.jsonl:1/') && /Original value differs/.test(error.message)));
});
