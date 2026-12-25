# Daily Pantry

A personal food inventory and meal-planning app with a Model Context Protocol (MCP) interface. It helps an AI assistant plan meals from current inventory and saved preferences, while keeping menus, actual intake, supplements, and stock accounting separate. The public GitHub edition defaults to English; the owner's private instance uses a Chinese interface. Both share the same application and accounting logic. Assistant tools and project documentation use English. Existing user-authored records keep their original language.

This is a sanitized copy of an actively used personal project. **All bundled food and body-measurement seed data is fictional.** Production records, private logs, credentials, hosting identity and the original Git history are excluded.

## Inventory lookup and safe retries

Call `read_food_inventory` without filters for current stock and planning context. Search with `scope=history` for old batches or `scope=all` and a `query` to check for a matching purchase. Continue with `nextCursor` as `cursor`, the original `revision` as `expectedRevision`, and the same filters. For full details, use `itemId` without list filters. The response reports global capacity separately from the matching count.

Reuse the same operation ID and payload after a lost response. When the server cannot verify a prior operation, check its activity and the current balance before submitting a correction. A new ID represents a separate operation. Matching packaged products can be restocked with the confirmed new total. New recipe batches need their own IDs.

## Features

- Inventory categories, storage, explicit freshness facts and nutrition sources.
- Up to 10,000 records shared by current and historical inventory. Search depleted and archived items by product and filter by category. Archiving keeps the record and its links to past meals.
- Immediately visible, editable daily menus with meal nutrition and combined daily ingredient totals.
- Named, expandable recipe groups with absolute half/whole/custom servings.
- Move a share of a recipe remaining uneaten to another meal without changing daily ingredient totals.
- Search inventory and add food directly to a meal while retaining saved intake drafts.
- Compact personal checklists and independent actual-intake drafts.
- Preview and sync supported meal plans to existing reported food, preserving actual records, inventory, supplements and unreported portions.
- Independent supplement routines and actual dose records.
- Stable IDs, revision checks, conditional writes and differential accounting to prevent duplicate consumption.
- Per-item food shortage handling, correction history and preserved unknown values.
- Bounded MCP reads and targeted edits that retain complete current preferences.
- Weight trends and training records, with missing dates left unfilled.
- [Apple Health import](docs/apple-health.md) with a signed iPhone shortcut, local preview and daily totals for meal planning.
- [Planning notes](docs/planning-insights.md) that compare working sets, flag recovery patterns, review food and weight trends and identify meals around training.
- Localized interface text and unit/storage labels, with English defaults for public exports and Chinese for the owner's private instance.

Saving, adopting or editing a menu does **not** consume inventory. Saving a food check has no immediate effect on stock. Chat can read the selection without treating it as a reported meal or a supplement dose.

When automatic settlement is enabled, the daily run counts saved food checks and explicit intake reports. It skips unchecked, unreported items and credits matching earlier debits once. Final reports and corrections take precedence. An unsubmitted intake draft pauses settlement. A dated preview identifies this policy as `checked_and_reported` and returns confirmation counts before the conditional write.

Each day settles once. Later changes to checks alone do not reopen a receipt. Report intake or submit a correction to reconcile a difference. Historical menu-based receipts retain their original basis.

## Local development

Use Node.js 24 and pnpm 11.25.0. No production credentials are needed.

```sh
corepack enable
corepack prepare pnpm@11.25.0 --activate
pnpm install --frozen-lockfile
pnpm dev
```

Open the loopback address printed by the server (normally `http://localhost:5173`). On that origin, visit `/signin-with-chatgpt?return_to=/` to enter the starter's development-only mock identity. Local emulator records live under ignored `.wrangler/` state. Use fictional data for demonstrations and recordings.

```sh
pnpm test
pnpm typecheck
pnpm build
```

`pnpm start` previews the built Worker locally; hosted sign-in is platform-owned and is not simulated by that command. Use `pnpm dev` for the complete local demo. See [starter reference](docs/starter-reference.md) for framework details.

## Stack and structure

React 19, TypeScript, Vinext/Vite, Cloudflare Workers and R2. The `/mcp` endpoint exposes validated JSON-RPC tools. Pure JavaScript domain modules are exercised with Node's test runner.

| Path | Purpose |
| --- | --- |
| `app/` | UI, API and MCP routes |
| `lib/inventory.mjs`, `lib/diet.mjs` | Validation, commands and accounting |
| `lib/*-read.mjs`, `lib/*-context.mjs` | Bounded assistant reads |
| `lib/*-store.ts` | User-isolated storage and concurrency |
| `lib/seed-*.json` | Fictional demo data |
| `tests/` | Synthetic regression fixtures |

See [architecture](docs/architecture.md), [accounting rules](docs/daily-menu-accounting-v2.md), and [project overview](docs/project-overview.md).

## Deployment and boundaries

`.openai/hosting.json` is an identity-free template. A separate hosted instance needs its own project, `BUCKET` R2 binding and trusted authentication layer. Never reuse another instance's project identity or expose a server that trusts arbitrary client-supplied identity headers. The mock identity is only for loopback development.

Current storage reads and writes one JSON object per user with revision and ETag checks. Partitioning older history away from current state is planned work. Unattended settlement requires an enabled settlement rule and an external scheduled task.

To settle one date, pass the current `America/Toronto` date to `settle_due_daily_menus`. The explicit-date path opens at 19:00 Toronto time and skips past dates, missing or ambiguous menus, and dates with an unsubmitted intake draft. Preview first with `dryRun: true`, then pass the returned `revision` as `expectedRevision` with `dryRun: false` to apply the latest saved menu for that date. Existing debits are credited and repeated runs for the same date do not deduct again. Calls without a date retain the legacy completed-day path.

Nutrition values retain their label, recipe or estimate provenance. Unknown values are not silently zero; the app does not prescribe a supplement regimen.

## Ongoing development

Changes are recorded in [CHANGELOG.md](CHANGELOG.md) and the repository commit history. Each release runs regression tests, TypeScript checks, an English UI/tool-copy check and a production build. [AGENTS.md](AGENTS.md) defines the standing release process: update the private app and sync the reviewed public source during the same task. No artificial activity commits are generated.

The repeatable export command is `npm run export:public -- --out <absolute-public-checkout>`. It exports allowed code/docs and explicitly synthetic data, removes private hosting identity, forces the public English default, and checks for credentials or private identifiers. It preserves the private Chinese setting. Authenticated upload uses the connected GitHub tools, preserving the existing branch parent and checking for concurrent changes. This process syncs software changes, never personal stock edits or health records. No GitHub access token is stored in source.

`lib/ui-language-config.json` selects the interface language (`en` or `zh-CN`), and `lib/ui-zh-CN.json` maps English source text to Chinese. Public exports always select `en`. Legacy Chinese unit/storage keys remain in the data protocol for backward compatibility; their display follows the selected interface. Changing language never rewrites historical intake or inventory facts. Compatibility tests retain representative original-language input. The shared regression runner pins English, and dedicated locale tests verify Chinese and English independently.

## Development provenance

Developed iteratively with **Codex/ChatGPT** from the owner's requirements and feedback, on a Vinext/Cloudflare Sites starter. This repository does not claim a Claude Code development history or approval by an external program. The initial public import started with sanitized history; subsequent releases are normal commits preserving that public history. Included third-party notices remain under `build/` and `vendor/`.

This repository is shared for project review. No open-source license for project-specific code is granted by this README; included third-party files retain their own licenses.
