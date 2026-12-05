# Cultivatabase v1

The schema groups statements into domain sections such as `environment`, `lifecycle`, `uses`, and `cultivation`.
Each independently attributable assertion is a statement with a stable ID, a typed
value, and evidence identifying an original source record and field. Several conflicting
statements can coexist. An optional editorial selection identifies preferred statements
and records the reason for selecting them.

## Archive structure

An archive is a directory with a small [manifest](manifest.json) called `manifest.json`
and UTF-8 JSONL data files. The manifest contains the `schema_version` (currently
`1.0.0`), a `datasets` array with at least one entry, the `files` registry, and
optional namespaced `extensions`.

| Registry | Entry |
| --- | --- |
| `datasets` | Dataset identity, edition, publication form, and available default rights |
| `records` | Original source identities, payloads, revisions, capture metadata, and lineage |
| `citations` | Bibliographic entries or unresolved citation tokens scoped to their source records |
| `assets` | Media identity, original filenames, available files or URLs, attribution, and derivation |
| `entities` | Plants, crop entries, collective taxa, independent problems, and collections |

In `files`, each registry lists one or more files. Each file entry gives its
archive-relative `path`, entry `count`, and lowercase `sha256` of the exact file bytes.
Each line holds one object conforming to that registry's item schema. Writers terminate
each line with LF. Readers also accept CRLF and a final line without a newline. Blank
lines are invalid. Include at least one source record and an entity file, which may be
empty when material is archived before plant matching. Citation and asset files are
optional. Paths are unique within the manifest.

Statements stay nested within entities. References and ID uniqueness apply across the
whole archive, including across files of the same registry. A reference can point to
an entry that appears later. Resolve relative artifact URIs from the archive directory.
The [minimal example](../../examples/01-minimal/manifest.json) shows the file layout.
The [inline schema](archive.json) describes the earlier single-object representation.

## Identity and imports

Use stable, namespaced identifiers such as `plant:123`, `record:rhs:1473:revision-2`,
and `statement:rhs:1473:revision-2:height`. IDs have a namespace followed by a colon and
a nonempty value. Identity persists through renames and changes to display labels.
Importers should derive source-record IDs from the dataset, original identifier, and
available revision or snapshot identity. Statement IDs should also include the original
field and an item discriminator when a field contains multiple statements.

Treat an archived record and its statements as immutable. Importing the same snapshot
again should reuse its existing IDs. A changed snapshot receives new record and statement
IDs. `supersedes` links revisions of the same original dataset record. `derived_from_record_ids`
records copying or processing lineage, including lineage crossing datasets. When a decoding
or transformation step is known, `derivation` records its method, version, and input pointers.
The example retains Candide's original response containing an encoded JSON string, then
records the decoded document and the `JSON.parse` step separately.

Each entity's `source_matches` links source records to that entity. A match records a JSON
Pointer `path` and a status such as `exact`, `broader`, `narrower`, `related`, `unresolved`,
or `rejected`. An assessment and reason can explain uncertain or reviewed matches. A source
record can describe several entities at distinct paths. The validator rejects an exact
match of the same record and path to two different entities.

Use `external_matches` on a plant, taxon group, or crop to record a match to a concept in
another dataset. Each statement's `value.uri` identifies the external item by its absolute
URI. The target can remain outside the archive. Point `provenance` to the archived source
field that supplies the match or to a local curation record documenting the comparison.

| `value.match` | Scope of the external item |
| --- | --- |
| `exact` | Covers the same plant concept as the local entity. |
| `broader` | Includes the local concept and covers additional plants. |
| `narrower` | Covers a subset of the local concept. |

Use `exact` when the evidence supports the same scope. A shared scientific name alone is
insufficient. Optional `assessment` records the reasoning or confidence for the match.
See the [synthetic example](../../examples/01-minimal.json) for a match to a Wikibase item.

Use `taxon_group` for collective entries such as `Convolvulus spp.` and `crop` for source
crop groupings whose precise botanical identity remains open. Use relationships such as
`cultivar_of`, `parent_taxon`, or `member_of` to express the relationship supported by the
source. A target can identify a local entity, a source record, a dataset and original ID,
or an unresolved name. This preserves links to records outside the current bundle.

## Source retention and evidence

A source record's `payload` contains either `data`, holding any decoded JSON value, or an
`artifact` with a URI reference, SHA-256 checksum, and media type. Inline data retains the
decoded values. An artifact can retain the original bytes of JSON, HTML, wikitext, or a
database export. Relative artifact URIs should resolve against the exported bundle's
location. Ingestion must verify that referenced files exist and match their checksums.

`original_id` records the source's own identifier as text. Known timestamps use ISO 8601
date-time strings with a timezone. Omit unavailable or insufficiently precise timestamps.
The original representation, including explicit nulls or approximate dates, stays in
the payload. `source_revision`, `captured_at`, and `source_modified_at` express different
parts of the source history.

Every statement requires one or more `provenance` entries. Each entry has a `record_id`
and a JSON Pointer `path` into that record's decoded payload. The empty pointer selects
the whole payload. Paths use JSON Pointer escaping, including `~1` for `/` and `~0` for `~`.
An optional `locator` identifies a passage using a text quote, CSS selector, fragment,
or descriptive locator. An optional `original` retains the exact value at the pointer.
The validator resolves pointers and compares original values for inline payloads. It
also checks text quotes against the pointed-to string. External payloads retain the
same pointer contract for the ingestion system to verify after loading them.

`unmapped` on a source record lists original field pointers and explanations for pending
normalization. Keeping the complete payload makes these fields recoverable. Known schema
objects reject undeclared fields. `extensions` accepts keys with explicit namespaces,
such as `example:experimental_property`, and preserves their arbitrary JSON values.

## Statements and conflicts

[statement.json](statement.json) defines the shared envelope. Domain modules constrain
the type of its `value`.

```json
{
  "id": "statement:example:soil-ph",
  "value": { "ph": { "value": 6.5, "unit": "pH" } },
  "provenance": [
    { "record_id": "record:example:1", "path": "/soil_pH", "original": 6.5 }
  ]
}
```

One statement can contain a coherent set of values sharing evidence and context, such
as a source's complete list of tolerated soil textures. Independently sourced values
receive separate statements. Differing structured and prose fields within the same source
also receive separate statements. The Arbutus example preserves both a structured
stratification flag and the source's propagation prose.

`derivation` identifies a normalization method and version, with optional
`input_statement_ids` for statements computed from earlier claims. Original record
provenance remains required. Keep derivation edges when combining values, converting
units, translating text, or synthesizing a conclusion. Retain each independent evidence
entry when consolidating agreeing claims. Copying lineage remains available through
source records so that downstream assessments can account for shared origins.

`selections` belong to the entity. Each selection identifies a statement-array property
using a JSON Pointer, lists the selected statement IDs, and gives a reason. These objects
hold editorial choices while the full set of imported claims remains available. An entity
can have one selection per property. Replacing the underlying imported revision requires
an explicit selection update or a bundle that retains the earlier selected statement.

`assessment.confidence` is an optional number from 0 to 1 accompanied by a reason. On a
statement it assesses the stated claim. On a source match it assesses that identity match.
`publication_type` describes a dataset's publication form. Source credibility can be
explained in an assessment. Difficulty ratings carry their own named scale and bounds.

## Environment

[environment.json](environment.json) groups claims by their meaning in the source.
Each group uses the same statement arrays for `light`, `water`, `growing_medium`,
and `temperature`.

| Group | Source meaning |
| --- | --- |
| `preferences` | The source identifies these conditions as preferable. |
| `tolerances` | The source reports tolerated conditions, explicit intolerance, or limits. Use `value.tolerated: false` for explicit intolerance and `value.outcome` for a stated result such as survival. |
| `guidance` | The source reports suitable conditions or a range whose interpretation as a preference or tolerance is unspecified. |

Light accepts qualitative `exposure` alongside DLI in `mol/m²/d`, PPFD in
`µmol/m²/s`, and hours of light per day. Import the three independently reported
Plant Light DB ranges as separate statements. Latitude, season, and growing setup
can affect what a label such as “full sun” implies. Preserve the label on its own
unless the source supports a quantitative relationship.

Water distinguishes `demand`, qualitative `soil_moisture`, and numeric
`volumetric_water_content`. Irrigation depth requires an amount and a time period.
Use `precipitation` with its own amount and period for reported rainfall, such as
600–1,200 mm per year. `water.stress` can identify drought or waterlogging. Growing medium covers
substrates, texture, drainage, qualitative or numeric pH, and mix proportions on
a stated basis. `rooting_depth` describes the source's rooting-depth value or category.
`minimum_soil_depth` describes the minimum soil depth the source specifies. Both can
retain a `quantity` and a source `category` when the source provides both.
Keep source phrases that express a single condition or option,
such as “Moist but well-drained”, together. Use multiple properties in the same
statement when the source links those conditions under the same evidence and scope.

Source-specific ordinal ratings use `{ "scale": "name or identifier", "rating": 3 }`.
The named scale supplies the ordering and meaning. The structured rating fields cover
light exposure, soil moisture, atmospheric humidity, growing-medium salinity and nutrients,
and tolerances to particular stresses. Supply the `tolerated` boolean on a stress
only when the source explicitly states a yes or no.

Temperature distinguishes air and root-zone temperatures, and has a generic
`temperature` value when the medium is unspecified. A reported minimum or maximum
is a one-sided quantity using `min` or `max`. Only encode an outcome or threshold
when the source states it. For temperature and other conditions, preserve a documented
`context.exposure_duration`, applicable life stage, or cultivation setup.
Keep named hardiness ratings in `environment.hardiness_zones`.

Use `context.location` for the region a claim applies to when the source supports
that scope. The source's origin stays in provenance. A numeric range can also have
geographic and cultivation limits. Keep independent claims even when they appear
to conflict, and compare their scopes before choosing which to show.

## Measurements, language, and context

Quantities contain either `value` or one or both of `min` and `max`, together with a
`unit`. Intervals require a `meaning` that distinguishes reported, observed, recommended,
and uncertainty ranges. A single bound represents an open-ended interval. The integrity
validator checks that a numeric minimum is at most the maximum. Domain properties constrain
their units. pH supports fractional values from 0 to 14. Qualitative pH categories are
preserved as a list of source terms, with no implied numeric conversion.

`days_to_maturity` requires a `basis`, such as seeding or transplanting. Frost-relative
schedules identify the event, the reference event, and a signed time offset. Phenology
distinguishes calendar months, source season labels, day-of-year intervals, thermal time,
and observations on a specific date. Thermal time carries a base temperature. Day-of-year
intervals require `wraps_year` to describe a boundary crossing.

`context` provides optional location, hemisphere, climate, cultivation conditions, life
stage, preparation, and observation time. Retain the ambiguity when a source states
"Summer" without identifying a hemisphere or location. Geographic distribution records
distinguish native, introduced, naturalised, invasive, cultivated, and unknown status.

Texts contain `content`, `language`, and `format`. Language tags use hyphens and allow
three-letter languages, regional and script subtags, and `und` for an unknown language.
The syntax check accepts practical language tags. It does not check an external language
registry. Text formats distinguish plain text, Markdown, HTML, and wikitext. Keep original
citation markers and source formatting in imported text. Renderers must interpret the
declared format appropriately.

Accepted taxonomic names, synonyms, and complete hierarchies are independently attributed
claims. An `according_to` target can identify a particular taxonomic treatment. Optional
name parts, author strings, and hybrid parents retain more detailed name information.
When a source provides a registry identifier as evidence for a name, point the statement's
provenance at the source field containing it. An editorial selection can choose the treatment
used for display.

## Cultivation and harvest timing

Use `cultivation[].value.calendar` for a single `sowing`, `planting` or
`transplanting` event. Use `harvest[].value.timing` for a source's harvest dates,
such as the months when a crop can be harvested. Both combine a claim `kind`
(`reported`, `recommendation` or `observation`) and a `timing` value. The latter
reuses the phenology timing forms and adds a `relative` form with a named
`relative_to` event and signed `offset`. Use separate statements for windows
that apply to different regions or conditions, such as spring asparagus
transplanting in Kentucky zones 6a and 7a.

Use `propagation[].value.sowing_depth` for an `absolute` `depth` in length
units or a `relative` `factor` in `ratio` units with `relative_to: "seed_diameter"`.
For example, a factor of three places seed at three times its diameter. Preserve
unresolved source codes and prose instructions in the original records.

Use `harvest[].value.opening` for the start of harvest, such as three months
after flowering. Use `harvest[].value.window` for how long harvest can continue
after opening. Both properties can share one statement when the source links them.

Each harvest window has one of two forms.

| Form | Seedtime mapping | Meaning |
| --- | --- | --- |
| `{"kind":"duration","duration":{"value":14,"unit":"day"}}` | `harvest_window_days: 14` | Harvest can continue for 14 days once the window opens. Durations can also be expressed as ranges, in days, weeks, or months. |
| `{"kind":"until_event","event":"end_of_season"}` | `harvest_extend_to_end_of_season: true` | Harvest can continue until the end of the applicable growing season. |

Use the harvest statement's `context` for any location, season, or growing conditions
given by the source. When the source gives no location, leave it unset. A planner
resolves the endpoint using local growing conditions and the relevant season. First
frost defines that endpoint only when the source or the planning rules say so. Days to
maturity and frost-relative schedules in `cultivation` can help establish when the
window opens.

## Observed frequencies and durations

An observational calendar or harvest timing can include `frequency`. Use
`{ "kind": "grade", "grade": "peak", "scale": "Folia growing calendar frequency" }`
for a source's ordinal category. Use `{ "kind": "count", "count": 7, "sample_size": 8 }`
for a count within an established sample. Omit `sample_size` when the denominator
is unknown. Zero counts preserve an explicit reported zero. Use
`environment.observations.light` to attach a frequency to one observed exposure
category, with the original growing advice expressed in its own statement.

Use `germination_time_summary`, `days_to_maturity_summary` or
`transplant_time_summary` when the source gives statistics over a sample. A
summary can contain the observed extrema and mean in one unit, such as
`{ "unit": "day", "min": 3, "mean": 12, "max": 31, "sample_size": 279 }`.
State the duration basis when the source supplies it. Use `"unspecified"` for
a required maturity basis absent from the source. Keep inconsistent source
statistics in the payload and record the affected field under `unmapped`.

## Citations, rights, and media

Each citation has a globally namespaced ID plus its original source-record ID and local
`original_token`. An optional `scope` pointer identifies a local bibliography or section.
This preserves local numbering when records are merged. `status: unresolved` retains
unmatched tokens. A resolved citation carries available bibliographic text, a title,
identifiers, or a URI. `derived_from_citation_ids` records a resolution obtained through
another source's bibliography.

Statements attach `citation_ids` to the appropriate provenance entry. Imported inline
markers keep their original token and resolve through the originating record's bibliography
and scope. A text synthesized from several source records should use globally namespaced
citation markers and record its derivation, or explicitly retain the scope of each passage.

Rights can be declared on a dataset, record, statement, or media asset. A record inherits
its dataset's default when it has no explicit declaration. A statement inherits its source
record's declaration when there is one unambiguous source. Explicit narrower declarations
take precedence. Several sources with different rights require retaining their declarations
and recording the combined statement's rights as `mixed` or `unknown` until resolved.
Missing declarations remain unknown. A declared license requires its recorded name or
terms. Evidence pointers, creators, attribution URLs, and descriptions of modifications
are available at each applicable level.

Assets preserve their own source-record pointer, original ID or filename, available file
or remote URL, and attribution. Filename-only media records are valid even when the file
is unavailable. Derived assets can identify their inputs and changes. Entity `media`
statements link assets to plants or problems and can carry captions and roles. Collections
have source-backed membership statements. Independent problem entities retain descriptions
of identification, symptoms, prevention, transmission, and treatments.

## Validation boundary

Run `npm run check:v1` and `npm run test:v1` from the repository root. The validator
compiles the schema modules locally and streams JSONL entries into a temporary SQLite
database. It verifies file checksums and entry counts before checking unique IDs,
reference targets, inline source pointers, original values, numeric bounds, rating
bounds, year wrapping, exact-match ownership, editorial selections, and acyclic record,
citation, asset, and statement lineage.

External artifacts and checksums, cross-import immutability, taxonomic matching quality,
the correctness of botanical claims, and rights interpretation belong to the ingestion
and editorial systems. These schemas preserve the evidence those systems need. The
examples demonstrate the format and retain conflicting imported data for review.
