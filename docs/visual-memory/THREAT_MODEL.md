# Threat model: private reference transfer

Reviewed 2026-12-07. Scope: an agent resolving approved references and moving them to a generation provider, plus the existing systems it touches. "Verified" means read in source at the cited line or exercised by a test in this PR. Findings in code owned by another lane are reported here and not patched. Line numbers refer to the revisions named in the last section.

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
| T15 | Grant replay across instances. The memory store only protects one process, and its first version evicted entries on the wrong clock (found by this PR's test). | `createMemoryGrantStore` | Tests | Medium | Store now takes the caller's clock and keeps entries ten minutes past expiry. An atomic store is still a listed fix. |
| T16 | Double charge on retry. A timeout after submit looks like failure. | Job loop | Tests | Medium | `nextJobAction` reconciles and never resubmits on ambiguity. |
| T17 | Corrupted or substituted bytes reach the provider. | Transfer | Tests | Medium | Hash and size verified before confirm. |
| T18 | A local plaintext copy of the reference persists in the agent container's tool-results directory. | Claude Code route A | Observed | Low | Container is ephemeral. Delete after the job in any persistent environment. |
| T19 | Third-party likeness in a source folder (messaging-app photos). | Drive contents | Observed | High if used | Not read or used. Consent intake needed before any photograph runs. |
| T20 | Egress allowlist widened to reach providers. | Agent proxy | Observed | Low | Two provider hosts were added to the Default environment with approval. Revert when the broker's route C replaces route A. |

## Defects found by independent review and fixed in this PR

An independent reviewer (fresh context, diff only) reported 16 findings against the first version of the broker. Each is fixed and has a regression test.

| Area | What was wrong | Now |
|---|---|---|
| Eligibility | Likeness rules applied only if the caller chose `person_likeness`; the minor check passed for any value except `true`; deny-lists missed case and type variants; prototype keys passed as providers; `*` wildcard; loose expiry parsing; `revoked_at: 0` meant not revoked | Allow-lists only. The asset's `depicts_person` decides. Literal `false` required. Strict ISO date with zone. Own-property provider check. No wildcard. Any non-null `revoked_at` revokes. |
| Grants | Binding compared only hash and provider on consume; `createReferenceGrant` trusted a hand-made verdict; consent expiry and revocation ignored after issue; signature accepted uppercase and trailing junk; extra `__proto__` key verified | Every bound field required and compared. Grant evaluates eligibility itself, expires with consent, and consume re-checks the current record. Exact shape and strict signature. |
| Transfer | Wrong bytes reached the sink before the hash check; string chunks and `NaN` limits skipped the size cap; a reused buffer could change verified bytes; the mismatch error returned the real digest | Verify-before-send by default. Only byte chunks, validated limits, copied chunks, `sink.abort()` in streaming mode, no digest in errors. |
| Jobs | A failed retryable record at the submit stage was retried; `'false'` string retried; job key ignored nested key order, version and rendition, and conflated `NaN` with `null` | Any attempt without a provider id is reconciled. Strict booleans. Write-ahead `submitting` precondition. Recursive canonical key that refuses non-JSON values. |
| Metadata | Tag characters and several joiners survived; `ht<tps://` reassembled into a link; `review_state` returned raw; handles unvalidated; per-model reference limits unused | See T7a. Handles must be `ref:<16 hex>`, unique and within the model limit. `review_state` limited to a safe token. |
| Derivative record | Runtime validator accepted 57,845 of 200,000 mutations the schema rejects; the builder could emit schema-invalid records | Validator is driven by the schema file. 0 such inputs now. Builder refuses garbage. |
| Plan | `egress` array aliased the shared provider table; inline limit ignored base64 inflation | Deep-frozen table, copied arrays, 4/3 inflation counted. |

## Trust boundaries the design enforces

1. Agent to vault: handles only. The agent cannot read bytes, URLs, consent internals or rights fields it could write.
2. Vault to provider: bytes leave only through a verified stream, with a grant bound to one actor, asset, provider, purpose and job.
3. Provider to vault: results enter as candidates with `rights unknown`, `approval candidate`, `publishable false`. Promotion is a separate human act.
4. Money: quote before spend, cap per job and per day, escalate above cap. This PR adds no spend path.

## Not covered

Provider-side retention and training terms, live R2 permissions, Supabase row-level security (migrations are unapplied), network-level controls outside the agent proxy, and any provider path that was not run.

## Revisions reviewed

- visual-intelligence `main` at `e27fa0c` plus this branch.
- starlight-dam `main` at `6852ff2`.
- gencreator.ai PR #425, head `1d8e02f4e911acf4633813d612038e3abe99154f` (open, `agent/antigravity/gencreator-unified-os-v3`).
