# Prelude

Local project inception for the Acme development testbed.

Prelude sits before Helix. Describe what you want to build, let the author draft
freeform documents, attach artifacts and optional Primer evidence, then export
bootstrap artifacts Helix can pick up in an empty workspace.

## Acme development testbed

Prelude is one of six related projects. They remain separate products with
separate responsibilities.

| Project | Role |
|---|---|
| **[Primer](https://github.com/eimg/primer)** | Knowledge / evidence product; Prelude can query it over HTTP |
| **Prelude** (this repo) | Inception drafting and bootstrap export |
| **[Helix](https://github.com/eimg/helix)** | Agent control plane; consumes Prelude bootstrap exports for empty-workspace bootstrap |
| **[Acme Issues](https://github.com/eimg/acme-issues)** | Issue and local PR lifecycle for existing Helix repos |
| **[Acme Projects](https://github.com/eimg/acme-projects)** | Feature board for existing Helix repos |
| **[Acme Todo](https://github.com/eimg/acme-todo)** | Disposable implementation target |

Existing-repo work uses Acme Projects → Acme Issues → Helix. Prelude owns
new-project inception before that loop applies, and does not call Helix today.

## Quick start

Requirements: Node.js 20.19 or newer.

```bash
npm install
npm run dev
```

Open [http://127.0.0.1:8321](http://127.0.0.1:8321).

Optional live authoring (otherwise a local FakeAuthor is used):

```bash
cp .env.example .env
# set OPENROUTER_API_KEY and optional PRELUDE_MODEL
```

Data lives in `./data` (`prelude.db`, `artifacts/`, `exports/`). Override with
`PRELUDE_DATA_DIR`.

## Workflow

1. Create an inception and write a short brief.
2. Use the **Agent prompt** to draft or reshape documents (review → Apply), or
   create documents manually with any path you want.
3. Recommended starters (`intent.md`, `goals.md`, …) are optional chips — not a
   fixed plan schema.
4. Open **Primer** from the nav anytime (defaults to `http://127.0.0.1:8318`,
   overridable per inception in the UI); ask it for context and save notes here.
5. Accept, then **Export for Helix**. Artifacts stay under Prelude’s data folder
   (shown as a location hint in the UI).

See [`docs/bootstrap-contract.md`](./docs/bootstrap-contract.md).

## Commands

```bash
npm run dev           # serve with auto-restart; UI is served from web/ over HMR
npm run dev:web       # standalone Vite UI with /api proxy to 8321
npm run typecheck
npm test
npm run build
npm run verify        # typecheck + test + build
npm start
```
