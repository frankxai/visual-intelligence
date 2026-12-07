# visual-memory-assurance
goal:        Verified private reference-to-generated-artwork pipeline with no user upload step; ADR, matrix, threat model, tests, fixes.
judge:       node --test tests/*.test.mjs (all pass) + npm run lint (exit 0) + live chain hashes in docs/visual-memory/VERIFICATION_RECEIPT.md
units:
- [x] Recover existing systems (VIS, starlight-dam, PR #425, Drive, R2, Higgsfield, OpenArt) — PASS (rung 1-2, source reads and tool listings) 2026-12-07
- [x] Live chain: Drive blob -> hash/CRC -> provider PUT -> confirm -> reference-conditioned generation -> hash-verified output — PASS (rung 2) 2026-12-07
- [x] Reference broker module + derivative-edge schema — PASS (rung 4, 16 broker tests) 2026-12-07
- [x] SigV4 oracle vs botocore — PASS (rung 4, 5 tests; wrong secret breaks equality) 2026-12-07
- [x] Full suite + lint — PASS (rung 2, 298/298, lint exit 0) 2026-12-07
- [x] ADR, compatibility matrix, threat model, prioritized fixes, receipt — written under docs/visual-memory/
- [x] Commit and push on claude/starlight-visual-memory-arch-e9zgdh; draft PR opened
- [ ] Independent adversarial review of core/reference-broker.mjs (fresh-context agent) — running; fix every confirmed finding, rerun suite, push
- [ ] Publish assurance report as a private artifact
- [ ] Photograph criterion — blocked: needs a consented photograph plus consent sidecar (F13)
decisions:
- Extend VIS, add no service: no requirement needs a third registry (ADR D1).
- Reuse existing consentRef as the consent source: avoids a second consent store.
- Report, do not patch, findings in starlight-dam and gencreator.ai PR #425: other lanes own them.
- No R2 writes, no rights or approval changes, no publication: issue #41 gates.
- Detector is a tripwire; boundary is authority (agents hold handles, not bytes).
next:        Read the reviewer report, fix confirmed findings with tests, rerun node --test tests/*.test.mjs and npm run lint, push, update the PR body, then publish the report artifact.
