# Cultivatabase schema

Version 1 defines an archive of source records and a merged view of plant knowledge. The
entry point for a complete export is a `manifest.json` validated against
[schemas/01/manifest.json](schemas/01/manifest.json).
Individual plants use [schemas/01/plantdb.json](schemas/01/plantdb.json). Schemas use JSON
Schema Draft 2020-12 and resolve their references locally during validation.

Start with the [minimal archive](examples/01-minimal/manifest.json) for a small synthetic
record. The inline fixture [examples/01.json](examples/01.json) demonstrates imports from Practical Plants,
Folia, RHS, historical Candide, Candide's GraphQL sample, Seedtime, and Plant Light DB. It contains
retained original records, conflicting statements, scoped bibliography IDs, media
attribution, an unresolved collective taxon, and a collection member identified by its
original source ID.

Read the [v1 format and importer guide](schemas/01/README.md) before writing an importer.

For a single-file schema to upload to JSON Schema Studio or another viewer, run
`npm run bundle:v1` and open `cultivatabase-v1.schema.json` in the project root or
`dist/`. The bundle embeds all v1 modules under the manifest entry point and rewrites
their references to local JSON pointers. It works offline. Edit the source modules
and regenerate the bundle when the schema changes.

For a self-contained, human-readable field guide, run `npm run explain:v1` and
open `cultivatabase-v1-explorer.html` in the project root in a browser. The page embeds all schema
modules and both supplied examples, with an expandable field explorer, evidence
walkthrough, source-disagreement example, and bundled-schema download. It works
offline without a web server.
The source template is `scripts/schema-explorer.html.in`; it is build input, not
the finished page. A copy of the generated page is also saved under `dist/`.

With Node.js 22.13 or newer, install the pinned development dependencies and run the checks.

```sh
npm ci
npm run check:v1
npm run test:v1
```

To validate another archive bundle, pass its path to the validator.

```sh
node scripts/validate-v1.mjs path/to/manifest.json
```

The validator streams the JSONL files into a temporary SQLite index and verifies their
checksums and entry counts. It checks JSON Schema constraints, IDs, references, inline
source pointers, retained original values, ranges, derivation cycles, and editorial
selections. External source artifact files and their checksums require a separate
ingestion check. Existing inline archive JSON can still be passed to the validator.
