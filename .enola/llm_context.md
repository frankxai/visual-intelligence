# Architecture Snapshot

## Repository Map

| Module | Language | Symbols | Exported |
|--------|----------|---------|----------|
| `api` | typescript | 3 | 2 |
| `bin` | typescript | 139 | 0 |
| `core` | typescript | 436 | 229 |
| `core/adapters` | typescript | 71 | 38 |
| `mcp` | typescript | 112 | 4 |
| `scripts` | python | 200 | 30 |
| `tests` | typescript | 103 | 0 |
| `tests/browser` | typescript | 2 | 1 |
| `tests/fixtures` | typescript | 2 | 1 |
| `web` | typescript | 48 | 7 |
| `web/review` | typescript | 16 | 0 |
| `workers/vis-media/src` | typescript | 17 | 3 |

## Extraction Quality

- Files parsed: **184** / 244 seen (1 file(s) + 0 directory tree(s) skipped by ignore globs)
- Parse errors: 0

## Architecture Pattern

_No specific architecture pattern detected._

## Entry Points

- **handler**: `api.handler` (api/feedback.mjs)
- **handler**: `api.handler` (api/taste.mjs)
- **handler**: `core.observePlacements` (core/vis-placements.mjs)
- **handler**: `core.observePublication` (core/vis-review.mjs)
- **handler**: `mcp.createCatalogHttpHandler` (mcp/vis-http-gateway.mjs)
- **handler**: `mcp.createCatalogNodeServer` (mcp/vis-http-node.mjs)
- **handler**: `web.createLibraryServer` (web/vis-library-server.mjs)
- **handler**: `web.serveDashboard` (web/vis-dashboard.mjs)
- **handler**: `web.serveLibrary` (web/vis-library-server.mjs)
- **main**: `scripts.main` (scripts/asset-coverage.mjs)
- **main**: `scripts.main` (scripts/chatgpt-evidence-intake.mjs)
- **main**: `scripts.main` (scripts/image-capture.mjs)
- **main**: `scripts.main` (scripts/project-status.mjs)
- **main**: `scripts.main` (scripts/sync-github-tasks.mjs)
- **route** GET `/api/identity/reviewer-config` (web/identity-decisions.mjs)
- **route** POST `/api/feedback/undo` (web/vis-dashboard.mjs)
- **route** POST `/api/feedback` (web/vis-dashboard.mjs)

## Routes

| Method | Path | File | Type |
|--------|------|------|------|
| POST | `/api/feedback` | `web/vis-dashboard.mjs` |  |
| POST | `/api/feedback/undo` | `web/vis-dashboard.mjs` |  |
| GET | `/api/identity/reviewer-config` | `web/identity-decisions.mjs` |  |

## Dependency Rules

- `.` -> `core/adapters`
- `.` -> `core`
- `.` -> `web`
- `core` -> `core`
- `workers/vis-media` -> `core`

## Critical Modules

| Module | Fan-In | Fan-Out | Criticality |
|--------|--------|---------|-------------|
| `core` | 6 | 1 | medium |
| `core/adapters` | 3 | 0 | low |
| `web` | 1 | 0 | low |

## Risk Zones

- **Cyclic dependency detected (2 modules)** (confidence: 100%): The following modules form a dependency cycle: core -> core/adapters -> core. This can cause initialization issues, make refactoring harder, and indicates tight coupling.

---

*Generated at 2026-12-01T05:19:15Z in 4.8990355s. 2531 facts, 164 insights.*
