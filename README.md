# Prelude

Local project inception for the Acme development testbed.

Prelude sits before Helix. Describe what you want to build, let the author draft
freeform documents, attach artifacts and optional Primer evidence, then export
bootstrap artifacts Helix can pick up in an empty workspace.

## Acme development testbed

The Acme suite is an executable reference architecture, not an all-inclusive platform or a universal prescription. Its local-first, independently runnable products and replaceable integration seams let subject-matter experts inspect working patterns and adapt the parts that fit their organization.

Prelude is one of the related projects. They remain separate products with
separate responsibilities.

| Project | Role |
|---|---|
| **[Acme Identity](https://github.com/eimg/acme-identity)** | Optional suite auth provider over Prelude's replaceable HTTP adapter |
| **[Primer](https://github.com/eimg/primer)** | Knowledge / evidence product; Prelude can query it over HTTP |
| **Prelude** (this repo) | Inception drafting and bootstrap export |
| **[Helix](https://github.com/eimg/helix)** | Agent control plane; consumes Prelude bootstrap exports for empty-workspace bootstrap |
| **[Acme Issues](https://github.com/eimg/acme-issues)** | Issue and local PR lifecycle for existing Helix repos |
| **[Acme Projects](https://github.com/eimg/acme-projects)** | Feature board for existing Helix repos |
| **[Acme Steering](https://github.com/eimg/acme-steering)** | Optional decision inbox and delegation policy; receives inception events and may invoke accepted-bootstrap export |
| **[Acme Intel](https://github.com/eimg/acme-intel)** | Optional think-lab; does not currently study Prelude directly and must not mutate inception state |
| **[Acme Todo](https://github.com/eimg/acme-todo)** | Disposable implementation target |

Existing-repo work uses Acme Projects → Acme Issues → Helix. Prelude owns
new-project inception before that loop applies, and does not call Helix today.

## Quick start

Requirements: Node.js 20.19 or newer.

```bash
npm install
npm run dev
```

Open [http://127.0.0.1:8318](http://127.0.0.1:8318).

Prelude defaults to `PRELUDE_AUTH_PROVIDER=standalone`, which resolves a local
admin principal without credentials, network access, or sibling packages. Auth is
confined to the Express host; inception state, authoring, exports, and the CLI
remain independent. For Acme suite sign-in and role checks, select the optional
plain-HTTP adapter:

```bash
# in ../acme-identity
ACME_AUTH_MODE=local npm run dev

# in this repository
PRELUDE_AUTH_PROVIDER=acme-identity PRELUDE_AUTH_URL=http://127.0.0.1:8316 npm run dev
```

The UI signs in through Prelude, which forwards sessions only when the selected
adapter supports them. Prelude translates external principals into a Prelude-owned
shape and never branches on provider role names. Routes and controls use `prelude.read`,
`prelude.write`, `prelude.export`, `prelude.discuss`, `prelude.context`, and
`primer.ask`, so later custom roles work by receiving the relevant permissions.
The right-edge account menu shows the resolved principal and provider. It links
to account management and offers sign-out only when the active adapter supplies
those capabilities; standalone mode remains fully independent.

When Primer also uses Acme Identity, Prelude forwards the authenticated caller's
cookie or bearer credential to Primer. Primer resolves that same person to its
own knowledge actor and applies its own groups/ACLs; Prelude does not send a
selectable actor ID. With standalone Primer, the existing fixture user field
remains available for independent local development.

Delegated credentials are sent only to origins listed in
`PRELUDE_TRUSTED_PRIMER_ORIGINS` (default `http://127.0.0.1:8317`). A different
Primer URL remains usable without delegated credentials, but Prelude fails closed
instead of forwarding a cookie or bearer token to an untrusted origin.

Helix reads the export catalog as a machine caller, not by forwarding a human
browser session. When Prelude uses Acme Identity, configure Helix with a scoped
`HELIX_PRELUDE_TOKEN` granting `prelude.read`; standalone Prelude needs no token.
An unexpected catalog `401` usually means Prelude is Identity-backed while
Helix is standalone or missing that service credential.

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
4. Open **Primer** from the nav anytime (defaults to `http://127.0.0.1:8317`,
   overridable per inception in the UI); ask it for context and save notes here.
5. Accept, then **Export for Helix**. Artifacts stay under Prelude’s data folder
   (shown as a location hint in the UI).

See [`docs/bootstrap-contract.md`](./docs/bootstrap-contract.md).

## Optional Steering notifications

The Acme suite launcher links Prelude to Steering automatically. For standalone operation, open **Connections** in Prelude and set the Steering URL; the screen verifies that Steering accepts Prelude notifications and can disable or test delivery. `ACME_STEERING_URL` remains the startup fallback until a local UI setting is saved.

Prelude publishes inception creation, acceptance, and export transitions to Acme Steering. In shared local-auth mode, set a scoped `ACME_STEERING_TOKEN` with `steering.notify.prelude` and allowlist the destination with `ACME_TRUSTED_STEERING_ORIGINS`. The UI stores only the URL: credentials remain server-side and are attached only to trusted origins. Delivery is best-effort after Prelude commits its own state; an unavailable Steering service never blocks authoring or export. Acceptance opens an export decision projection, and any direct export reconciles it.

Prelude also accepts `prelude.package_accepted_export` at `POST /api/steering/actions`. The caller needs the action-specific `prelude.steering.export` permission; Prelude reloads the inception, checks its expected revision and accepted state, and returns an authoritative action receipt. No generic status mutation is exposed.

Every Steering disposition is independently accepted at `POST /api/steering/decisions` with `prelude.steering.receive` and recorded in Prelude's durable decision ledger, queryable at `GET /api/steering/decisions` and visible in inception detail. Recording approve, reject, request revision, defer, escalate, or cancel does not mutate the inception or select Prelude's next transition. Approval may separately use the narrow export action above; all other handling remains Prelude-owned and can evolve without changing the shared decision envelope.

## Commands

```bash
npm run dev           # serve with auto-restart; UI is served from web/ over HMR
npm run dev:web       # standalone Vite UI with /api proxy to 8318
npm run typecheck
npm test
npm run build
npm run verify        # typecheck + test + build
npm start
```
