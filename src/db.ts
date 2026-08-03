import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

export function resolveDataDir(): string {
  return process.env.PRELUDE_DATA_DIR ?? join(projectRoot, "data");
}

export function openDatabase(dataDir = resolveDataDir()): Database.Database {
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(dataDir, "artifacts"), { recursive: true });
  mkdirSync(join(dataDir, "exports"), { recursive: true });
  const db = new Database(join(dataDir, "prelude.db"));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

function migrate(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inceptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'drafting'
        CHECK(status IN ('drafting', 'accepted', 'exported')),
      brief TEXT NOT NULL DEFAULT '',
      target_workspace_path TEXT NOT NULL DEFAULT '',
      primer_url TEXT NOT NULL DEFAULT '',
      primer_user_id TEXT NOT NULL DEFAULT '',
      primer_project_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      inception_id INTEGER NOT NULL,
      path TEXT NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'markdown'
        CHECK(kind IN ('markdown', 'text', 'link')),
      body TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (inception_id) REFERENCES inceptions(id) ON DELETE CASCADE,
      UNIQUE(inception_id, path)
    );

    CREATE TABLE IF NOT EXISTS artifacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      inception_id INTEGER NOT NULL,
      filename TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      byte_size INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      stored_name TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (inception_id) REFERENCES inceptions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS primer_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      inception_id INTEGER NOT NULL,
      question TEXT NOT NULL,
      answer TEXT NOT NULL DEFAULT '',
      project_id TEXT NOT NULL DEFAULT '',
      evidence_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (inception_id) REFERENCES inceptions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bootstrap_exports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      inception_id INTEGER NOT NULL,
      version INTEGER NOT NULL,
      export_path TEXT NOT NULL,
      manifest_path TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      adopted_at INTEGER,
      adopted_by TEXT NOT NULL DEFAULT '',
      adoption_note TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (inception_id) REFERENCES inceptions(id) ON DELETE CASCADE,
      UNIQUE(inception_id, version)
    );

    CREATE TABLE IF NOT EXISTS discussion_topics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      inception_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      author_name TEXT NOT NULL DEFAULT '',
      include_in_context INTEGER NOT NULL DEFAULT 0
        CHECK(include_in_context IN (0, 1)),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (inception_id) REFERENCES inceptions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS discussion_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      topic_id INTEGER NOT NULL,
      inception_id INTEGER NOT NULL,
      body TEXT NOT NULL,
      author_name TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (topic_id) REFERENCES discussion_topics(id) ON DELETE CASCADE,
      FOREIGN KEY (inception_id) REFERENCES inceptions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_documents_inception
      ON documents(inception_id, path);
    CREATE INDEX IF NOT EXISTS idx_artifacts_inception
      ON artifacts(inception_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_primer_notes_inception
      ON primer_notes(inception_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_exports_inception
      ON bootstrap_exports(inception_id, version DESC);
    CREATE INDEX IF NOT EXISTS idx_discussion_topics_inception
      ON discussion_topics(inception_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_discussion_replies_topic
      ON discussion_replies(topic_id, created_at ASC);
  `);

  migrateLegacyPlanFields(db);
  migrateExportAdoptionFields(db);
  migrateDefaultServiceUrls(db);
}

/** Move only the former suite default; custom Primer endpoints remain unchanged. */
function migrateDefaultServiceUrls(db: Database.Database): void {
  const version = db.pragma("user_version", { simple: true }) as number;
  if (version >= 1) return;
  db.prepare("UPDATE inceptions SET primer_url = ? WHERE primer_url = ?")
    .run("http://127.0.0.1:8317", "http://127.0.0.1:8318");
  db.pragma("user_version = 1");
}

function migrateExportAdoptionFields(db: Database.Database): void {
  const columns = db.prepare("PRAGMA table_info(bootstrap_exports)").all() as { name: string }[];
  const names = new Set(columns.map((column) => column.name));
  if (!names.has("adopted_at")) {
    db.exec("ALTER TABLE bootstrap_exports ADD COLUMN adopted_at INTEGER");
  }
  if (!names.has("adopted_by")) {
    db.exec("ALTER TABLE bootstrap_exports ADD COLUMN adopted_by TEXT NOT NULL DEFAULT ''");
  }
  if (!names.has("adoption_note")) {
    db.exec("ALTER TABLE bootstrap_exports ADD COLUMN adoption_note TEXT NOT NULL DEFAULT ''");
  }
}

/** One-time move of the first fixed plan columns into freeform documents. */
function migrateLegacyPlanFields(db: Database.Database): void {
  const inceptionColumns = db.prepare("PRAGMA table_info(inceptions)").all() as { name: string }[];
  const names = new Set(inceptionColumns.map((column) => column.name));
  if (!names.has("prompt") && !names.has("intent")) return;

  if (!names.has("brief")) {
    db.exec("ALTER TABLE inceptions ADD COLUMN brief TEXT NOT NULL DEFAULT ''");
  }

  const documentColumns = db.prepare("PRAGMA table_info(documents)").all() as { name: string }[];
  if (!documentColumns.some((column) => column.name === "path")) {
    db.exec("ALTER TABLE documents ADD COLUMN path TEXT NOT NULL DEFAULT ''");
    const docs = db.prepare("SELECT id, title FROM documents WHERE path = ''").all() as Array<{ id: number; title: string }>;
    const update = db.prepare("UPDATE documents SET path = ? WHERE id = ?");
    for (const doc of docs) {
      const slug = doc.title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || `document-${doc.id}`;
      update.run(`${slug}.md`, doc.id);
    }
  }

  const rows = db.prepare("SELECT * FROM inceptions").all() as Array<Record<string, unknown>>;
  const insertDoc = db.prepare(`
    INSERT OR IGNORE INTO documents (
      inception_id, path, title, kind, body, created_at, updated_at
    ) VALUES (?, ?, ?, 'markdown', ?, ?, ?)
  `);
  const updateBrief = db.prepare("UPDATE inceptions SET brief = ? WHERE id = ? AND brief = ''");

  for (const row of rows) {
    const id = Number(row.id);
    const now = Date.now();
    const prompt = String(row.prompt ?? "");
    if (prompt.trim()) updateBrief.run(prompt, id);

    const legacy: Array<[string, string, string]> = [
      ["intent.md", "Intent", String(row.intent ?? "")],
      ["goals.md", "Goals", String(row.goals ?? "")],
      ["non-goals.md", "Non-goals", String(row.non_goals ?? "")],
      ["success-criteria.md", "Success criteria", String(row.success_criteria ?? "")],
      ["architecture.md", "Architecture", String(row.architecture_notes ?? "")],
      ["repository-structure.md", "Repository structure", String(row.repository_structure ?? "")],
      ["verified-commands.md", "Verified commands", String(row.verified_commands ?? "")],
      ["deployment.md", "Deployment assumptions", String(row.deployment_assumptions ?? "")],
      ["backlog.md", "Initial backlog", String(row.initial_backlog ?? "")],
    ];
    for (const [path, title, body] of legacy) {
      if (!body.trim()) continue;
      insertDoc.run(id, path, title, body, now, now);
    }
  }
}
