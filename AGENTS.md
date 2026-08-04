# Prelude agent guide

Prelude is the local project-inception workspace for the Acme testbed. Humans
draft a brief, author freeform documents (via prompt or manually), attach
artifacts, optionally pull Primer evidence, accept a plan, and export
`prelude.bootstrap.v1` artifacts for Helix empty-workspace bootstrap. Prelude
does not call Helix directly.

Treat the Acme suite as an executable reference architecture, not a universal platform. Preserve Prelude's local operation, focused ownership, and replaceable evidence and export seams; add breadth to demonstrate inception concepts, not to anticipate every organization's planning process.

## Related projects

| Project | Local path | Responsibility |
|---|---|---|
| Acme Identity | `~/Desktop/acme/acme-identity` | Suite users, roles, sessions, service tokens, and principal resolution. |
| Primer | `~/Desktop/acme/primer` | Knowledge product; Prelude may query it over HTTP. |
| Prelude | `~/Desktop/acme/prelude` | Inception drafting and bootstrap artifact export. |
| Helix | `~/Desktop/acme/helix` | Agent control plane; consumes Prelude exports for empty-workspace bootstrap. |
| Acme Issues | `~/Desktop/acme/acme-issues` | Issue and local PR lifecycle after a repo exists. |
| Acme Projects | `~/Desktop/acme/acme-projects` | Feature-idea board for existing Helix repos. |
| Acme Steering | `~/Desktop/acme/acme-steering` | Optional decision inbox and delegation policy; receives inception events and may invoke only accepted-bootstrap export. |
| Acme Intel | `~/Desktop/acme/acme-intel` | Optional think-lab; does not currently study Prelude directly and must not mutate inception state. |
| Acme Todo | `~/Desktop/acme/acme-todo` | Disposable target application. |

## Product boundaries

- Prelude owns inception state: brief, freeform documents (any path/structure),
  artifacts, Primer notes, author sessions, accept/export lineage.
- Recommended document paths are suggestions only, not a fixed schema.
- The author proposes drafts; Apply is explicit (Helix Manage pattern).
- Author system prompt must keep Primer awareness (evidence product; reuse saved
  notes; suggest Primer questions; never invent citations).
- No required external target workspace. Bootstrap outputs live under
  `PRELUDE_DATA_DIR` / `./data`; the UI only hints that location.
- Primer remains authoritative for organizational evidence. Prelude stores only
  query snapshots needed for bootstrap context.
- In Acme Identity mode, Prelude delegates the caller credential to Primer; it
  never selects a Primer actor. Standalone mode may retain an explicit fixture
  user ID so both products remain independently runnable.
- Helix owns bootstrap execution (`helix bootstrap` / Bootstrap UI). Do not add a Prelude→Helix trigger path
  until the pickup contract is intentional and specialist execution is fully wired.
- After bootstrap, ongoing feature work belongs to Projects → Issues → Helix.
- Prelude owns its principal and auth-adapter contract plus its permission policy.
  It is standalone by default; Acme Identity is one optional HTTP adapter. Gates
  use permission strings, never builtin role names, so custom roles and alternate
  providers remain usable without Prelude domain changes.
- Prelude owns the non-secret Steering URL shown under **Connections**. A saved
  value overrides `ACME_STEERING_URL`; clearing the override returns to startup
  configuration. Tokens remain server-side and may be sent only to trusted origins.

## Architecture

- Node.js 20.19+, TypeScript, ESM.
- Express serves a React/Vite UI.
- SQLite state in `data/prelude.db` (`PRELUDE_DATA_DIR`).
- Artifact bytes live under `data/artifacts/`.
- Exports live under `data/exports/<id>/v<n>/`.
- Default port **8318**.

## Working rules

1. Inspect implementation and tests before editing.
2. Keep Prelude runnable without Primer or Helix; Primer calls are optional.
3. Preserve `prelude.bootstrap.v1` field meaning when changing exports.
4. Before committing cross-cutting changes, run `npm run verify` (typecheck, test, and build).
5. Keep `PRELUDE_AUTH_PROVIDER=standalone` as the default. External auth belongs
   only in the Express host through a replaceable adapter.
6. Accept `acme.steering.decision.v1` only with `prelude.steering.receive`, record it without mutating inception state, and expose it in inception detail. The decision ledger is input to Prelude-owned handling, not a generic workflow command.
7. Keep acceptance distinct from export: accepted inceptions show durable state,
   while only `prelude.package_accepted_export` may perform the narrow Steering action.
