import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type Database from "better-sqlite3";
import {
  BOOTSTRAP_SCHEMA_VERSION,
  type BootstrapExport,
  type BootstrapManifest,
  type Inception,
} from "./types.js";
import {
  createExportRecord,
  listArtifacts,
  listDocuments,
  listPrimerNotes,
  nextExportVersion,
  updateInception,
} from "./store.js";

export function exportBootstrap(
  db: Database.Database,
  inception: Inception,
  dataDir: string,
): { exportRecord: BootstrapExport; manifest: BootstrapManifest } {
  const documents = listDocuments(db, inception.id);
  if (!inception.brief.trim() && documents.length === 0) {
    throw new Error("Add a brief or at least one document before exporting");
  }

  const version = nextExportVersion(db, inception.id);
  const exportDir = join(dataDir, "exports", String(inception.id), `v${version}`);
  const documentsDir = join(exportDir, "documents");
  const artifactsDir = join(exportDir, "artifacts");
  const primerDir = join(exportDir, "primer");
  mkdirSync(documentsDir, { recursive: true });
  mkdirSync(artifactsDir, { recursive: true });
  mkdirSync(primerDir, { recursive: true });

  const artifacts = listArtifacts(db, inception.id);
  const primerNotes = listPrimerNotes(db, inception.id);
  const acceptedAt = Date.now();

  writeFileSync(join(exportDir, "INDEX.md"), renderIndexMarkdown(inception, documents), "utf8");

  for (const document of documents) {
    const target = join(documentsDir, document.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, document.body, "utf8");
  }

  const artifactRefs = artifacts.map((artifact) => {
    const relativePath = `artifacts/${artifact.filename}`;
    copyFileSync(
      join(dataDir, "artifacts", artifact.storedName),
      join(artifactsDir, artifact.filename),
    );
    return {
      id: artifact.id,
      filename: artifact.filename,
      mediaType: artifact.mediaType,
      byteSize: artifact.byteSize,
      note: artifact.note,
      relativePath,
    };
  });

  const primerPayload = primerNotes.map((note) => {
    let evidence: unknown = [];
    try {
      evidence = JSON.parse(note.evidenceJson);
    } catch {
      evidence = note.evidenceJson;
    }
    const payload = {
      id: note.id,
      question: note.question,
      answer: note.answer,
      projectId: note.projectId,
      evidence,
      createdAt: note.createdAt,
    };
    writeFileSync(
      join(primerDir, `note-${note.id}.json`),
      JSON.stringify(payload, null, 2),
      "utf8",
    );
    return payload;
  });

  const manifest: BootstrapManifest = {
    schemaVersion: BOOTSTRAP_SCHEMA_VERSION,
    inceptionId: inception.id,
    name: inception.name,
    version,
    acceptedAt,
    exportedAt: acceptedAt,
    exportPath: exportDir,
    brief: inception.brief,
    documents: documents.map((document) => ({
      id: document.id,
      path: document.path,
      title: document.title,
      kind: document.kind,
      body: document.body,
    })),
    artifacts: artifactRefs,
    primerNotes: primerPayload,
    files: {
      indexMarkdown: "INDEX.md",
      documentsDir: "documents",
      artifactsDir: "artifacts",
      primerDir: "primer",
    },
  };

  const manifestPath = join(exportDir, "bootstrap.json");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

  const exportRecord = createExportRecord(db, inception.id, {
    version,
    exportPath: exportDir,
    manifestPath,
  });
  updateInception(db, inception.id, { status: "exported" });

  return { exportRecord, manifest };
}

export function renderIndexMarkdown(
  inception: Inception,
  documents: Array<{ path: string; title: string }>,
): string {
  const listing = documents.length
    ? documents.map((doc) => `- [${doc.title}](documents/${doc.path}) — \`${doc.path}\``).join("\n")
    : "_No documents yet._";
  return [
    `# ${inception.name}`,
    "",
    "Bootstrap artifacts for Helix. Stored under Prelude's local data directory.",
    "",
    "## Brief",
    "",
    inception.brief.trim() || "_Empty._",
    "",
    "## Documents",
    "",
    listing,
    "",
  ].join("\n");
}
