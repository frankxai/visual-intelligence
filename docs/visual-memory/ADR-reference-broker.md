# ADR: reference broker for private visual memory

Status: proposed. Written 2026-12-07, hardened 2026-12-22 after a second independent review. Nothing here is accepted policy until a maintainer merges it.
Scope: how an authorized agent turns "make a new scene with this person, character or artwork" into a provider generation without the user uploading anything, and how the result is registered for review.
Companion documents: [COMPATIBILITY_MATRIX](COMPATIBILITY_MATRIX.md), [THREAT_MODEL](THREAT_MODEL.md), [PRIORITIZED_FIXES](PRIORITIZED_FIXES.md), [VERIFICATION_RECEIPT](VERIFICATION_RECEIPT.md), [CONSENTED_PHOTO_RUNBOOK](CONSENTED_PHOTO_RUNBOOK.md).

## Problem

The user wants an agent to resolve approved references from existing memory, move the bytes to a generation provider, and register the output as a candidate. Today each generation starts with a manual upload. Three facts shape the design.

1. MCP has no tool-to-tool binary path. A tool returns `image` content, a `resource_link` or an embedded `resource` to the client. The next tool receives only what the model writes into its arguments. Bytes either pass through the model or bypass it in client-specific code.
2. Every provider ingests references differently (presigned PUT then confirm, GCS resumable PUT, multipart, inline base64 or a Files API). No single transport covers them.
3. The estate has two overlapping asset registries (VIS and `starlight-dam`) and a standing ruling that Supabase owns metadata, rights and approval while R2 owns canonical bytes. A third registry would make rights and approval drift worse.

## Decision

### D1. Extend VIS. Add no service.

VIS is the system of record for asset identity, rights, consent and approval. `starlight-dam` stays a delivery runtime for bytes and transforms and must not become a second source of rights or approval. Resolving the two-DAM question is a maintainer decision and is listed as open below. The new code is a policy module (`core/reference-broker.mjs`), a resolver over existing VIS records (`core/reference-resolver.mjs`) and a small schema engine, all of which run inside code we already operate (CLI, HTTP gateway, worker).

### D2. Agents hold handles, never bytes or URLs.

The model sees `ref:<first 16 hex of sha256>`, measured facts (dimensions, review state) and quoted metadata. It never receives a signed URL, a presigned upload URL or base64 for a private asset. `summarizeAssetForModel` is the only projection an agent gets. A title, tag or note that looks like an instruction, a link or a credential is withheld, not quoted.

### D3. One eligibility gate decides whether a reference may leave the vault.

`evaluateReferenceEligibility` fails closed, uses allow-lists only, and reports every failing reason. A reference leaves only if all of these hold: authenticated actor; tenant match; asset id, pinned version (never `latest`) and verified hash; review ledger state `candidate` (so revoked, quarantined and archived assets refuse); catalogue approval `candidate` or `approved` (so rejected assets refuse); a review decision of `selected-development` or `approved-for-scope`; rights status inside the VIS vocabulary and not `blocked`; a declared `depicts_person` boolean; and a consent record that is attributed, unexpired (strict, real calendar date with a zone), unrevoked, scoped to `provider_reference` and listing the exact provider name. A missing field refuses. The asset, not the caller, decides whether likeness rules apply: if it depicts a person, or the purpose is `person_likeness`, the record also needs a named confirmer, a literal `subject_is_minor: false`, and for restricted providers an explicit provider-policy acknowledgement. Any other minor marker refuses even when the asset claims to show nobody. A foreign or missing asset returns the single reason `asset_unavailable`.

Consent is data and is never an argument an agent can set. `core/reference-resolver.mjs` builds the broker's input from VIS records:

- Approval is a signed `approve_use` receipt whose destination is `provider-reference:<provider>`. The stored signature is re-verified against the current review policy, a live clearance is required, and any later archive, delete, restore or revocation voids it. The resolved record is good for that provider only, even when the sidecar lists more. An approval signed for one campaign is refused, because nothing downstream carries a campaign yet.
- Consent is a sidecar (`vis.reference-consent.v1`) named by that decision's `consentRef` as `consent:<id>#sha256:<digest>`. The signature therefore pins its exact bytes. Editing it voids the approval. This uses the pointer the intake and review schemas already carry, so there is no second consent store.

Publication clearances and reference grants stay separate actions: one gates a destination, the other a transfer to a provider. In the resolver path rights must be `owned`, `generated-owned` or `licensed`, because `approve_use` already requires that.

### D4. Renditions by default.

What leaves is the reference rendition when the record has one. The master leaves only when consent says `allow_master: true`. The resolver offers the library's preview rendition only if the consent lists that file's digest, so nothing unsigned can become the thing that is sent. The grant binds the digest, size and type of exactly that file.

### D5. Short, single-use, bound grants that re-check consent.

`createReferenceGrant` runs the eligibility gate itself; a caller cannot pass in a verdict. It signs an HMAC over actor, workspace, asset id, asset hash, version, rendition, content digest, size, type, provider, purpose and job key. The default lifetime is 60 seconds, the cap is 300, and the grant never outlives its consent. `consumeReferenceGrant` requires every identity field and the current catalogue record, checks the exact shape and signature, re-runs eligibility so a later revocation is honoured, and then consumes the id. Only a literal `true` from the store counts as first use. `createSqliteGrantStore` is atomic across processes on one host; more than one host needs a shared store with the same contract.

### D6. Verified transfer: nothing is sent until the bytes match.

`transferWithGrant` is the authorising path. It consumes the grant, takes the digest, size and provider from it, opens the source only afterwards, and streams through `streamVerifiedTransfer`. That function copies each chunk and by default holds the object (up to 32 MiB) until digest and size match, then writes it. `verifyBeforeSend: false` requires `sink.abort`. Source and sink errors are replaced with `transfer_failed`, because adapter messages often carry signed URLs. `streamVerifiedTransfer` and `consumeReferenceGrant` stay exported as primitives; on their own they enforce less, and callers must not use them as the authorisation.

### D7. The provider prompt is the authenticated user's intent only.

`buildProviderPrompt` requires a provider and a listed model, so the reference limit is the real one. It rejects links with or without a scheme, `data:` and `mailto:`, credential-shaped strings, long hex digests, quoted-metadata markers and hidden characters. Handles must match `ref:<16 hex>` and be unique. Asset metadata is never concatenated. The module cannot tell whether an agent pasted metadata into the intent, so the caller must pass the user's own message. `flagInstructionShaped` is a tripwire for the model-facing summary, not a security boundary: it misses leetspeak, character spacing, other languages and paraphrase. The boundary is authority: no text an agent reads can change rights, approvals, grants or webhooks, because those are not exposed as agent tools in the broker path.

### D8. One claimed submission per job, never resubmitted on ambiguity.

`deriveJobKey` hashes actor, provider, model, prompt, the references in order (including the digest of the bytes to be sent) and canonicalised parameters. `nextJobAction` polls or reconciles any record with a provider job id of any type or any attempt marker, and retries only stages that cannot spend (`transfer_references`, `fetch_and_verify`, `register_candidate`). `submitOnce` is the path to a paid call: it re-checks every reference against the record read now, requires the bytes approved now to be the bytes the transfer receipts show were uploaded, applies the prompt guard and the model's reference limit, recomputes the job key, requires it to match the job record, takes an atomic claim and only then calls the provider. A claim is never released, so a failed call is reconciled by hand or by provider lookup. `createSqliteSubmissionClaims` holds this across processes on one host. Code that calls a provider directly, without `submitOnce`, gets none of this.

This prevents paying twice for one job. It does not quote or cap spend; that belongs to the wiring work (F11).

### D9. Results are candidates with a derivative edge.

Each output is recorded with `vis.derivative-edge.v1` ([schema](../../schemas/vis-derivative-edge.v1.json)); the runtime validator is driven by that file, and a schema keyword it cannot enforce fails at load: child hash, one to sixteen distinct parents with version and grant id, generation facts (provider from a fixed list, model, provider job id, job key, prompt hash, cost), and a status forced to `rights_status: unknown`, `approval_status: candidate`, `publishable: false`. Nothing in the record can promote itself. Approval stays with the existing human gate. Archive writes to R2 stay behind the human gate in issue #41. The record checks the shape of a grant id, not that the grant existed. The existing single `parent` field cannot represent multi-reference generation, which is why a separate edge record is needed.

## Where the bytes move (the central finding)

| Route | How | Status | Constraint |
|---|---|---|---|
| A. Harness-persisted blob, local PUT | Drive connector returns the blob, Claude Code writes it to disk byte-exact, a shell step hashes it and PUTs to the provider's presigned URL | Verified live, one client | Claude Code only. Needs provider hosts on the egress allowlist. Not portable to ChatGPT or Codex. |
| B. Provider-side import from a URL | `media_import_url` or `openart_upload_import` fetches a URL we give it | Not run | The provider holds a URL for the transfer window. Acceptable only with a grant-bound, rendition-only, single-use URL of at most 60 seconds from `vis-media`. That route is proposed, not built. |
| C. Server-side broker | A gateway or worker holds the provider credential, streams from the vault, verifies, uploads, confirms | Proposed, mechanics unit-tested | Works for every agent client. Requires provider credentials server-side, so money rules apply: quote first, hard per-job and per-day caps, human approval above cap. |

Recommendation: ship route A behind the broker now for Higgsfield (the only provider path verified end to end), and build route C as the default. Treat route B as a fallback for providers that only accept URLs.

## Independent review

Two rounds, each by a fresh-context agent told to break the code.

1. First version: 16 findings (2 high, 9 medium, 5 low). The module was rewritten.
2. The rewrite: 16 more (2 high, 6 medium, 8 low), all reproduced from the reviewer's scripts before any change. The high ones: a signed `revoke_rights` left the asset eligible, and a "reference" grant could send the full master.

Each second-round finding has a `review N` regression test or a resolver test, except these, which are limits of a library and are stated instead: the low-level primitives remain callable (D6), a caller can bypass `submitOnce` (D8), intent authorship cannot be proven (D7), and the tripwire misses remain. Both of those reviewers share the maker's model provider, so Codex then reviewed the branch. Its findings on the resolver and the job identity are recorded in the [receipt](VERIFICATION_RECEIPT.md), claim 10.

## Rejected alternatives

- New media service or third registry. Duplicates identity and rights. No requirement here needs it.
- Long-lived or multi-use signed URLs handed to the agent. They leak into model context and logs and cannot be revoked per use (see T5).
- Base64 through the model. Costs tokens, truncates, and exposes the bytes to every layer that logs context.
- Google Drive or Google Photos as the DAM. Drive works as a binary source today. Google Photos has no agent-accessible API surface in this environment.
- Provider-by-provider adapters for every model. Higgsfield fronts several image models behind one reference ingestion, which collapses most of that work.

## Consequences

- A new generation path is one handle, one grant, one verified transfer and one candidate record. No upload step.
- The same code refuses the live experiment run on 2026-12-07, because no consent record existed for that asset. That experiment ran under the owner's explicit mission instruction; production runs would not (see receipt).
- Consent controls and the duplicate-submission guard move from prompt text to code and data. Spend quotes and caps do not exist in this code yet.
- The derivative-edge record needs a catalogue table or column. A database migration is a human-gated change and is not part of this PR.

## Open decisions (maintainer)

1. Two-DAM ruling: confirm VIS as the rights and approval authority and `starlight-dam` as delivery only.
2. Photograph consent intake: the format and checks now exist ([runbook](CONSENTED_PHOTO_RUNBOOK.md)). Where a consented photograph and its sidecar live, and who attests, is still open.
3. Issue #41 gate for R2 archive writes: unchanged by this ADR.
4. Hosted VIS MCP exposure of broker tools. Belongs to the lane that owns the MCP surface; this PR adds no MCP tools.
5. Provider credentials held server-side for route C, with caps.
