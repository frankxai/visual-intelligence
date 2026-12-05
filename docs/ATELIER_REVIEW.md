# Atelier export-to-collection review

Atelier uses the existing VIS catalog and records a private review proposal. It adds
no asset table or source of rights. See [the image capture pipeline](IMAGE_CAPTURE_PIPELINE.md)
for stable source observations, cursor persistence, and validated local bytes.

## Operator path

1. Download permitted provider exports, or place already-authorized local and camera
   files inside a declared private library root. Keep the first available bytes, source
   identifiers, and JSON sidecars. Preserve unknown generation details.
2. Run `node bin/vis.mjs library ingest --execute` against that root. Submit source
   observations through `scripts/image-capture.mjs`, splitting pages by byte limits.
3. Build the private review batch below. Titles, collection order and scores are
   proposals. Keep independent judge results at exact asset digest and model revision.
4. Run this from the checkout.

   ```sh
   node scripts/atelier-review.mjs --input /private/batch.json --db /private/vis.sqlite --out /private/proposal.json
   ```

The catalog is read-only. The output path must be new. A batch supports at most
250 unique images, 20 collections, six judgments per selected image and 4 MiB of
JSON. The receipt pins the supplied review evidence and its proposal; it carries
no authority to promote, expose, grant a license, or publish.

## Batch contract

```json
{
  "schema": "vis.atelier-review.v1",
  "images": [{
    "sha256": "<64 lowercase hex characters>",
    "kind": "native",
    "title": "Field Plate",
    "technical": {"status": "pass"},
    "canon": {"status": "not-applicable"},
    "suitability": {"store": "pending"},
    "assessments": []
  }],
  "collections": [{
    "id": "field-studies",
    "name": "Field Studies",
    "narrative": "Four plates from a single expedition.",
    "positioning": "Personal-use digital wallpapers.",
    "channel": "store",
    "members": ["<64 lowercase hex characters>"]
  }]
}
```

Use `kind: "derivative"` with `parentSha256` for a rendition; the native parent must
be in the same batch and already approved in the catalog before the derivative
can clear. Mark uncertain source editions `unconfirmed`. A named identity
requires `canon.status: "verified"` and its approved `referenceSha256`.
Keep exact channel suitability receipts in the owner system. Only mark an
assessment field as passing after obtaining the evidence.

An assessment has `model`, `sha256`, and integer 1–5 `scores` for `composition`,
`craft`, `distinctiveness`, and `briefFit`. Treat 1 as a fundamental miss, 3 as
usable with a named revision, and 5 as ready for independent consideration.
Calibrate on the same approved/held reference set and measure agreement with
the founder before allowing the scores to prioritize transforms. The prototype
holds a collection with fewer than two distinct model revisions for any member,
a spread of two points or more on any dimension, or an overall mean below four.
The prototype transports judgments. Model invocation, calibration and reference
approval happen in the owning workflow. Both held and eligible proposals still
require an owner decision.

## Integration boundary

- Keep binary custody in the existing private R2 media fabric. Use the existing
  DAM's scoped in-place adoption and catalog APIs for catalogued bytes. Confirm
  whether ingest invokes metered enrichment before enabling backfill.
- Bind exact asset/version, derivative and license hashes before sending any
  review receipt to Creator Command. Creator Command remains the owner of the
  human decision and budget reservation. Register a single durable runner there
  when a protected end-to-end rehearsal is available.
- GenCreator projects the private inbox and review states. Arcanea projects
  cleared collection data through its existing gallery and checkout. Keep
  operator approval and publication privileges outside the agent account.
- Link release and modeled outcomes to the existing Arcanea collector
  qualification issues. Test one scoped SKU with the provider sandbox and the
  actual downloadable bytes before any release decision.
