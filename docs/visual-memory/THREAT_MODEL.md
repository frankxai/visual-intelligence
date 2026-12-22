# Threat model: private reference transfer

Reviewed 2026-12-07, updated 2026-12-22. Scope: an agent resolving approved references and moving them to a generation provider, plus the existing systems it touches. "Verified" means read in source at the cited line or exercised by a test in this PR. Findings in code owned by another lane are reported here and not patched. Line numbers refer to the revisions named in the last section.

Assets: private reference bytes, consent and rights records, provider credentials and credits, approval state, the user's likeness and third parties' likenesses.
Actors: the authorized user, an agent acting for them (possibly reading attacker-controlled text), another tenant, a network observer, a provider.

## Findings

| ID | Threat | Where | Evidence | Severity | In this PR |
|---|---|---|---|---|---|
| T1 | One global bearer guards every DAM route. No per-actor or per-tenant authorization. Tenant isolation exists only as a `brand` string the proxy sets. | `starlight-dam/src/index.ts:91`; proxy `app/api/studio/dam/route.ts:90,119,126,204` (gencreator.ai PR #425, head 1d8e02f) | Read | High | Broker binds grants to actor and workspace. DAM and proxy not changed. |
| T2 | Rights acknowledgement is a boolean the calling agent sets. `dam_publish` publishes `rights=unknown` when `acknowledgeRights` is true. | `starlight-dam/src/mcp.ts:289-303`; `src/assets.ts:224-255` | Read | High | Broker never exposes or passes it. |
| T3 | Rights laundering by default. Member ingest defaults `rights` to `owned` while the DAM's own default is `unknown`. | PR #425 `lib/media/dam-client.ts:107` vs `:33`; forwarded at `route.ts:207` | Read | High | Not patched (other lane). Output policy here is always `unknown`. |
| T4 | `published` maps to `approvalState: 'verified'` with no rights check. Combined with T2 an unknown-rights asset displays as verified. | PR #425 `dam-client.ts:170-175` | Read | Medium-high | Not patched. |
| T5 | Signed origin URL is a multi-use bearer for up to 24 hours. Signature covers asset id and expiry only, so it is not bound to actor, purpose or provider. | `starlight-dam/src/auth.ts:60-62`; `src/core.ts:11`; `src/mcp.ts:268-279`; `src/assets.ts:201-205` | Read | High | Broker never mints or returns one. Grants are 60 s default, single-use, bound. |
| T6 | Provider upload URLs carry a 24-hour token in the query string. Printing or logging one leaks upload rights to that object. | Higgsfield presigned PUT (observed in the live run) | Exercised | Medium | Keep URLs in process, redact in logs. No URL appears in this PR. |
| T7 | Prompt injection through titles, tags and notes. | Any metadata shown to a model | Tests | Medium | Quote and quarantine in `summarizeAssetForModel`. Provider prompt never includes metadata. The detector is a tripwire. Residual risk is the model being persuaded; authority limits contain it. |
| T7a | Tripwire bypasses: zero-width, joining and filler characters, Unicode tag payloads, homoglyphs, URL reassembly through `<`. | `flagInstructionShaped`, `sanitizeUntrustedText` first version | Found by this PR's tests and the independent review, fixed | Medium | Fixed: every format character deleted, tag characters flagged, common lookalikes folded, mixed-script words flagged, markup stripped before URL redaction. Residual: leetspeak, spacing, other languages, paraphrase. |
| T7b | Stateful regex: a global regex reused with `.test()` skips matches on later calls. | `buildProviderPrompt` first version | Found in review, fixed | Low-medium | Fixed with a non-global regex. Test calls the guard repeatedly. |
| T7c | Intent authorship cannot be proven: text pasted from asset metadata into the user's intent passes the guard. | `buildProviderPrompt` | Independent review | Medium | Documented. The caller must pass the user's own message. Authority limits contain the rest. |
| T8 | Exfiltration by outbound webhook. An agent holding the DAM bearer can register a webhook to any URL. | `starlight-dam/src/mcp.ts:350` | Read | Medium-high | Not exposed through the broker. Fix listed. |
| T9 | Extra public hostname. `workers_dev: true` leaves a `workers.dev` route beside the zone route. | `starlight-dam/wrangler.jsonc:14` | Read | Medium | Not changed. |
| T10 | Ingest fetches member-supplied URLs server-side, follows redirects, http and https only, no host policy. Content type and size are capped. | `starlight-dam/src/ingest.ts:193-199` | Read | Medium-low (Workers cannot reach private networks) | Not changed. |
| T11 | The deployed `vis-media` Worker predates the repo. Worker modified 2026-10-29; last repo change 2026-11-28 (#95). Behavior parity unknown. | Cloudflare Workers list; `git log` | Observed | Medium | Not changed. Production deploy is human-gated. |
| T12 | Two registries (VIS and `starlight-dam` with D1 and Vectorize). Rights and approval can diverge. | Architecture | Read | High (structural) | ADR D1. Needs a maintainer ruling. |
| T13 | Lineage is a single `parent`. Multi-reference generation cannot be reconstructed. | VIS schemas | Read | Medium | `vis.derivative-edge.v1` added. |
| T14 | Provider policy on recognizable people and minors (Gemini restricts; Higgsfield requires consent for likeness; EEA limits on minors). | Provider terms as captured in `PROVIDERS` | Documented, not exercised | High if violated | Eligibility requires a confirmer, a not-a-minor answer and, for restricted providers, an acknowledgement. Unit-tested only. |
| T15 | Grant replay across instances. | Grant stores | Tests | Medium | SQLite store is atomic across processes on one host. More than one host still needs a shared store. |
| T16 | Double charge on retry or on two resumed workers. | Job loop | Tests | Medium | `submitOnce` takes an atomic claim; `nextJobAction` reconciles on any sign of an attempt. A caller that skips both is unprotected. |
| T17 | Corrupted or substituted bytes reach the provider. | Transfer | Tests | Medium | `transferWithGrant` takes digest and size from the signed grant and sends nothing until they match. |
| T18 | A local plaintext copy of the reference persists in the agent container's tool-results directory. | Claude Code route A | Observed | Low | Container is ephemeral. Delete after the job in any persistent environment. |
| T19 | Third-party likeness in a source folder (messaging-app photos). | Drive contents | Observed | High if used | Not read or used. Consent intake needed before any photograph runs. |
| T20 | Egress allowlist widened to reach providers. | Agent proxy | Observed | Low | Two provider hosts were added to the Default environment with approval. Revert when the broker's route C replaces route A. |
| T21 | A consent sidecar committed to the public repository would publish a person's name and consent. | `data/consent/` | Found while hardening, tested | High if it happened | Added to `.gitignore`; a test fails if that rule is removed. A sidecar placed elsewhere inside the repo is not protected. |
| T22 | Revocation depends on the review ledger. Someone who can write the SQLite file can drop its triggers and remove a `revoke_rights` receipt, which revives the earlier signed approval. | `core/vis-review.mjs` | Read | Medium | Not changed. Deleting or editing the sidecar is an independent kill switch. Keep the database on the owner's account. |
| T23 | The low-level `streamVerifiedTransfer` and `consumeReferenceGrant` can be wired without the authorising path. | Broker API | Independent review | Medium | Documented in code and ADR D6. Wiring review must require `transferWithGrant` and `submitOnce`. |

## Defects found by independent review and fixed in this PR

Two rounds by fresh-context reviewers, 16 findings each.

| Area | Round one, on the first version | Round two, on the rewrite |
|---|---|---|
| Eligibility | Caller could choose a purpose that skipped likeness rules; minor check failed open; deny-lists; prototype keys as providers; wildcard; loose expiry | Revoked, deleted and rejected assets stayed eligible; a minor marker was ignored when the asset claimed to show nobody; impossible dates accepted |
| Grants | Binding barely compared; hand-made verdicts; revocation ignored | A "reference" grant could send the master; a truthy store miss allowed replay; not bound to the asset id |
| Transfer | Wrong bytes reached the sink first; limits skippable; digest leaked in errors | `null` switched off verification; transfer not tied to a grant; adapter errors could carry signed URLs |
| Jobs | Ambiguous submit retried; unstable job key | Unnamed or renamed stages retried; numeric job ids ignored; two workers could both pay; revocation after upload did not stop the spend |
| Metadata | Invisible characters; reassembled links; unvalidated handles | Schemeless and prefixed links and credentials passed; second tag not scanned; flagged text still quoted; slow or crashing inputs |
| Record and plan | Validator weaker than its schema; shared mutable table | Unenforced schema keywords loaded silently; model and type had defaults |

## Trust boundaries the design enforces

1. Agent to vault: handles only. The agent cannot read bytes, URLs, consent internals or rights fields it could write.
2. Vault to provider: on the authorising path bytes leave only through `transferWithGrant`, with a grant bound to one actor, asset, file, provider, purpose and job.
3. Provider to vault: results enter as candidates with `rights unknown`, `approval candidate`, `publishable false`. Promotion is a separate human act.
4. Money: this code stops one job being submitted twice. It has no quote or cap logic and adds no spend path; caps remain an operator rule until F11.

## Not covered

Provider-side retention and training terms, live R2 permissions, Supabase row-level security (migrations are unapplied), network-level controls outside the agent proxy, and any provider path that was not run.

## Revisions reviewed

- visual-intelligence `main` at `8526d1a` plus this branch.
- starlight-dam `main` at `6852ff2`.
- gencreator.ai PR #425, head `1d8e02f4e911acf4633813d612038e3abe99154f` (open, `agent/antigravity/gencreator-unified-os-v3`).
