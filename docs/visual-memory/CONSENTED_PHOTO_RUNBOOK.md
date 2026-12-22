# Clearing one photograph as a provider reference

This is the step that stands between the current code and the acceptance criterion. It needs a person who can consent and an owner who holds the review key. Run on 2026-12-22 with a synthetic stand-in: every command below worked through the real CLIs and review server and ended in `eligible: true`. It has not been run with a real photograph or person, and it ends before any provider call.

Keep the sidecar in `data/consent/` (ignored by git) or outside the repository. It names a real person, and this repository is public.

| Step | Who | Action |
|---|---|---|
| 1 | Owner | Import the photograph through signed intake ([SCOPED-REVIEW](../review/SCOPED-REVIEW.md), steps 1 to 3). Intake also makes the preview rendition. |
| 2 | Owner | Set rights: `vis review-assets ASSET --rights-status owned --execute` (or `licensed`). |
| 3 | Owner | `node scripts/vis-reference-check.mjs --project DIR --asset ASSET --digests` prints the `master` and `preview` digests. |
| 4 | Subject and owner | Copy [consent-sidecar.example.json](consent-sidecar.example.json) to `data/consent/ID.json` and fill it in. List both digests. For a person set `depicts_person: true`, name who confirmed the subject, and set `subject_is_minor: false` only if that is true. The template is refused until filled in. |
| 5 | Owner | `sha256sum data/consent/ID.json`. The pointer is `consent:ID#sha256:DIGEST`. Any later edit to the file voids the approval. |
| 6 | Owner | In the review policy, add `provider-reference:higgsfield` to your reviewer's `destinations`, and add a clearance for this asset, version and digest with that `consentRef`, a `rightsRef`, `actions: ["approve_use"]`, `technicalStatus: "passed"` and an expiry. |
| 7 | Owner | `vis library serve --review-policy policy.json`, download the `approve_use` template, set destination, `rightsRef`, `consentRef` and a note, leave `campaign` empty (campaign-scoped approvals are refused), sign with `scripts/vis-sign-scope.mjs decision`, load it in the desk and confirm. |
| 8 | Anyone | `node scripts/vis-reference-check.mjs --project DIR --policy policy.json --consent-dir data/consent --asset ASSET --provider higgsfield --actor agent:ID` |

Step 8 prints the verdict, the rendition that would leave and the transfer plan. It issues no grant, sends nothing and spends nothing.

## To withdraw consent

Sign a `revoke_rights` decision, or delete or edit the sidecar. Either one refuses the next grant, transfer or submission. It does not recall bytes a provider has already received.
