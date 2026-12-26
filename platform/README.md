# Workspace asset search

Implemented, locally tested; not deployed. Tracking: [VIS #65](https://github.com/frankxai/visual-intelligence/issues/65).

The creator's job is to recover the right existing visual reference, inspect its exact
version, and reuse it with its recorded provenance. GenCreator remains the public
product and MCP entry point. This module projects existing VIS records; it does not
replace the local library, the CreatorPack, or the platform identity registry.

## Run the complete local acceptance exercise

Use Node >=22.13 and the committed pnpm lockfile:

```sh
pnpm install --frozen-lockfile
pnpm test:catalog
```

This starts real loopback HTTP servers with generated test signing keys, creates
two existing-format VIS SQLite catalogs, initializes MCP, lists and calls tools,
retrieves a small measured PNG preview, and exercises denials. The Postgres migration
is executed in PGlite against synthetic platform tenants/roles. No production
database, R2 bucket or private creator collection is changed. Test tokens and keys
are temporary; nothing authenticates a real customer.

## Implemented tools

| Tool | Result |
| --- | --- |
| `search_assets` | Bounded metadata matches, brand/character/status/aspect filters, identities, coverage and timestamps |
| `get_asset` | Exact version or latest observed version, recorded rights/approval scope, bounded provenance |
| `get_asset_preview` | Existing local thumbnail/preview only, bound to the selected version and enrolled rendition root |
| `get_asset_sources` | Ready, unavailable and unconfigured sources, with recorded index coverage |

No tool changes rights, approves, publishes, scans, connects an account or changes a
workspace. Search is metadata/full text; semantic image similarity is not implemented.
Local legacy approval is explicitly asset-record scoped. Hosted approval is version
scoped and requires its recorded approver and timestamp. Neither is a new human approval.

## MCP tools

`mcp/vis-mcp-server.mjs` is the source of truth for the MCP surface. The table below is
generated from its `TOOLS` array and lists all 70 registered tools.
`tests/vis-mcp-doc-tools-parity.test.mjs` fails when a registered tool is missing here or a
name here is not registered, so this section cannot drift silently. `VIS_MCP_MODE=dynamic`
advertises a compact discovery surface, but every tool below stays callable.

<!-- mcp-tools:start -->
| Tool | What it does |
| --- | --- |
| `visual.character.resolve` | Resolve a character name or alias to an immutable identity ID with sha256 editions, positive references, rejected lineages, source locators, and missing or conflicting references |
| `visual.identity.resolve` | Resolve the exact owned master for a named use and channel |
| `library_search` | Search the watched library (declared roots only) |
| `library_get_asset` | One library asset: renditions, every file location, proposals, recent events, and the publish gate |
| `library_find_placements` | Where an asset is live (site, URL, repo path, commit), or what is live at a URL |
| `footage_find` | Find client photos and videos by plain words in German or English, with the consent state of each. Cannot set consent |
| `library_list_proposals` | Open (or all) proposals plus accept/dismiss history per rule |
| `library_ingest` | Plan, or with execute:true and VIS_ENABLE_WRITES=1, file new files under the declared library roots: hash, thumb, preview, ThumbHash, rights unknown |
| `library_propose` | Propose rank, set, tags, or rights for an asset |
| `library_decide_proposal` | Accept or dismiss a proposal |
| `get_asset_sources` | Inspect this workspace catalog coverage and index timestamps |
| `get_asset_preview` | Load one existing thumbnail or preview rendition for an exact asset version from this workspace source |
| `search_assets` | Search VIS assets by query, tag, mood, category, media type, or extracted color palette |
| `get_asset` | Get one asset with versions, locations, usage, prompts, publications, rights, and evals |
| `trace_asset` | Trace one asset across provenance, prompts, usage, locations, publications, and curation packet |
| `map_usage` | Map detected website/content usage for one asset or the whole index |
| `find_duplicates` | Find duplicate content groups by SHA-256 |
| `find_orphans` | Find indexed assets with no detected route/content usage |
| `find_similar_assets` | Find visually adjacent assets or review groups using local metadata heuristics until embedding providers are configured |
| `score_asset` | Score one asset for rights, approval, provenance, usage, and eval readiness |
| `score_collection` | Score a collection or recent asset sample for publication/NFT readiness |
| `create_curation_packet` | Create a Codex-ready packet with local path, visual URI, rights, provenance, and next action |
| `annotate_asset` | Dry-run or save local curation metadata: tags, notes, rating, color label, status, and collection |
| `bulk_annotate_assets` | Dry-run or save local curation metadata across multiple assets |
| `batch_rename_assets` | Dry-run or execute same-folder file renames from a template |
| `review_assets` | Dry-run or save rights and approval status across assets |
| `list_asset_action_recipes` | List VIS dry-run asset action recipes for designer inbox, music release inbox, provenance gaps, website/social candidates, NFT/Web3, orphans, duplicates, and similarity review |
| `run_asset_action_recipe` | Dry-run or apply a VIS asset action recipe |
| `list_derivative_presets` | List dry-run derivative/export presets for website, social, music release, NFT/Web3, and Cloudinary delivery |
| `plan_asset_derivatives` | Create a read-only derivative/export manifest for selected assets |
| `list_smart_collections` | List live VIS smart collections with counts, Eagle-style queue labels, and attached dry-run recipe handoffs |
| `evaluate_smart_collection` | Inspect one live VIS smart collection |
| `list_saved_searches` | List saved VIS smart-folder searches |
| `save_search` | Dry-run or save a VIS smart-folder search |
| `list_music_releases` | List VIS music release media packets while keeping Music IS canonical for release state |
| `create_music_release_packet` | Create a Codex-ready Music IS handoff packet for a release path, release id, or contained asset |
| `import_eagle_library` | Dry-run or import Eagle library metadata into VIS |
| `plan_creative_vault` | Plan the Google Drive/Starlight Creative Vault folder contract for two laptops, phones, Eagle, VIS, and Music IS |
| `init_creative_vault` | Dry-run or create Creative Vault folders and VIS manifest |
| `record_publication` | Dry-run or record where an asset was published |
| `record_generation_provenance` | Dry-run or record prompt/model/agent/skill provenance for a generated asset |
| `export_cloudinary_manifest` | Create a dry-run Cloudinary upload/DAM manifest |
| `export_nft_metadata_report` | Create a dry-run NFT metadata/readiness report |
| `plan_storage_upload` | Create a dry-run upload plan to Vercel Blob, Cloudflare R2, or IPFS |
| `route_asset_destination` | Determine optimal multi-cloud storage destination(s) for an asset based on brand and role |
| `get_storage_status` | Get multi-cloud storage sync status and breakdown across Vercel Blob, Cloudflare R2, and IPFS |
| `scan_gdrive_vault` | Read-only scan of a Google Drive Creative Vault mirror folder |
| `build_artifacts_curation_packet` | Build a deterministic Cloudflare Artifacts Git curation packet and zero-credential push plan for Starlight, Arcanea, or GenCreator |
| `list_placement_frames` | List canonical multi-brand placement frames (FrankX Hero, Arcanea Lore Card, GenCreator Product Box, Starlight OG Social, Music IS Cover) for the Placement Comparison Studio |
| `compare_asset_placements` | Evaluate and rank 1-6 candidate visual assets inside a brand placement frame with fit scores, mobile safe-crop diagnostics, publish-gate blockers, and Cloudflare Artifacts handoff commands |
| `record_curation_feedback` | Record human curation feedback, rating (1-5), defect tags, and approve/reject decision with atomic ledger synchronization |
| `undo_curation_feedback` | Revert the most recent curation feedback action on an asset |
| `drain_feedback_outbox` | Drain pending curation feedback events to the taste ledger (vis.config.json tasteLedgerPath, or VIS_TASTE_LEDGER) |
| `get_taste_directives` | Retrieve active taste doctrines, approved visual patterns, and defect tags to avoid before generating visuals |
| `dam_capabilities` | Inspect live VIS DAM capability matrix across edge transforms, structured metadata, upload presets, governance gates, and R2/Supabase layers |
| `dam_discover_tools` | Progressive tool discovery: filter VIS DAM tools by category or keyword without inflating LLM context |
| `dam_describe_tool` | Return full JSON inputSchema and gate requirements for one or more VIS DAM tools discovered via dam_discover_tools |
| `list_transform_presets` | List all 12 Cloudinary-parity edge transformation presets and DoS safety limits |
| `build_transform_url` | Parse/validate a Cloudinary-style transform spec, compute Cloudflare Images options and derived R2 cache key, and sign the URL when VIS_MEDIA_SIGNING_KEY is present |
| `build_responsive_delivery` | Generate a multi-format AVIF/WebP/JPEG responsive &lt;picture&gt; and srcset delivery manifest for a VIS asset |
| `list_structured_metadata_schemas` | List typed VIS structured metadata fields and conditional brand/character validation rules |
| `validate_structured_metadata` | Validate and normalize structured asset metadata against typed schemas and conditional rules before upload or DB save |
| `list_upload_presets` | List VIS R2 upload presets |
| `plan_r2_intake` | Dry-run content-addressed Cloudflare R2 upload planner for an intake file and metadata payload |
| `plan_derivative_purge` | Plan safe cache invalidation of derived/ R2 objects while strictly blocking DELETE on immutable masters/ and renditions/ |
| `get_character_canon_brief` | Build an agent-ready Character Canon &amp; Negative-Taste briefing combining approved masters, rejected drift examples, and estate taste doctrines |
| `vis_search` | Legacy alias for search_assets |
| `vis_report` | Legacy summary report alias |
| `vis_audit` | Legacy audit summary alias |
| `vis_suggest` | Legacy suggestion alias for a usage context |
| `vis_intelligence` | Legacy VIS intelligence summary alias |
<!-- mcp-tools:end -->

The table above is documentation only. Registration, schemas and read-only annotations live
in `mcp/vis-mcp-server.mjs`; the four catalog contract tools share their schemas with
`core/vis-catalog-access.mjs`.
## Platform path for each user

The gateway verifies the configured issuer's JWT signature, issuer, resource audience,
expiry, issue time and read scope. It resolves the subject through the existing
`principals`, active `tenant_memberships`, and active `tenants` tables on every request.
The tool arguments never contain a tenant, a database path, a credential or a provider
URL. A workspace header selects an existing membership; it cannot grant membership.
New users and teams use the same registry rather than inheriting the founder's catalog.

The hosted adapter discovers sources under the authorized tenant, then includes
`workspace_id` and `source_id` on each query. The migration requires the existing
canonical tenant table. Direct `anon` and `authenticated` table/view reads are denied;
the existing owning service uses its server-side database credential. RLS is enabled
with no permissive client policy. The service credential belongs only in the existing
secret manager/runtime environment, never the package, browser, config JSON or logs.

Apply `migrations/20261105_vis_catalog.sql` to an approved staging database only after
review. It preserves VIS `asset_id`/`version_id`, enforces tenant-qualified foreign keys,
and prevents changing version content in place. It has not been applied to production.
Catalog ingest/sync is a separate write capability; this slice does not populate rows.

## Deployable gateway configuration

`VIS_GATEWAY_CONFIG` names an operator-private JSON file. It contains an `auth` object
with concrete, verified HTTPS `issuer`, `resource` and `jwksUrl` values. It may contain
one `platform` object: the existing Supabase origin, configured `identityProvider`, and
`serviceKeyEnv` naming the already-provisioned server environment variable. Do not put
its value in JSON. Verify the issuer's OAuth/resource-audience flow; a standard login
token for a different audience is intentionally rejected.

For a bounded local beta instead, enroll `workspaces` with an `id`, a list of verified
issuer `subjects`, and `sources` containing `id`, absolute operator `indexPath`, and
absolute `renditionsDir`. These are private operator paths, never tool inputs. Missing
source paths mean not configured; there is no default owner catalog. The CLI re-reads
local memberships per request for revocation; change source enrollment through restart.

```sh
VIS_GATEWAY_CONFIG=/path/to/private-config.json pnpm catalog:serve
```

It binds loopback by default. For a hosted deployment use the existing reviewed ingress,
TLS/client-auth, issuer and secret manager; do not expose a laptop port directly. The
gateway supplies protected-resource metadata and two negotiated MCP protocol versions
(`2025-11-25`, `2025-06-18`), bounded bodies/previews, origin checks and per-principal
rate limits. Distributed abuse controls and actual issuer revocation/rotation behavior
still require staging verification. No OAuth issuer is created by this source.

## GenCreator integration

Inspection of `frankxai/gencreator.ai` confirmed an existing `app/api/mcp/route.ts`,
`requireManagedContext` in `lib/api/managed.ts`, and managed tool registry. Preserve
those as the customer entry point. A server-side integration can construct this catalog
access object after `requireManagedContext`, bind `actorId`/`workspaceId` and its verified
read scope, and dispatch these four tools through that existing endpoint. Keep private
results out of public MCP cache scopes. This PR does not change or deploy that private repo.

The platform tenant registry and GenCreator's current private-alpha actor/workspace
model must be mapped explicitly before production. Do not equate arbitrary actor IDs
with canonical tenant UUIDs. The unavailable generated `registry/projections/AGENT_BRIEF.md`
was not substituted with invented policy; the accepted media-fabric-v3 decision remains
the retrieved storage authority.

## Known release boundaries

Supabase metadata/membership has adapter tests plus executed schema checks; live
Supabase/JWKS/OAuth calls have not been exercised. Hosted R2 previews are deliberately
unavailable until an authorized rendition resolver is enrolled. Existing local
previews are exercised. Library and Cloudinary connections are not silently imported
or mirrored. No background ingestion, billing, analytics collection or publication is
installed. See [public release preparation](release/PUBLIC_RELEASE.md).

## Scoped identity reviews

The optional placement ledger and human review migrations follow the base VIS catalog in this order.

1. `20261105_vis_catalog.sql`
2. `20261118_vis_identity_decisions.sql`
3. `20261118_vis_human_review.sql`

Stage them in an isolated project first. The catalog uses existing platform tenants, principals and memberships. An operator enrolls exact parent and derivative versions, identity tags, brand, object keys and rights evidence as an initial placement decision. Reviewers may supersede only an existing scope. An archived decision requires explicit recovery. Revoked grants require independent enrollment with new rights evidence. Changes to canonical identity require the estate's separately signed procedure.

On the loopback VIS operator host configure `VIS_REVIEW_PROJECT_URL` as the exact project origin and `VIS_REVIEW_PUBLISHABLE_KEY` as the public key. At `/identity-decisions` an enrolled owner or admin uses a short-lived, MFA-verified Supabase user session. Credentials travel directly from the browser to the configured project's RPC endpoints. The service role, anonymous client and unaffiliated subjects cannot write decisions. The review page binds the selected placement to both file digests before enabling approval or recovery. Reread decisions before every downstream use. No production schema or grant is installed by opening the review page.

To roll back, remove the reviewer configuration and revoke EXECUTE on the two human RPCs from authenticated. Disable the downstream binding before reverting code. Preserve the append-only ledger. A review decision does not authorize deletion or public distribution.

For original-versus-rendered regression, supply the independently retrieved original and a request JSON with its pinned digest and version to `node scripts/check-identity-preview.mjs <loopback-origin> <request.json> <original-file>`. The check exercises the actual review endpoint, compares dimensions and channel values, and fails when the authority or source is missing. Keep private folios outside the public test tree.
