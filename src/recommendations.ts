import type { RecommendedDocument } from "./types.js";

/**
 * Suggested starting documents — not required. Operators and the author agent
 * may create any path/structure they need.
 */
export const RECOMMENDED_DOCUMENTS: RecommendedDocument[] = [
  {
    path: "intent.md",
    title: "Intent",
    description: "What this project is for and who it serves",
  },
  {
    path: "goals.md",
    title: "Goals",
    description: "Outcomes that would make the first version successful",
  },
  {
    path: "non-goals.md",
    title: "Non-goals",
    description: "Explicitly out of scope for the initial bootstrap",
  },
  {
    path: "success-criteria.md",
    title: "Success criteria",
    description: "How you will know the foundation is good enough",
  },
  {
    path: "architecture.md",
    title: "Architecture",
    description: "Major components, boundaries, and tech choices",
  },
  {
    path: "repository-structure.md",
    title: "Repository structure",
    description: "Expected folders, packages, and layout after bootstrap",
  },
  {
    path: "verified-commands.md",
    title: "Verified commands",
    description: "Commands Helix should treat as the local verification gate",
  },
  {
    path: "deployment.md",
    title: "Deployment assumptions",
    description: "Runtime, hosting, and environment expectations",
  },
  {
    path: "backlog.md",
    title: "Initial backlog",
    description: "First issues or milestones after the repo exists",
  },
];

export function normalizeDocumentPath(value: string): string {
  const cleaned = value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/");
  if (!cleaned) throw new Error("document path is required");
  if (cleaned.includes("..") || cleaned.split("/").some((part) => part === "." || part === "")) {
    throw new Error("document path must be a relative path without .. segments");
  }
  return cleaned;
}
