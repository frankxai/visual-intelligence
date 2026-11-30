# Media catalogue decision packet: D1 exception or move to Supabase

Author: Claude (Sonnet 5.5), for Frank. Date: 2026-12-01. Status: decision requested, nothing applied.
Read-only inputs: agentic-ops `registry/architecture_decisions.yaml` at origin/main, `starlight-dam` working tree (HEAD b08d7c0), `visual-intelligence` origin/main, one `GET /health`, one read-only D1 count query, one Supabase table listing supplied by the caller.

## The decision you must make

Where does the media asset catalogue (metadata, rights, provenance, approval state) live?

- A. Grant a fabric v3 exception and keep Cloudflare D1 as the catalogue.
- B. Move the DAM catalogue to Supabase Postgres. R2 bytes and the Worker stay.
- C. Split: Postgres owns writes, D1 is a read cache. Only if a measurement in B shows the Worker needs it.

Recommendation: B, with C held in reserve behind one latency measurement. Reasons and the strongest counter-argument are in the last section.

## What the ruling says

`architecture_media_fabric_v3` is accepted, ruled 2026-10-22 (`architecture_decisions.yaml` lines 157-160). It names R2 the canonical binary lake and says "Supabase/Postgres owns asset metadata, rights, provenance and approval state" (lines 162-169; `preferred.asset_metadata_and_approvals: supabase_postgres`, line 174). Exceptions require four things (lines 184-188): a measured cost, capability, residency or delivery need; a named owner; a migration and rollback plan; a duplicate storage and lifecycle policy. The invariant `every_asset_has_rights_provenance_checksum_accessibility_and_takedown_metadata` (line 179) binds either way.

## What exists today

| Fact | Evidence |
|---|---|
| DAM is live: `ok: true, degraded: true, images: false, vectorize: true, queue: true, engine: "stored"` | `GET https://media.starlightintelligence.ai/health`, 2026-12-01 |
| D1 `starlight-dam-db` holds 122 assets, 0 tags, 19 events, 0 alt locations, 311,296 bytes | read-only count query, 2026-12-01 |
| R2 holds about 780 objects across four media buckets under four key conventions, not yet indexed | `DECISION-2026-11-28.md` table "What exists" (780 objects, four conventions, "no index"); `ROADMAP.md` line 14 says backfill not done, yet D1 already holds 122 rows, so that line is stale |
| Catalogue schema: 7 tables plus FTS5 virtual table with 6 triggers | `schema/0001_init.sql`, `0002_fts.sql`, `0004`, `0005` |
| D1 access is confined to 5 files, 35 call sites (db.ts 25, adopt.ts 5, browse.ts 2, deliver.ts 2, keys.ts 1) | grep of `.prepare(` and `requireBinding(` in `src/` |
| Search is FTS5 `MATCH` plus Vectorize | `src/db.ts` line 380; `wrangler.jsonc` line 34 |
| Worker has no Supabase code or binding | grep `supabase` in `src/`, `docs/`, `ARCHITECTURE.md`: no hits; `wrangler.jsonc` lines 15-34 |
| DAM decision was made without reference to the fabric ruling: "D1 owns assets, variants, collections, tags, rights, triggers, events" | `DECISION-2026-11-28.md` section 1; Postgres considered only as Neon behind Vercel |
| Zero-spend design point: "Spend above the existing plan: 0 USD" | `docs/PRD.md` line 74 |
| D1 has no transactions; accepted because the DAM holds no money or approvals | `DECISION-2026-11-28.md` section 1; `ROADMAP.md` lines 42-44 |
| Supabase "Starlight Platform": tenants, entitlements, memory, budget tables, no media tables. "Arcanea": `media_catalog` 0 rows, `asset_metadata` 10 rows, `world_characters` 0 rows | caller's `list_tables` result today |
| Unapplied Postgres design: 5 migrations in `platform/migrations/`; the DAM layers one (243 lines) needs `public.tenants` and `vis_catalog_versions` from earlier unapplied files | `git show origin/main:platform/migrations/20261128_vis_dam_layers.sql`, lines 1-9, 11-35 |
| That design adds typed metadata, character links, derivative registry, upload presets with `rights_default = 'unknown'` locks, and an embeddings table | same file, lines 11-135 |
| The Supabase design assumes R2 plus the `vis-media` Worker and a Supabase control plane | `AGENTIC_DAM_BLUEPRINT_2026.md` lines 5, 19, 44-49 |

Two flags. The ruling's "approval state" is the part D1 handles worst: the DAM schema has `status` and `visibility` but no approval workflow, and `ROADMAP.md` phase 2 puts rights editing in a Payload admin on D1 (lines 35-36). The VIS Postgres schema already has human review and approval tables as separate migrations. Separately, the `Arcanea` project holds two media-shaped tables that nobody owns; they are a third catalogue and need a keep or drop call whichever option wins.

## Option A: exception, keep D1

| Requirement | Evidence or status |
|---|---|
| Measured need | Cost: Supabase plan cost for this workload is [OPEN]; measure by reading the plan tier of "Starlight Platform" and checking whether 122 rows, then about 900 rows, change it. D1 side: 311 KB today, free-tier fit not measured against D1 limits [OPEN: read current D1 free limits from Cloudflare docs and compare]. Capability: FTS5 plus Vectorize already working (`src/db.ts` line 380). Residency: none stated [OPEN, Frank to say if any asset has a residency rule]. Delivery: edge read latency D1 vs Postgres from the Worker is [OPEN]; measure p50 and p95 of `dam_search` and `dam_get` against both. Until one of these is measured, the first requirement is not met. |
| Named owner | [OPEN]. No owner is named in `DECISION-2026-11-28.md` (author line says the orchestrator "for Frank Riemer"). Frank names one. |
| Migration and rollback | Nothing to migrate. Rollback is moot. But the ruling still sits unmet: a later move costs more once phase 2 Payload (`@payloadcms/db-d1-sqlite`, `ROADMAP.md` lines 38-40) and the 780-object backfill are on D1. |
| Duplicate storage and lifecycle | Bytes in R2 only, single copy. Catalogue only in D1. Two other catalogues exist unowned: Arcanea `media_catalog`/`asset_metadata` and the unapplied VIS schema. Policy needed: retire or adopt each [OPEN]. |

What breaks: nothing today. What it costs later: the invariant of one owner of rights and approval is satisfied only if rights live in D1 and every other system reads them from there, which the Postgres-side VIS design (character canon, review ledger) does not.

## Option B: Supabase owns the catalogue

| Requirement | Evidence or status |
|---|---|
| Measured need | Not an exception, it is the ruling. The residual question is the one A also has: Worker-to-Postgres latency. [OPEN] measure from a Worker in the same region as the project; closes by timing 100 `select` round trips by `sha256` through Hyperdrive or PostgREST. Supabase cost for 122 to about 900 rows: [OPEN], same read of plan tier. |
| Named owner | [OPEN]; Frank names. Suggest the owner of `starlight-dam` since the Worker is the only writer. |
| Migration and rollback | Section below. Rollback is cheap while D1 is retained read-only and only 122 rows exist. |
| Duplicate storage and lifecycle | Bytes: R2 only, unchanged. Catalogue: Postgres is the single writer. D1 is frozen read-only after cutover, then dropped after 14 days with a SQL dump archived in R2 `starlight-media-archive`. Arcanea `media_catalog` and `asset_metadata` are classified, then dropped or folded in [OPEN]. |

What breaks: a Worker outage coupling. Today a D1 binding is in-process; after B, `dam_search` depends on Supabase being up. Mitigation is C, below. The privacy guard in `src/transforms.ts` (`canTransform`) is unaffected, it reads a row, not a database.

## Option C: Postgres owns, D1 reads

Exact write ownership: Postgres is the only writer of every column. A Queue consumer (the `dam-events` queue already exists, `wrangler.jsonc` lines 27-32) projects `asset.created`, `asset.updated`, `asset.published` events into D1 `assets` and `assets_fts`. No Worker request path writes D1. D1 rows carry `source_version` and are rebuildable from Postgres by one script; D1 is a cache, not truth. Rights and visibility changes must be projected before delivery honours them, so `canTransform` reads Postgres for non-public assets and D1 only for `visibility = 'public'` hot reads. Cost: a second schema to keep in step and one lag window. Do not build C unless B's latency or availability measurement fails.

## Migration and rollback for B

Preconditions: Frank names the owner and the target project (assumed "Starlight Platform"). Run `pp preflight --workload build` before work. All steps through 6 are additive; none moves or deletes an R2 object.

1. Measure. From a deployed test Worker or local script, time 100 reads by primary key and 50 full-text queries against D1 and against Supabase for the same 122 rows. Record numbers in the PR. Gate: if Postgres p95 for `dam_search` exceeds the budget Frank sets (default proposal 300 ms, current PRD target 200 ms median, `PRD.md` line 73), build C instead.
2. Choose the schema. Default: port the live `starlight-dam` tables (`assets`, `tags`, `asset_tags`, `collections`, `transform_specs`, `triggers`, `events`, `asset_alt_locations`) into a new `dam` schema in Starlight Platform, with `tsvector` replacing FTS5 and a `workspace_id` FK to `public.tenants` for the isolation the VIS design wanted. The VIS tables (`vis_catalog_*`, character links, presets, review ledger) stay a second layer; link by `sha256`. Do not apply `20261128_vis_dam_layers.sql` as is: it depends on four unapplied migrations (header lines 1-5). [OPEN: Frank confirms one catalogue shape, not two.]
3. Apply the migration to a Supabase branch (`create_branch`), run advisors for RLS and `search_path`, then merge to the project. Worker uses a server-side secret by name only (`SUPABASE_SERVICE_KEY` via `wrangler secret`; value never in `wrangler.jsonc`, enforced by `config.test.mjs`).
4. Replace `src/db.ts`, and the call sites in `adopt.ts`, `browse.ts`, `deliver.ts`, `keys.ts`, behind the same exported functions so `mcp.ts` and routes do not change. Port the 81 tests to a Postgres fixture; do not weaken any assertion (`AGENTS.md`, non-negotiables). Gate: `npx tsc --noEmit`, `node --test tests/*.test.mjs`, `node scripts/build.mjs`.
5. Backfill: export 122 D1 rows with their ULIDs and sha256 unchanged; import to Postgres; compare counts and a checksum of `sha256 || id || visibility || rights`. Gate: zero diffs.
6. Dual-read shadow: deploy with Postgres as truth, log a diff counter of D1 vs Postgres on `dam_get` for 3 days. Writes go to Postgres only; D1 is read-only from the moment of cutover (the Worker no longer writes it).
7. Run the 780-object backfill (`ROADMAP.md` phase 1 gate) against Postgres, not D1. This is the reason to do B before the backfill.
8. Retire D1 after 14 days of clean diff: dump to R2 archive, then drop. Payload phase 2 re-targets Postgres (Payload has a Postgres adapter; not verified for this repo [OPEN]).

Rollback: until step 8, repoint the Worker data layer to D1 by redeploying the previous tag; D1 is intact and read-consistent because it stopped receiving writes at cutover and 122 rows are replayable from Postgres. After step 8, restore from the archived dump. Cost of rollback after step 7 is re-running the backfill against D1, not data loss, because R2 objects are never touched.

What breaks for live consumers: nothing by design. IDs (ULID), sha256, `/t/` transform URLs, `/health`, `/browse`, the dashboard and the ten `dam_*` MCP tools keep their contract. Risk points: first-request latency, FTS ranking differences (FTS5 bm25 vs `ts_rank`), `tools/list` unchanged. Which external sites call `/t/` today is [OPEN]; the PRD kill criterion 2 says none were measured to (`PRD.md` lines 86-87). Read Worker analytics for the last 14 days of `/t/` hosts before cutover.

## Recommendation

Choose B, and sequence it before the 780-object backfill. The accepted ruling already names Postgres as owner, an exception needs a measured need and none is measured, the catalogue is 122 rows and 311 KB so the move is cheapest now, and delaying locks phase 2 Payload to the D1 adapter and bakes four key conventions into the wrong store. Keep C ready: if the step 1 latency or the Worker's availability needs fail, project to D1 through the existing queue rather than granting a standing exception.

Strongest argument against: the DAM was designed to cost 0 USD and to keep a media outage separate from everything else (`PRD.md` line 74, `AGENTS.md` first paragraph). B puts a second provider on the hot path of every `dam_search`, which the decision record named the failure mode of cross-provider hops (`DECISION-2026-11-28.md` section 1), adds a rewrite of 35 call sites and 81 tests for a catalogue that works today, and moves ownership into a project that also holds tenants and budget tables. If Frank weighs shipping the backfill this week over fabric consistency, grant A for a fixed 60 days with the owner named and the latency measurement as the exit condition, and revisit.

## [OPEN] items

1. Named owner for the catalogue (A, B).
2. Worker-to-Postgres vs D1 latency, p50 and p95 (A, B, C).
3. Supabase plan cost at 122 to about 900 rows (A, B).
4. D1 free-tier headroom vs current volume (A).
5. Any residency rule on any asset (A).
6. One catalogue shape: `starlight-dam` tables vs the VIS Postgres design (B).
7. Fate of Arcanea `media_catalog` and `asset_metadata` (all options).
8. Which sites call `/t/` today (B).
9. Payload Postgres adapter fit for phase 2 (B).
