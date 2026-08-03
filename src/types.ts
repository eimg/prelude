export const DEFAULT_PORT = 8318;
export const DEFAULT_PRIMER_URL = "http://127.0.0.1:8317";

export const BOOTSTRAP_SCHEMA_VERSION = "prelude.bootstrap.v1" as const;

export type InceptionStatus = "drafting" | "accepted" | "exported";

export interface Inception {
  id: number;
  name: string;
  status: InceptionStatus;
  /** Freeform opening brief — not a fixed plan schema. */
  brief: string;
  targetWorkspacePath: string;
  primerUrl: string;
  primerUserId: string;
  primerProjectId: string;
  documentCount: number;
  artifactCount: number;
  primerNoteCount: number;
  latestExportVersion?: number;
  createdAt: number;
  updatedAt: number;
}

export interface InceptionInput {
  name: string;
  brief?: string;
  targetWorkspacePath?: string;
  primerUrl?: string;
  primerUserId?: string;
  primerProjectId?: string;
}

export type InceptionUpdate = Partial<InceptionInput> & {
  status?: InceptionStatus;
};

export type DocumentKind = "markdown" | "text" | "link";

export interface Document {
  id: number;
  inceptionId: number;
  /** Freeform relative path within the inception doc tree, e.g. `architecture/overview.md`. */
  path: string;
  title: string;
  kind: DocumentKind;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export interface DocumentInput {
  path: string;
  title: string;
  kind?: DocumentKind;
  body?: string;
}

export interface Artifact {
  id: number;
  inceptionId: number;
  filename: string;
  mediaType: string;
  byteSize: number;
  note: string;
  storedName: string;
  createdAt: number;
}

export interface PrimerNote {
  id: number;
  inceptionId: number;
  question: string;
  answer: string;
  projectId: string;
  evidenceJson: string;
  createdAt: number;
}

/** Human discussion thread scoped to an inception. */
export interface DiscussionTopic {
  id: number;
  inceptionId: number;
  title: string;
  body: string;
  authorName: string;
  /** When true, the whole topic thread is included in author inventory / bootstrap context. */
  includeInContext: boolean;
  replyCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface DiscussionReply {
  id: number;
  topicId: number;
  inceptionId: number;
  body: string;
  authorName: string;
  createdAt: number;
}

export interface DiscussionTopicDetail extends DiscussionTopic {
  replies: DiscussionReply[];
}

export interface DiscussionTopicInput {
  title: string;
  body?: string;
  authorName?: string;
  includeInContext?: boolean;
}

export interface DiscussionReplyInput {
  body: string;
  authorName?: string;
}

export interface BootstrapExport {
  id: number;
  inceptionId: number;
  version: number;
  exportPath: string;
  manifestPath: string;
  createdAt: number;
  /** Null while available for Helix (or any consumer) to adopt. */
  adoptedAt: number | null;
  adoptedBy: string;
  adoptionNote: string;
  adoptionStatus: "available" | "adopted";
}

/** Catalog row for remote bootstrap consumers (Helix picker). */
export interface BootstrapExportCatalogItem extends BootstrapExport {
  inceptionName: string;
  /** Short glance text — inception brief at export time / current brief. */
  summary: string;
}

export interface RecommendedDocument {
  path: string;
  title: string;
  description: string;
}

export interface BootstrapDocument {
  id: number;
  path: string;
  title: string;
  kind: DocumentKind;
  body: string;
}

export interface BootstrapArtifactRef {
  id: number;
  filename: string;
  mediaType: string;
  byteSize: number;
  note: string;
  relativePath: string;
}

export interface BootstrapPrimerNote {
  id: number;
  question: string;
  answer: string;
  projectId: string;
  evidence: unknown;
  createdAt: number;
}

/** Opt-in discussion posts included in bootstrap when flagged for context. */
export interface BootstrapDiscussion {
  topicId: number;
  title: string;
  authorName: string;
  body: string;
  createdAt: number;
  replies: Array<{
    id: number;
    authorName: string;
    body: string;
    createdAt: number;
  }>;
}

/** Helix bootstrap pickup contract — plan is freeform docs + brief. */
export interface BootstrapManifest {
  schemaVersion: typeof BOOTSTRAP_SCHEMA_VERSION;
  inceptionId: number;
  name: string;
  version: number;
  acceptedAt: number;
  exportedAt: number;
  /** Absolute path of this export directory under Prelude's data folder. */
  exportPath: string;
  brief: string;
  documents: BootstrapDocument[];
  artifacts: BootstrapArtifactRef[];
  primerNotes: BootstrapPrimerNote[];
  /** Discussion topics marked includeInContext (full thread). */
  discussions: BootstrapDiscussion[];
  files: {
    indexMarkdown: string;
    documentsDir: string;
    artifactsDir: string;
    primerDir: string;
    discussionsDir: string;
  };
}

export interface PreludeStatus {
  ok: true;
  service: "prelude";
  dataDir: string;
  exportsDir: string;
  defaultPrimerUrl: string;
  authorMode?: "openrouter" | "fake";
  authorModel?: string;
}

export interface InceptionDetail {
  inception: Inception;
  documents: Document[];
  artifacts: Artifact[];
  primerNotes: PrimerNote[];
  discussions: DiscussionTopicDetail[];
  steeringDecisions: Array<{
    decisionId: string;
    resolution: "approve" | "reject" | "request_revision" | "defer" | "escalate" | "cancel";
    rationale: string;
    decidedAt: string;
    actor: { displayName: string };
    receiptStatus: "recorded" | "stale";
  }>;
  exports: BootstrapExport[];
  recommendations: RecommendedDocument[];
  dataDir: string;
  exportsDir: string;
}
