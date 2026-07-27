import { spawn } from "node:child_process";
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { join, normalize, relative, resolve, sep } from "node:path";
import type { Response } from "express";

/** Resolve a path under an export dir; reject traversal. */
export function resolveExportFile(exportDir: string, relativePath: string): string | undefined {
  const root = resolve(exportDir);
  const cleaned = relativePath.replace(/^\/+/, "").replaceAll("\\", "/");
  if (!cleaned || cleaned.includes("\0") || cleaned.split("/").includes("..")) {
    return undefined;
  }
  const target = resolve(root, cleaned);
  const rel = relative(root, target);
  if (rel.startsWith("..") || rel.includes(`..${sep}`) || normalize(rel).startsWith("..")) {
    return undefined;
  }
  if (!existsSync(target) || !statSync(target).isFile()) return undefined;
  return target;
}

export function listExportFiles(exportDir: string): string[] {
  const root = resolve(exportDir);
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(relative(root, full).split(sep).join("/"));
    }
  };
  walk(root);
  return out.sort();
}

export function sendExportFile(res: Response, filePath: string): void {
  res.sendFile(filePath);
}

/** Stream a gzipped tar of the export directory (requires system `tar`). */
export function streamExportPackage(res: Response, exportDir: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const root = resolve(exportDir);
    if (!existsSync(root) || !statSync(root).isDirectory()) {
      reject(new Error("Export directory not found"));
      return;
    }
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("Content-Disposition", 'attachment; filename="bootstrap-export.tgz"');
    const child = spawn("tar", ["-czf", "-", "-C", root, "."], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.stdout.pipe(res);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(stderr.trim() || `tar exited with code ${code}`));
    });
  });
}

export function createReadStreamSafe(filePath: string) {
  return createReadStream(filePath);
}
