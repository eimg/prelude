# Prelude bootstrap contract

**Status:** Prelude ships this export format. Helix (or any consumer) may pick
it up from disk **or** over HTTP (`GET /api/exports`, package/manifest/files).
Adoption status (`available` / `adopted`) lives on the export record so many
inceptions can stay drafted while only some are bootstrapped.

Prelude owns project inception: a brief, freeform documents (any path/structure),
artifacts, optional Primer notes, and an authoring loop that proposes document
drafts for explicit Apply. When a human exports, Prelude writes a versioned
directory under its local data folder. There is no required external target
workspace path — Helix should consume these artifacts when an operator chooses
to bootstrap. Prelude does not call Helix.

## Document model

Documents are freeform. Recommended starters (`intent.md`, `goals.md`, …) are
suggestions only. Operators and the author agent may create nested paths such as
`architecture/overview.md` or `ops/verified-commands.md`.

## Export layout

```text
<dataDir>/exports/<inception-id>/v<n>/
  bootstrap.json      # prelude.bootstrap.v1 manifest
  INDEX.md            # brief + document index
  documents/          # freeform tree mirroring document paths
  artifacts/          # copied attachments
  primer/             # saved Primer note JSON snapshots
  discussions/        # opt-in discussion topics marked for context
```

`dataDir` defaults to `./data` and is overridable with `PRELUDE_DATA_DIR`.

## HTTP pickup (soft handoff)

In Acme Identity mode, reads require the relevant Prelude capability. Helix may
authenticate with a scoped service bearer token, but the contract itself does
not depend on Acme Identity: standalone Prelude and compatible consumers remain
supported. Callers must bind any credential to an explicitly trusted Prelude
origin.

| Method | Path | Role |
|---|---|---|
| `GET` | `/api/exports?status=available\|new\|adopted\|all` | Catalog for a bootstrap picker (`new` = `available`) |
| `GET` | `/api/exports/:id` | One export record (+ inception name) |
| `GET` | `/api/exports/:id/manifest` | `bootstrap.json` |
| `GET` | `/api/exports/:id/files` | Relative file list |
| `GET` | `/api/exports/:id/file?path=` | Single file (path-safe) |
| `GET` | `/api/exports/:id/files/…` | Single file under the export dir |
| `GET` | `/api/exports/:id/package` | Gzipped tar of the export dir |
| `POST` | `/api/exports/:id/adopt` | Mark adopted (`adoptedBy`, `adoptionNote`) |
| `POST` | `/api/exports/:id/clear-adoption` | Return to available |

Adoption is recorded on the SQLite export row, not inside `bootstrap.json`.
`adopted` means the export has been used before; it remains downloadable and
re-selectable. Catalog rows include `inceptionName` and `summary` (inception brief)
for picker glanceability.

## Manifest

`bootstrap.json` uses schema version `prelude.bootstrap.v1` and includes:

- inception identity and export version
- `exportPath` — absolute path of this export directory
- `brief`
- freeform `documents[]` with `path`, `title`, `kind`, `body`
- artifact metadata and Primer note snapshots
- optional `discussions[]` — only **topics** marked **include in context**
  (full thread including all replies; not authoritative Primer evidence)

Helix should treat `bootstrap.json` as the authoritative pickup file.

## Author loop and Primer

Modeled after Helix Manage:

1. Operator sends a natural-language instruction.
2. Author returns JSON `{ message, drafts[], deletions[] }` (not auto-written).
3. Operator reviews and Apply/Discard.
4. Apply upserts/deletes documents in SQLite.

The author system prompt explains Primer: organizational evidence product,
saved Primer notes as grounding, and when to ask the operator to query Primer.
The author does not call Primer or Helix itself.

Without `OPENROUTER_API_KEY`, Prelude uses a deterministic FakeAuthor so the UI
and tests work offline. With a key, it uses OpenRouter (`PRELUDE_MODEL` or
`HELIX_MODEL`).
