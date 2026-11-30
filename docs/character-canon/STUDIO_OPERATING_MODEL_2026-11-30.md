# Studio operating model: characters, assets, design and content

Author: Claude Opus 5.5 (Claude Code), 30 November 2026. Status: proposal for founder review.
Companion data: `cast-registry.v1.json` (71 characters) and `tests/cast-registry.test.mjs`.

## The decision this asks for

Run the estate like one design studio with one record per layer:

| Layer | One owner | Everything else is |
|---|---|---|
| Who a character is | `docs/character-canon/cast-registry.v1.json` in this repo, reviewed in git, once the founder accepts it | a projection (Figma, sites, Supabase rows) |
| Arcanea names and bonds | `arcanea-ai-app/.arcanea/lore/CANON_LOCKED.md` | read-only input to the registry |
| Bytes and delivery | `starlight-dam` (R2 + Worker + MCP), live at `media.starlightintelligence.ai`; where its catalogue lives (D1 today, Supabase per the 22 Oct ruling) awaits a founder ruling | a client of its API |
| Provenance, identity resolution, capture | VIS (this repo): resolver, sidecars, ChatGPT and Drive intake | the brain that writes into the DAM |
| Editorial picks per asset | `character-curation.v1.json` | input to placement |
| Visual tokens | `public/brand/identity.json` in starlightintelligence.ai, generated into `@starlight/materials` tokens | consumed, never retyped |
| Product user data | Supabase (Arcanea, Starlight Platform) | not a media catalogue |
| Working masters and review | Google Drive | archive, never the delivery path |
| Design exploration | Figma product kit and ChatGPT projects | sources until a row and a hash exist |

## What exists, measured 30 November 2026

| Surface | What is there | How measured |
|---|---|---|
| Drive "Starlight Character Atlas 2026-10-29" | 3 family boards (Noble Machines, Living Glasshouse, Prismatic Tide), 20 specialist originals, 20 V2 sheets for 10 characters | Drive listing |
| Drive living collective 2026-10-30 | 30 scenes, registry of 14 characters in 4 teams | `registry.json` read |
| Drive Character Bible 2026-10-29 | 20 specialists in 7 families, plan for 200 identities and 1,000 editions (plan, not assets) | document read |
| Drive Starlight house | Mini Frank likeness and core cast, Queen DNA v0.3 and three embodiment directions | file listing and image read |
| Drive orbital work | Living Orbital Star review PDF (25 Nov), orbital glass lens review archive (28 Nov) | Drive search |
| Figma product kit | 21 pages; 121 source cards in the original archive; 58 icons (page 17); material and funnel kit (page 18); 6 families with 24 states (page 19) | reconciliation doc of 27 Nov and spec of 16 Nov |
| VIS registry | 8,393 asset rows; 8 approved, 8,385 candidate; categories include arcanea 729, arcanea-guardians 86, arcanea-luminors 65, characters 55 | `data/visual-registry.json` |
| VIS source catalogue | 4,523 ChatGPT image files, 4,808 Drive image files, 65 R2 image objects enumerated (records, not unique images) | spec addendum of 16 Nov |
| starlight-dam | Worker live on both hostnames; health reports images off, vectorize on, queue on, degraded true | `GET /health` |
| Supabase Arcanea | 47 profiles; `world_characters` 0 rows; `media_catalog` 0; `asset_metadata` 10 | `list_tables` |
| Supabase Starlight Platform | tenants, entitlements, memory, budget tables; no media tables | `list_tables` |
| FrankX repo | 80 files in `public/images/mascot` (Omega, Axi, Ana Omega incl. thumbnails) | directory listing |
| Design code | `@starlight/materials` v0.1 merged (glass gate, paper, ink, OrbitalDial, agent-run kit, shadcn registry); `@starlight/ui` private in starlightintelligence.ai; First Light kit open as PR 359 | git and `gh` |

## Conflicts found

1. **Two DAMs were started on the same day (28 Nov).** VIS PR 95 added a Supabase plus R2 catalogue (`vis_catalog_*`, `vis_character_profiles`, a transform route in `vis-media`). `starlight-dam` built an R2 plus D1 catalogue and is the one that is live. The VIS migration `20261128_vis_dam_layers.sql` is not applied to either Supabase project. Recommendation: keep one DAM, with `starlight-dam` as the delivery runtime (R2, Worker, MCP) and the VIS transform and metadata code as the reference it was ported from. Where the catalogue lives is decided in `production/CATALOGUE_EXCEPTION_PACKET_2026-12-01.md`, which recommends moving it to Supabase, as the 22 Oct ruling requires, while D1 holds only 122 rows. The VIS DAM migration cannot be applied alone because it depends on four earlier unapplied migrations. Characters need no new table: a D1 tag of kind `character` named with the registry id, and a D1 collection per family.
2. **The live DAM contradicts an accepted founder ruling.** `architecture_media_fabric_v3` (agentic-ops registry, accepted 22 Oct, from Frank's multi-cloud ruling) says Supabase/Postgres owns asset metadata, rights, provenance and approval state. The DAM decision of 28 Nov put that catalogue in D1, and D1 is what runs. The ruling allows an exception only with a measured cost, capability or delivery need, a named owner, a migration and rollback plan, and a duplicate-storage policy. So the recommendation in conflict 1 is a proposal for Frank to rule on, not an amendment an agent can make. Either Frank grants the exception for D1, or the DAM moves its catalogue to Supabase and keeps R2 and the Worker. The Arcanea bible of August (Vercel Blob plus Supabase) is a third, older position.
3. **Brand visual DNA has a canon error.** `data/brand-visual-dna.json` lists Arcanea mascots as "10 Guardian avatars (Aiyami, Lumina, Nero, etc.)". Lumina and Nero are Academy Houses. The Guardians are Lyssandria, Leyla, Draconia, Maylinn, Alera, Lyria, Aiyami, Elara, Ino and Shinkami.
4. **Name collisions.** Lumina is a House and a 2025 Luminor. Sophia, Aegis and Lyra sit in both the Queen council and the Academy faculty. Brio and the requested Biro are unresolved.
5. **Approval is almost empty.** 8 of 8,393 VIS assets are approved and no character outside Mini Frank holds an approved identity. Nothing else may go public until the founder picks.
6. **Stale design doctrine.** Two 2025 Arcanea design docs in Drive prescribe purple gradients and an emotion-sensing button. They contradict the current anti-slop rules and should be marked retired so agents stop retrieving them.

## The character package

Every approved character must carry the same files, defined in `cast-registry.v1.json` under `character_package`: a canon card with identity DNA, a lossless master with its sha256, a six-view turnaround with material spheres, an expression sheet, a silhouette test at 128, 64 and 32 px, and a provenance sidecar. Five editions follow (role portrait, neutral avatar, habitat scene, working-action scene, material alternate). Every crop a site needs comes from the DAM's named transforms, never from re-prompting.

No character holds the full package yet. Ten specialists have V2 turnarounds; Mini Frank, the one approved identity, still lacks a turnaround, expression sheet and silhouette test. The other twenty specialists, the Queen and the Mini cast need turnarounds before they can be placed.

## Pipelines

```
capture   ChatGPT project, Codex gpt-image-2, Figma, Drive drop
   |      VIS intake writes the sidecar first (prompt, model, seed, harness), then hashes the bytes
identify  visual.character.resolve maps the image to a registry id or marks it unresolved
   |
canon     founder picks; the registry row moves to approved-identity and binds the sha256
   |
store     starlight-dam ingest: R2 masters/<sha256>, D1 row, tag character:<id>, collection <family>
   |
produce   editions and layouts from the master; content packages keep source id, character id, edition, Figma node, commit, destination
   |
review    a different provider scores against the Bible rubric (legibility 25, silhouette 20, material 20, family 15, emotion 10, crop and accessibility 10)
   |
place     sites, books, products and social pull named transforms; a placement is recorded only when a page serves the bytes
```

Where each automation runs:

- **Cloudflare Workflows** for the ingest and derivative chain: it sits next to R2 and D1 and retries per step. Its cost on the estate plan is not yet measured.
- **Workers AI** for the second-provider review panel and for tagging and captions, within the spend cap the founder set.
- **n8n** only where a human-facing SaaS step is needed (Slack approval cards, Drive watches). It does not own state.
- **Slack** receives one approval card per candidate: image, registry row and approve or reject buttons that write back through the DAM API. Approval stays human.
- **Managed or cloud agents** take the V2 turnaround backlog in batches, one family per run, inside the same ChatGPT project so the style holds.

## Supabase, used well

Supabase holds what users own and what money touches: profiles, worlds and `world_characters` that users create, entitlements, memory and budget ledgers, waitlists. Give it pgvector search over user creations and books. Keep the estate media catalogue out of it, because D1 answers agent queries at the edge without a second provider hop. When a product needs a canon character inside a user's world, it stores the registry id and pulls bytes from the DAM.

## Design system stack

`identity.json` produces tokens, the tokens feed `@starlight/materials` (glass, paper, ink, and next a cosmic set: jewel, asteroid stone, orbital glass), `@starlight/ui` composes product components, and each brand pack sets its family and palette. The character families map onto materials: Noble Machines into ivory and bronze surfaces, Prismatic Tide into opal glass, Living Glasshouse into ceramic and paper. Icons: Lucide as the baseline, Phosphor duotone for Arcanea, Tabler for dense dashboards, and an owned icon set drawn in the cast's materials.

## What we sell and what we keep

Sell, once each product passes its gate and a waitlist proves demand:

- The character and material system as a kit: `@starlight/materials` free and open, a pro material pack, the character package template and prompt packets for builders who want a cast of their own.
- The DAM's generation provenance as a product. The DAM's own landscape research of 30 November found no commercial DAM that keeps prompt, model, seed and harness as a typed, queryable record; that claim needs a fresh check before it goes on a public page.
- Character-led learning: the specialists as guides in Academy and AI Architect Academy courses.
- Books and art: Arcanea covers, chapter plates and character sheets in back matter.

Keep for ourselves: the registry, the resolver, the review panel and the content pipeline. They are the factory.

## Next actions

| # | Action | Owner | Gate |
|---|---|---|---|
| 1 | Pick 4 to 6 public faces (recommended: Noble Machines plus Luma and Moss) and the Queen direction | Frank | founder decision |
| 2 | Rule on the catalogue: grant a fabric v3 exception for D1, or move the DAM catalogue to Supabase | Frank, with the exception packet | founder ruling |
| 3 | Fix the Guardian list in `brand-visual-dna.json` | agent, VIS PR | review |
| 4 | Seed DAM tags and collections from this registry through the DAM API | agent | DAM write needs a human session flag |
| 5 | V2 turnarounds for the 20 remaining specialists, one family per batch | cloud agent in the ChatGPT project | founder picks first |
| 6 | Slack approval card plus Cloudflare Workflow for ingest | agent, staged and off | crons and webhooks stay off until Frank approves |
| 7 | Mark the two 2025 Arcanea design docs retired | Frank or agent with Drive edit | Drive write |
