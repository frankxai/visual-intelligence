# ADR: reference broker for private visual memory

Status: proposed. Output of the independent architecture review on 2026-12-07. Nothing here is accepted policy until a maintainer merges it.
Scope: how an authorized agent turns "make a new scene with this person, character or artwork" into a provider generation without the user uploading anything, and how the result is registered for review.
Companion documents: [COMPATIBILITY_MATRIX](COMPATIBILITY_MATRIX.md), [THREAT_MODEL](THREAT_MODEL.md), [PRIORITIZED_FIXES](PRIORITIZED_FIXES.md), [VERIFICATION_RECEIPT](VERIFICATION_RECEIPT.md).

## Problem

The user wants an agent to resolve approved references from existing memory, move the bytes to a generation provider, and register the output as a candidate. Today each generation starts with a manual upload. Three facts shape the design.

1. MCP has no tool-to-tool binary path. A tool returns `image` content, a `resource_link` or an embedded `resource` to the client. The next tool receives only what the model writes into its arguments. Bytes either pass through the model or bypass it in client-specific code.
2. Every provider ingests references differently (presigned PUT then confirm, GCS resumable PUT, multipart, inline base64 or a Files API). No single transport covers them.
3. The estate has two overlapping asset registries (VIS and `starlight-dam`) and a standing ruling that Supabase owns metadata, rights and approval while R2 owns canonical bytes. A third registry would make rights and approval drift worse.

## Decision

### D1. Extend VIS. Add no service.

VIS is the system of record for asset identity, rights, consent and approval. `starlight-dam` stays a delivery runtime for bytes and transforms and must not become a second source of rights or approval. Resolving the two-DAM question is a maintainer decision and is listed as open below. The new code is one module, `core/reference-broker.mjs`, that runs inside code we already operate (CLI, HTTP gateway, worker).

### D2. Agents hold handles, never bytes or URLs.

The model sees `ref:<first 16 hex of sha256>`, measured facts (dimensions, review state) and quoted metadata. It never receives a signed URL, a presigned upload URL or base64 for a private asset. `summarizeAssetForModel` is the only projection an agent gets.

### D3. One eligibility gate decides whether a reference may leave the vault.

`evaluateReferenceEligibility` fails closed, uses allow-lists only, and reports every failing reason. A reference leaves only if all of these hold: authenticated actor; tenant match; pinned version (never `latest`) and verified hash; a review decision of `selected-development` or `approved-for-scope`; rights status inside the VIS vocabulary and not `blocked`; a declared `depicts_person` boolean; and a consent record that is attributed, unexpired (strict ISO date with a zone), unrevoked, scoped to `provider_reference` and lists the exact provider name (there is no wildcard). The asset, not the caller, decides whether likeness rules apply: if it depicts a person, or the purpose is `person_likeness`, the record also needs a named confirmer, a literal `subject_is_minor: false`, and for restricted providers an explicit provider-policy acknowledgement. A foreign or missing asset returns the single reason `asset_unavailable`, so the result cannot be used to probe another tenant's records.

Consent is data and is never an argument an agent can set. It is the resolved target of the `consentRef` pointer that the intake and review schemas already carry (`schemas/vis-intake.v1.json`, `schemas/vis-review.v1.json`), so the broker adds no second consent store. Scope clearances in `core/vis-review.mjs` gate publication to a destination; a reference grant gates a transfer to a provider. They are different actions and stay separate. The resolver that reads a `consentRef` target into the broker's consent shape (scopes, providers, expiry, attribution) is not built yet (F13). Rights default to `unknown` and do not by themselves block reference use, because rights govern publication and consent governs transfer. These are separate questions.

### D4. Renditions by default.

A reference leaves as a derived rendition unless the consent record carries `allow_master: true`.

### D5. Short, single-use, bound grants that re-check consent.

`createReferenceGrant` takes the asset, actor, provider, purpose and job key, and runs the eligibility gate itself; a caller cannot pass in a verdict. It signs an HMAC over actor, workspace, asset hash, version, rendition, provider, purpose and job key. The default lifetime is 60 seconds, the cap is 300, and the grant never outlives the consent it rests on. `consumeReferenceGrant` requires the caller to name every bound field (hash, version, provider, purpose, job) and the current catalogue record of the asset. It checks the exact grant shape and a strict signature encoding, then expiry, actor and the expectation, then re-runs eligibility against the current record so consent revoked or expired after issue is honoured, and only then consumes the grant id. The in-memory store is for tests and single-process use and takes the caller's clock. Production needs an atomic store (Postgres row or Durable Object); that is a listed fix, not a done item.

### D6. Verified transfer: nothing is sent until the bytes match.

`streamVerifiedTransfer` accepts only byte chunks, copies each one, and by default holds the object (up to 32 MiB) until the SHA-256 and size match the catalogue, then writes it to the sink. A wrong or swapped object is therefore never uploaded, and a sink that reuses its buffer cannot change verified bytes. For objects too large to hold, `verifyBeforeSend: false` streams as it reads and calls `sink.abort()` on any failure; the caller must then not confirm. The provider "confirm" call happens only after success either way. The mismatch error does not return the digest it computed. Limits are validated integers.

### D7. The provider prompt is the authenticated user's intent only.

`buildProviderPrompt` rejects links of any scheme, quoted-metadata markers and hidden characters (every Unicode format character, variation selectors, fillers and tag characters; ordinary line breaks and tabs are allowed). Handles must match `ref:<16 hex>`, be unique, and respect the per-model reference limit. Asset metadata is never concatenated. The module cannot tell whether an agent pasted metadata into the intent, so the caller must pass the user's own message. `flagInstructionShaped` is a tripwire for the model-facing summary, not a security boundary: it deletes invisible characters, folds common Cyrillic and Greek lookalikes, flags mixed-script words, tag characters, role markers and chat-template tokens, and matches a short phrase list. It misses leetspeak, character spacing, other languages and paraphrase. The boundary is authority: no text an agent reads can change rights, approvals, grants or webhooks, because those are not exposed as agent tools in the broker path.

### D8. Jobs are idempotent and never resubmitted on ambiguity.

`deriveJobKey` hashes actor, provider, model, prompt, the sorted references (hash, version and rendition) and canonicalised parameters, and refuses values JSON would silently change. `nextJobAction` returns `reconcile_with_provider` for any record that shows an attempt without a provider job id, including a failed retryable record at the submit stage, and never `submit_generation` twice. Retry requires a literal `retryable: true`. The caller must persist state `submitting` before it calls the provider; `submit_generation` carries that precondition. A resubmission is a second charge.

### D9. Results are candidates with a derivative edge.

Each output is recorded with `vis.derivative-edge.v1` ([schema](../../schemas/vis-derivative-edge.v1.json)); the runtime validator is driven by that file, so the two cannot drift: child hash, one to sixteen distinct parents with version and grant id, generation facts (provider, model, provider job id, job key, prompt hash, cost), and a status forced to `rights_status: unknown`, `approval_status: candidate`, `publishable: false`. Nothing in the record can promote itself. Approval stays with the existing human gate. Archive writes to R2 stay behind the human gate in issue #41. The existing single `parent` field cannot represent multi-reference generation, which is why a separate edge record is needed.

## Where the bytes move (the central finding)

| Route | How | Status | Constraint |
|---|---|---|---|
| A. Harness-persisted blob, local PUT | Drive connector returns the blob, Claude Code writes it to disk byte-exact, a shell step hashes it and PUTs to the provider's presigned URL | Verified live, one client | Claude Code only. Needs provider hosts on the egress allowlist. Not portable to ChatGPT or Codex. |
| B. Provider-side import from a URL | `media_import_url` or `openart_upload_import` fetches a URL we give it | Not run | The provider holds a URL for the transfer window. Acceptable only with a grant-bound, rendition-only, single-use URL of at most 60 seconds from `vis-media`. That route is proposed, not built. |
| C. Server-side broker | A gateway or worker holds the provider credential, streams from the vault, verifies, uploads, confirms | Proposed, mechanics unit-tested | Works for every agent client. Requires provider credentials server-side, so money rules apply: quote first, hard per-job and per-day caps, human approval above cap. |

Recommendation: ship route A behind the broker now for Higgsfield (the only provider path verified end to end), and build route C as the default. Treat route B as a fallback for providers that only accept URLs.

## Independent review

A fresh-context reviewer attacked the first version of the module and reported 16 numbered findings: 2 high, 9 medium and 5 low. Nine representative findings were reproduced again independently before any change: likeness rules skippable by choosing another purpose, a minor check that failed open, grant binding not enforced on consume, a grant minted from a hand-made verdict, wrong bytes reaching the sink before verification, an ambiguous submit being retried, prototype-key providers, and tripwire and sanitiser bypasses. The rest rest on the reviewer's own runs. The module was rewritten to the design above and every finding has a regression test. A 200,000-case differential fuzz of the derivative validator against an independent schema evaluator found 0 inputs the runtime accepts and the schema rejects (57,845 before). It also found 3,366 inputs the runtime rejects and that evaluator accepts; each is a deliberate extra check (date format, maximum length, safe-integer limits, duplicate or self parents). Residual risk is listed in D7 and in the threat model.

## Rejected alternatives

- New media service or third registry. Duplicates identity and rights. No requirement here needs it.
- Long-lived or multi-use signed URLs handed to the agent. They leak into model context and logs and cannot be revoked per use (see T5).
- Base64 through the model. Costs tokens, truncates, and exposes the bytes to every layer that logs context.
- Google Drive or Google Photos as the DAM. Drive works as a binary source today. Google Photos has no agent-accessible API surface in this environment.
- Provider-by-provider adapters for every model. Higgsfield fronts several image models behind one reference ingestion, which collapses most of that work.

## Consequences

- A new generation path is one handle, one grant, one verified transfer and one candidate record. No upload step.
- The same code refuses the live experiment run on 2026-12-07, because no consent record existed for that asset. That experiment ran under the owner's explicit mission instruction; production runs would not (see receipt).
- Cost and consent controls move from prompt text to code and data.
- The derivative-edge record needs a catalogue table or column. A database migration is a human-gated change and is not part of this PR.

## Open decisions (maintainer)

1. Two-DAM ruling: confirm VIS as the rights and approval authority and `starlight-dam` as delivery only.
2. Photograph consent intake: where a consented person photograph and its consent sidecar live in Drive, and who attests it.
3. Issue #41 gate for R2 archive writes: unchanged by this ADR.
4. Hosted VIS MCP exposure of broker tools. Belongs to the lane that owns the MCP surface; this PR adds no MCP tools.
5. Provider credentials held server-side for route C, with caps.
