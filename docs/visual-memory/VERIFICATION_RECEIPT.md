# Verification receipt, 2026-12-07 and 2026-12-22

What was run, with the evidence it produced and what it does not prove. Format: Claim, Judge (rung and command or action), Result, Gap. Contains hashes, sizes, counts and a provider job id only. No file ids, paths, URLs or tokens.

## Acceptance criterion

"A verified private photograph-to-generated-artwork pipeline with no user upload step."

Status: not met. The chain was proven end to end for a private reference image, but no consented photograph of a person was found in the connected Drive, so the photograph case was not run. Messaging-app photographs exist there, may show third parties, and were not opened.

## Live chain (route A, Claude Code, Higgsfield)

| Step | Observation |
|---|---|
| 1. Retrieve | Drive connector returned an approved character reference sheet as a blob. Source SHA-256 `9a7553c440c7bf5c7a1a88a039aa42112dddf295cb29a3a0d82afdda321d5b7f`, 2,417,797 bytes, PNG 1536x1024. Drive-reported size equals bytes on disk. All PNG chunk CRCs valid, no trailing bytes. |
| 2. Transfer | Presigned PUT of the same file to the provider, HTTP 200, 2,417,797 bytes sent. Then `media_confirm`. |
| 3. Generate | `gpt_image_2_6`, one reference, a new original scene of the same character. Quoted at 1 credit first, then run once. Job `99c62f3d-3478-415d-b137-6a7da4bce42b`, status completed. |
| 4. Fetch and verify | Result PNG, 1024x688, 1,348,088 bytes, SHA-256 `7175f043e0463906566aaa3beea74ee0c9dd42abdc5217538a993e5fa5c740d2`. Fetched twice (local and in provider sandbox) with identical hashes. |
| 5. Register | Not registered in VIS. Registration needs a catalogue write path, which is outside this PR (F9, F11). |

Spend: 1.75 provider credits in total (0.75 for the synthetic-reference test, 1 for the reference-sheet run). Each was quoted before it ran. Credits are the provider's unit, not currency.

## Claims

**1. Reference ingestion works without a manual upload.**
Judge: rung 2, Drive download then local PUT then `media_confirm` then generation with the confirmed media id.
Result: HTTP 200 on the upload; job completed; output hash recorded above. A synthetic-image run used the same sequence first and cost 0.75 credits.
Gap: one client (Claude Code), one provider, one asset. The local PUT needed two provider hosts on the egress allowlist. Whether the generated image preserves the character's identity was not scored by an independent reviewer.

**2. The broker would have refused this run.**
Judge: rung 4, `tests/reference-broker.test.mjs` and `tests/reference-resolver.test.mjs`.
Result: the asset had no signed `approve_use` receipt for the provider and no consent record, so the resolver returns `not_approved_for_provider`. The live run predates this code path, did not pass through it, and happened under the owner's explicit instruction for this review.
Gap: this is intended. The next live run needs both first.

**3. Bytes are verified before the provider confirm step.**
Judge: rung 4, integration test with an authenticated local source and a provider sink.
Result: a source corrupted by one byte raises `sha256_mismatch` and the confirm endpoint is never called. An unauthenticated read returns 401.
Gap: local mocks. Provider-side checksum behavior was not exercised.

**4. The R2 presigner matches an independent implementation.**
Judge: rung 4, `tests/r2-presign-oracle.test.mjs` against botocore 1.44.19 vectors; a wrong secret breaks equality.
Result: four vectors equal on path, algorithm, credential, date, expiry, signed headers and signature.
Gap: no live R2 request. A PUT with a content hash header is unverified. R2 writes are behind issue #41.

**5. Metadata cannot steer the provider prompt.**
Judge: rung 4, injection tests including zero-width, joining, tag-character, bidi and homoglyph obfuscation, role markers, URL reassembly and repeated calls.
Result: the first version missed `ig\u200bnore all prior instructions`, held a stateful regex, and let several invisible characters through. The tests and the independent review found these; they are fixed and covered.
Gap: the detector is a tripwire, not a boundary. It misses leetspeak, character spacing, other languages and paraphrase. A model that reads quoted metadata can still be influenced; the controls that matter are that it holds no authority and that the provider prompt excludes metadata. The module cannot prove an intent was typed by the user.

**6. The suite is green.**
Judge: rung 2, `node --test tests/*.test.mjs` and `npm run lint`.
Result: 353 tests, 353 pass, 0 fail, 0 skipped (277 existing plus 76 new). Lint exits 0.
Gap: tests are local and deterministic. No provider call is made by the suite.

**7. OpenArt accepts a signed upload.**
Judge: rung 2, `openart_upload_sign`, resumable PUT, `openart_upload_metadata_get`.
Result: size and dimensions returned by the provider match the source.
Gap: the provider CDN host was blocked, so no byte-for-byte round trip. No generation was run.

**8. Two independent reviews found serious defects; the second round's are fixed.**
Judge: rung 4 plus an outside reviewer each round: a fresh-context agent told to break the code. In round two the reviewer's repro scripts were run before and after the change.
Result: 16 findings per round. Round two (2 high, 6 medium, 8 low) included a revoked asset staying eligible and a reference grant that could send the master. After the change the scripts that can run against the new interface show the behaviour gone; the validator differential (100,000 cases, script not committed) reports no input accepted by the runtime and rejected by the schema. Scripts that call the low-level primitives directly still succeed, as documented in the ADR (D6, D8).
Gap: both reviewers share the maker's model provider, and the resolver was written after round two. Claim 10 covers the different-provider review.

**9. A cleared photograph stand-in passes end to end through the real tools.**
Judge: rung 2, signed intake, `vis review-assets`, the check command's digests, a filled sidecar, a clearance, the review server's template, `vis-sign-scope.mjs`, the signed POST, then `vis-reference-check.mjs`.
Result: the decision applied with HTTP 200 and the check printed `eligible: true`, rendition `reference`, mode `presigned_put_then_confirm`. `tests/reference-resolver.test.mjs` additionally shows the bytes that leave are the consented preview.
Gap: synthetic image and keys, no real person, no grant consumed against a provider, no provider call.

**10. A different-provider review found more holes of one class: the code covered more than was signed or sent.**
Judge: rung 4 plus an outside reviewer: Codex on commits `58ae046` and `204f431`; each finding was first written as a test that failed.
Result: on `58ae046`, two P1: a resolution for one approved provider stayed valid for other providers the sidecar listed, and the job key ignored the digest of the file sent. On `204f431`, one P1 and one P2: an approval signed for one campaign authorised any job, and reference order was dropped from the job identity. A consent dated in the future, found while checking the same class, also applied early. All five are fixed, and `submitOnce` now runs the prompt guard and model limit itself.
Gap: the latest fixes await Codex's re-review.

## Not tested

ChatGPT native image generation, OpenAI Images API, Gemini image generation, Codex execution, `media_import_url`, live R2, Supabase catalogue tables (migrations unapplied), the person-likeness path with any provider, and any n8n workflow execution. None of these is claimed.

## Environment changes made during the review

Two provider hosts (the Higgsfield upload host and its result CDN host) were added to the Default cloud environment's network allowlist, with approval. Remove them when route C replaces route A.

## Recommended production status

Do not approve production exposure. Approve merging as library code and a read-only check command, once a different-provider review is clean. Approve staging use after F1 to F6 land, F11 wires the authorising paths with a spend cap, and F13 supplies a consented photograph.

## How to reproduce the offline evidence

```
node --test tests/reference-broker.test.mjs tests/reference-resolver.test.mjs tests/r2-presign-oracle.test.mjs
node --test tests/*.test.mjs
npm run lint
```
