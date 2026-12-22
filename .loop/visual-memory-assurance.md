# visual-memory-assurance
goal:        Verified private reference-to-generated-artwork pipeline with no user upload step; ADR, matrix, threat model, tests, fixes.
judge:       node --test tests/*.test.mjs (all pass) + npm run lint (exit 0) + live chain hashes in docs/visual-memory/VERIFICATION_RECEIPT.md
units:
- [x] Recover existing systems (VIS, starlight-dam, PR #425, Drive, R2, Higgsfield, OpenArt) — PASS (rung 1-2, source reads and tool listings) 2026-12-07
- [x] Live chain: Drive blob -> hash/CRC -> provider PUT -> confirm -> reference-conditioned generation -> hash-verified output — PASS (rung 2) 2026-12-07
- [x] Reference broker module + derivative-edge schema — PASS (rung 4, 37 broker tests after hardening) 2026-12-07
- [x] SigV4 oracle vs botocore — PASS (rung 4, 5 tests; wrong secret breaks equality) 2026-12-07
- [x] Full suite + lint — PASS (rung 2, 319/319, lint exit 0) 2026-12-07
- [x] ADR, compatibility matrix, threat model, prioritized fixes, receipt — written under docs/visual-memory/
- [x] Commit and push on claude/starlight-visual-memory-arch-e9zgdh; draft PR opened
- [x] Independent adversarial review (fresh-context agent): 16 findings; 9 reproduced independently; module rewritten, 42 new tests, 319/319 pass, lint 0, fuzz 0 schema-reject accepts
- [x] Publish assurance report as a private artifact — PASS (rung 2) 2026-12-07
- [x] Draft PR #107 closed as idle by the estate rule (not merged); owner asked on 2026-12-22 to harden, reopen and request Codex review
- [x] Second adversarial review of the rewrite: 16 findings, reproduced, fixed — PASS (rung 4, review N tests) 2026-12-22
- [x] Resolver over signed review receipts + pinned consent sidecar + check command + runbook — PASS (rung 2 runbook dry run, rung 4 tests) 2026-12-22
- [x] Full suite + lint — PASS (rung 2, 347/347, lint exit 0) 2026-12-22
- [x] Reopen #107, request Codex review; 2 P1 findings reproduced by failing tests and fixed — PASS (rung 4, 349/349, lint 0) 2026-12-22
- [x] Codex re-review of 204f431: 1 P1 + 1 P2 reproduced by failing tests and fixed, plus 2 self-found of the same class — PASS (rung 4, 353/353, lint 0) 2026-12-22
- [ ] Photograph criterion — blocked: needs a consented photograph plus consent sidecar (F13)
decisions:
- Extend VIS, add no service: no requirement needs a third registry (ADR D1).
- Reuse existing consentRef as the consent source: avoids a second consent store.
- Report, do not patch, findings in starlight-dam and gencreator.ai PR #425: other lanes own them.
- No R2 writes, no rights or approval changes, no publication: issue #41 gates.
- Detector is a tripwire; boundary is authority (agents hold handles, not bytes).
next:        Answer the Codex threads, re-request review on the new head, act on what it finds.
