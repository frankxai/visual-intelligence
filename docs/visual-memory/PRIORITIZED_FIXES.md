# Prioritized fixes

Reviewed 2026-12-07. Order is by risk removed per unit of work. Only F0 is implemented here. Every other item is in code owned by another lane or sits behind a human gate, so it is listed with an owner and a test that would prove it. Finding IDs refer to [THREAT_MODEL](THREAT_MODEL.md).

Gates: "human" means the change touches rights, publication, production deploys, R2 writes, migrations, credentials or branch protection and needs Frank or a named maintainer.

## Done in this PR (visual-intelligence)

| ID | Change | Proof |
|---|---|---|
| F0 | `core/reference-broker.mjs`, `schemas/vis-derivative-edge.v1.json`, 42 new tests, botocore SigV4 vectors, lint entry. Hardened after an independent review (see the ADR). Library code only: no runtime wiring, no MCP tools, no deployment, no migration. | `node --test tests/*.test.mjs`: 319 pass, 0 fail (277 existing plus 42). `npm run lint` exits 0. |

## P0: before any production exposure of agent access to private assets

| ID | Fixes | Repo and lane | Change | Proof | Gate |
|---|---|---|---|---|---|
| F1 | T3 | gencreator.ai PR #425 (author lane) | Default `rights` to `unknown` in `lib/media/dam-client.ts:107`. `owned` only through a recorded human attestation. | Unit test: ingest without `rights` stores `unknown`. | review |
| F2 | T2 | starlight-dam | Remove agent-settable `acknowledgeRights` from `dam_publish` (`src/mcp.ts:289-303`, `src/assets.ts:224-255`). Publishing with unknown rights needs a human session or a catalogue approval record. | Test: MCP call with the flag set is refused. | human |
| F3 | T1 | starlight-dam and proxy | Either keep the DAM reachable only from the proxy (no agent MCP with the global token) or add per-actor scoped credentials that carry a brand. Enforce brand on every read by id, not only on list. | Test: token for brand A cannot read or sign brand B's asset by id. | human (credentials) |
| F4 | T5 | starlight-dam | Lower the default signed-URL lifetime, bind the signature to purpose and actor, and stop returning private-asset URLs to agents. Route private transfers through broker grants. | Test: signature for one actor or purpose is rejected for another. | review |
| F5 | T8 | starlight-dam | Restrict `dam_trigger` registration to an allowlist of hosts and to a human session. | Test: registering an arbitrary host is refused. | human |
| F6 | T4 | PR #425 | Map `published` to `verified` only when rights are not `unknown` and approval is recorded. | Test over the status and rights matrix. | review |

## P1: required for a reliable private-reference pipeline

| ID | Fixes | Repo and lane | Change | Proof | Gate |
|---|---|---|---|---|---|
| F7 | T12 | Maintainers | Rule that VIS is the rights, consent and approval authority and `starlight-dam` is delivery only. Record it as an ADR. | Merged ruling. | human |
| F8 | T11 | visual-intelligence | Redeploy `vis-media` from the reviewed repo state, then add a parity probe (signed route returns the expected headers and refuses an expired signature). | Probe output for production and for the repo build. | human (production deploy) |
| F9 | T13 | visual-intelligence | Persist `vis.derivative-edge.v1` in the catalogue (table or column) and add a query for "all outputs derived from this reference". | Migration test; round trip of one record. | human (migration) |
| F10 | T15 | visual-intelligence | Atomic grant store (Postgres row or Durable Object) behind the `consume(jti, exp, nowSeconds)` interface already defined. | Concurrency test: ten parallel consumes of one grant yield one success. | review |
| F11 | T6, T16, T17 | visual-intelligence | Wire the broker into the CLI or gateway for Higgsfield (the only verified path): quote, cap, grant, verified transfer, persist `submitting` before the provider call, submit, reconcile, register candidate. | End-to-end run against a consented asset with a recorded receipt. | human (spend cap) |
| F12 | T9, T10 | starlight-dam | `workers_dev: false`, host policy and redirect limit on ingest. | Test: private and loopback hosts refused. | review |

## P2: capability and portability

| ID | Fixes | Repo and lane | Change | Proof | Gate |
|---|---|---|---|---|---|
| F13 | T14, T19 | Maintainers | Photograph consent intake: a Drive folder for consented person photographs, each with a consent sidecar (subject confirmed, minor status, providers, expiry, who attested). The importer writes the sidecar as the target of the asset's existing `consentRef`, and a resolver turns that target into the broker's consent shape (no new consent store). | A photograph passes eligibility and runs through F11. This is the missing step for the acceptance criterion. | human (consent) |
| F14 | none | visual-intelligence | OpenArt and Higgsfield `media_import_url` adapters for route B, using broker grants and a rendition-only 60-second URL from `vis-media`. | Live run per provider. | human (credits) |
| F15 | none | visual-intelligence | OpenAI Images and Gemini adapters. Run each once with a key before marking `verified_live`. | One successful reference-conditioned generation each. | human (credentials, spend) |
| F16 | none | MCP lane (parallel mission) | Expose `resolve`, `request_transfer` and `register_candidate` as hosted MCP tools returning handles only. | MCP test that no tool result contains bytes, URLs or tokens for a private asset. | review |
| F17 | T7 | visual-intelligence | Add a red-team fixture set for metadata injection to the shared evals, including leetspeak, spacing and non-English phrasing the tripwire misses. | Fixture suite in CI. | review |

## Coordination with the parallel mission

This branch touches only new files plus one line in `package.json` (`lint`). Open PRs at review time: #99 adds `scripts/build-derivatives.py` and #106 adds the Atelier review files. Neither overlaps. The word "derivative" means a thumbnail rendition in #99 and a generated output in this work; this PR calls the latter a derivative edge. #106 already checks derivative parents, so it can consume derivative-edge records once F9 lands. Findings against gencreator.ai PR #425 and `starlight-dam` are reported here and not posted to those PRs.
