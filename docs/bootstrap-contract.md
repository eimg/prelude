# Prelude bootstrap contract

**Status:** Prelude ships this export format. Helix consumes it via
`helix bootstrap` / Bootstrap UI (materialize shipped; specialist execution next).

Prelude owns project inception: a brief, freeform documents (any path/structure),
artifacts, optional Primer notes, and an authoring loop that proposes document
drafts for explicit Apply. When a human exports, Prelude writes a versioned
directory under its local data folder. There is no required external target
workspace path — Helix should consume these Prelude-local artifacts.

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
```

`dataDir` defaults to `./data` and is overridable with `PRELUDE_DATA_DIR`.

## Manifest

`bootstrap.json` uses schema version `prelude.bootstrap.v1` and includes:

- inception identity and export version
- `exportPath` — absolute path of this export directory
- `brief`
- freeform `documents[]` with `path`, `title`, `kind`, `body`
- artifact metadata and Primer note snapshots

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
