# Compatibility matrix

Reviewed 2026-12-07. Each row separates what the vendor or protocol documents, what was run in this review, what is not supported, and the adapter this work proposes.

Evidence rungs (from the repo's outside-judge scale): 5 held-out measurement, 4 test that fails before and passes after, 3 reproduction of the symptom, 2 ran it and read real output, 1 read the code or docs, 0 assertion. "Verified live" means a real call against the real service from this session. A row is never marked verified without a successful run.

Sizes and hashes are from the session; no URLs, file ids or credentials appear here.

| # | Integration | Documented | Verified in this review | Unsupported or not tested | Proposed adapter | Rung |
|---|---|---|---|---|---|---|
| 1 | MCP tool result `image` content | Tool results can return base64 `image` content to the client | Claude Code wrote an image block to disk. File hash and size matched the source. | Other clients (ChatGPT, Codex, Gemini) not tested | None needed for route A; do not rely on it elsewhere | 2 |
| 2 | MCP `resource_link` and embedded `resource` | Link is a URI the client may fetch; embedded blob travels in the result | Not exercised for private assets | Client behavior varies | Use only with grant-bound URLs from `vis-media` | 1 |
| 3 | Tool-to-tool binary piping | The spec defines none | n/a | Unsupported. Bytes reach another tool only through the model or client code. | Broker route C moves bytes server-side | 1 |
| 4 | Authenticated Google Drive binary retrieval | Connector exposes file download | Downloaded a 2,417,797-byte PNG. Reported size equals bytes on disk. SHA-256 computed. PNG chunk CRCs all valid, no trailing bytes. | Large files and Google-native types not tested | Drive source adapter with expected hash from the catalogue | 2 |
| 5 | Google Photos | n/a | No agent-accessible surface found | Unsupported here | Export consented photos into a Drive folder with a consent sidecar | 1 |
| 6 | Cloudflare R2 presigned URLs (SigV4) | S3-compatible presigning | `createR2PresignedUrl` signatures equal botocore's for four fixed vectors (GET, HEAD, PUT with content type, derived key). Changing one byte of the secret breaks equality. | Live R2 not exercised: no credentials in this environment and R2 writes are behind the #41 gate. A PUT carrying a content hash header is unverified live. | None; keep current adapter | 4 (offline) |
| 7 | `vis-media` Worker signed routes | HMAC `/r/<sha>/<kind>` and `/t/<sha>/<spec>` in the repo | Read the source. The deployed Worker was last modified 2026-10-29; the repo's last change to the Worker is 2026-11-28 (#95). | Deployed behavior vs repo not probed | Redeploy through the reviewed pipeline, then add a parity probe | 1 |
| 8 | `starlight-dam` origin delivery | Private assets need a signature or bearer; private responses are `no-store` | Read the source (`src/deliver.ts`, `src/auth.ts`) | Not called: it uses one global bearer and no credential was provided | Keep behind the proxy; do not hand its MCP to agents | 1 |
| 9 | Higgsfield reference ingestion | Presigned PUT, then confirm. Also `media_import_url` and in-provider `sandbox_exec`. | Uploaded a synthetic image from the provider's own sandbox (HTTP 200), confirmed it (`status: uploaded`), and generated from it with `gpt_image_2_6` (0.75 credits). A local PUT first failed with a proxy 403 until two provider hosts were added to the egress allowlist; it then succeeded for the private character reference (2,417,797 bytes, HTTP 200). Generated a new scene from that reference (1 credit). Result: 1,348,088-byte PNG, 1024x688, SHA-256 recorded in the receipt. | `media_import_url` not run. Person-likeness path not run. The upload URL carries a 24-hour token in its query string (see T6). | First adapter: route A now, route C next | 2 |
| 10 | OpenArt reference ingestion | `openart_upload_sign` then resumable PUT to Google Cloud Storage, then `openart_upload_metadata_get`. `openart_upload_import` is for OpenAI hosts. | Signed, PUT, and `metadata_get` returned size and dimensions that matched the source | The CDN host was blocked by the egress allowlist, so a hash round trip was not possible. Reference-conditioned generation not run. | Second adapter after Higgsfield | 2 (size and dimensions only) |
| 11 | OpenAI Images (`/v1/images/edits`) | Multipart upload, `images[]` up to 16 | None | No API key. Not run. | Multipart adapter, opt-in only via `allowDocumentedOnly` | 1 |
| 12 | Gemini image generation | Inline up to 20 MB per request, Files API, person and minor policy limits | None | No API key. Not run. EEA minors and recognizable-people limits apply. | Inline and Files API adapter, restricted-provider acknowledgement required | 1 |
| 13 | ChatGPT Work with native image generation | Manual evidence transfer is documented in `docs/CHATGPT_EVIDENCE_TRANSFER.md` | Not tested. No ChatGPT access from this environment. | Unverified. Interoperability is not claimed. | Route C so ChatGPT never needs the bytes | 0 |
| 14 | Vercel AI Gateway image tool through MCP | Text prompt in, image out | Read the tool schema: no reference-image input | Unsupported for reference-conditioned generation through this tool | Call Gateway models server-side in route C | 1 |
| 15 | Claude Code and Codex environments | Claude Code writes MCP blobs under its tool-results directory | Claude Code only (row 1). The egress allowlist needed two provider hosts added (approved environment change). | Codex not tested | Route C removes the client dependency | 2 (Claude Code) |
| 16 | n8n and existing creative workflows | Workflows can host approval steps | Workflow inventory was queried; no workflow executed | Existence of a reusable approval workflow is not established by this record | Reuse the existing human approval gate for candidate promotion | 0 |

## Provider limits captured in code

`PROVIDERS` in `core/reference-broker.mjs` records transport mode, egress hosts, per-model reference caps (Higgsfield: 16 for GPT Image 2.6, 14 for Nano Banana 2.1, 10 for Seedream 5.5), person-likeness policy and the evidence level (`verified_live`, `documented`, `unverified`). `planProviderTransfer` refuses any path that is not `verified_live` unless the caller opts in.

## Oracle vectors

`tests/fixtures/botocore-sigv4-vectors.json` holds four presigned URLs computed by botocore 1.44.19 with a frozen clock and obviously fake credentials. To regenerate: pin `botocore.auth.get_current_datetime` to the fixture time, build a `S3SigV4QueryAuth` request for each case against the R2 endpoint, and write method, bucket, key, expiry, content type and resulting URL.
