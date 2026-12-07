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

`evaluateReferenceEligibility` fails closed and reports every failing reason. A reference leaves only if all of these hold: authenticated actor, tenant match, pinned version and verified hash, review state not rejected or retired, rights not blocked, and a consent record that is attributed, unexpired, unrevoked, scoped to `provider_reference` and lists the target provider. A person's likeness additionally needs a named confirmer, a recorded "not a minor" answer, and for restricted providers an explicit provider-policy acknowledgement. Consent is data and is never an argument an agent can set. It is the resolved target of the `consentRef` pointer that the intake and review schemas already carry (`schemas/vis-intake.v1.json`, `schemas/vis-review.v1.json`), so the broker adds no second consent store. Scope clearances in `core/vis-review.mjs` gate publication to a destination; a reference grant gates a transfer to a provider. They are different actions and stay separate. The resolver that reads a `consentRef` target into the broker's consent shape (scopes, providers, expiry, attribution) is not built yet (F13). Existing `rights=unknown` is the default and does not by itself block reference use, because rights govern publication and consent governs transfer. These are separate questions.

### D4. Renditions by default.

A reference leaves as a derived rendition unless the consent record carries `allow_master: true`.

### D5. Short, single-use, bound grants.

`createReferenceGrant` signs an HMAC over actor, workspace, asset hash, version, provider, purpose, rendition and job key. The default lifetime is 60 seconds and the cap is 300. `consumeReferenceGrant` verifies the signature, expiry, actor and expected scope, then consumes the grant id atomically. The in-memory store in this PR is for tests and single-process use. Production needs an atomic store (Postgres row or Durable Object). That is a listed fix, not a done item.

### D6. Verified streaming transfer, two phases.

`streamVerifiedTransfer` hashes and counts bytes while streaming and refuses on hash mismatch, size mismatch or overrun. The provider "confirm" call happens only after verification. A corrupted source therefore never reaches the confirm step (tested against a local authenticated source and provider sink).

### D7. The provider prompt is the authenticated user's intent only.

`buildProviderPrompt` rejects links, quoted-metadata markers and hidden characters, and never concatenates asset metadata. `flagInstructionShaped` is a tripwire for the model-facing summary, not a security boundary. The boundary is authority: no text an agent reads can change rights, approvals, webhooks or grants, because those are not exposed as agent tools in the broker path.

### D8. Jobs are idempotent and never resubmitted on ambiguity.

`deriveJobKey` is a hash over actor, provider, model, prompt, sorted reference hashes and parameters. `nextJobAction` returns `reconcile_with_provider` when a submission may or may not have reached the provider, and never `submit_generation` a second time. A resubmission is a second charge.

### D9. Results are candidates with a derivative edge.

Each output is recorded with `vis.derivative-edge.v1` ([schema](../../schemas/vis-derivative-edge.v1.json)): child hash, one to sixteen parents with version and grant id, generation facts (provider, model, provider job id, job key, prompt hash, cost), and a status forced to `rights_status: unknown`, `approval_status: candidate`, `publishable: false`. Nothing in the record can promote itself. Approval stays with the existing human gate. Archive writes to R2 stay behind the human gate in issue #41. The existing single `parent` field cannot represent multi-reference generation, which is why a separate edge record is needed.

## Where the bytes move (the central finding)

| Route | How | Status | Constraint |
|---|---|---|---|
| A. Harness-persisted blob, local PUT | Drive connector returns the blob, Claude Code writes it to disk byte-exact, a shell step hashes it and PUTs to the provider's presigned URL | Verified live, one client | Claude Code only. Needs provider hosts on the egress allowlist. Not portable to ChatGPT or Codex. |
| B. Provider-side import from a URL | `media_import_url` or `openart_upload_import` fetches a URL we give it | Not run | The provider holds a URL for the transfer window. Acceptable only with a grant-bound, rendition-only, single-use URL of at most 60 seconds from `vis-media`. That route is proposed, not built. |
| C. Server-side broker | A gateway or worker holds the provider credential, streams from the vault, verifies, uploads, confirms | Proposed, mechanics unit-tested | Works for every agent client. Requires provider credentials server-side, so money rules apply: quote first, hard per-job and per-day caps, human approval above cap. |

Recommendation: ship route A behind the broker now for Higgsfield (the only provider path verified end to end), and build route C as the default. Treat route B as a fallback for providers that only accept URLs.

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
