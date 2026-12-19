# Verification receipt, 2026-12-07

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
Judge: rung 4, `tests/reference-broker.test.mjs` (consent missing, expired, revoked, wrong tenant, wrong provider, unconfirmed likeness all fail closed).
Result: no consent record was resolved for this asset (the catalogue carries only an opaque `consentRef` pointer and none was supplied), so `evaluateReferenceEligibility` returns `consent_missing`. The live run happened under the owner's explicit instruction for this review.
Gap: this is the intended behavior, not a defect. It means the next live run needs a consent record first.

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
Result: 319 tests, 319 pass, 0 fail, 0 skipped (277 existing plus 42 new). Lint exits 0.
Gap: tests are local and deterministic. No provider call is made by the suite.

**7. OpenArt accepts a signed upload.**
Judge: rung 2, `openart_upload_sign`, resumable PUT, `openart_upload_metadata_get`.
Result: size and dimensions returned by the provider match the source.
Gap: the provider CDN host was blocked, so no byte-for-byte round trip. No generation was run.

**8. An independent reviewer could not leave the first version standing.**
Judge: rung 4 plus an outside reviewer: a fresh-context agent was given the diff only and told to break it; nine of its findings were reproduced independently before any change; its repro scripts for eligibility, jobs, streaming, prompts and transfer plans were rerun against the rewritten module; a 200,000-case differential fuzz compared the derivative validator with an independent schema evaluator.
Result: 16 findings (2 high, 9 medium, 5 low) against the first version. After the rewrite the rerun scripts show the reported behavior fixed, except tripwire misses that are documented residuals (leetspeak, character spacing, other languages, abbreviated phrasing). The grant scripts target the replaced API and are superseded by regression tests. The fuzz finds 0 inputs the runtime accepts that the schema rejects (57,845 before). An earlier version of this receipt (commit 36cec21) reported 21 new tests; that count and the module it described are superseded by this review.
Gap: the reviewer and the maker are the same model provider, so this is not the provider-independent review the estate's PR rules ask for before merge. The remaining open item is leetspeak, spacing and non-English phrasing in the tripwire.

## Not tested

ChatGPT native image generation, OpenAI Images API, Gemini image generation, Codex execution, `media_import_url`, live R2, Supabase catalogue tables (migrations unapplied), the person-likeness path with any provider, and any n8n workflow execution. None of these is claimed.

## Environment changes made during the review

Two provider hosts (the Higgsfield upload host and its result CDN host) were added to the Default cloud environment's network allowlist, with approval. Remove them when route C replaces route A.

## Recommended production status

Do not approve production exposure. Approve merging the broker module, schema, tests and these documents as library code only. Approve staging use of the pipeline after F1 to F6 land and F13 provides a consented photograph with a consent record.

## How to reproduce the offline evidence

```
node --test tests/reference-broker.test.mjs tests/r2-presign-oracle.test.mjs
node --test tests/*.test.mjs
npm run lint
```
