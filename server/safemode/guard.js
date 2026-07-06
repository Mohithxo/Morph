import path from "path";
import { config } from "../config.js";

/** Thrown when Safe Mode blocks an operation. */
export class GuardError extends Error {}

// System-like directories that are always blocked (defense in depth — paths
// outside the safe dir are rejected anyway).
const BLOCKED_EXACT = new Set([
  "windows",
  "system32",
  "syswow64",
  "program files",
  "program files (x86)",
  "programdata",
  "library",
  "system",
  "usr",
  "etc",
  "root",
  "bin",
  "sbin",
  "boot",
  "dev",
  "proc",
  "sys",
  "var",
  "$recycle.bin",
  "system volume information",
  "appdata",
]);

const segments = (p) => String(p).split(/[\\/]+/).filter(Boolean);

/**
 * Resolve a user/model supplied path and enforce every Safe Mode path rule:
 *  - must live inside MORPH_SAFE_DIR (or an explicitly allowed extra root)
 *  - no system-like folder names, no folder containing system/windows/root
 *  - no hidden dot-folders/files below the safe root
 * Relative paths resolve inside the safe dir. Returns the absolute path.
 */
export function safeResolve(p) {
  if (typeof p !== "string" || !p.trim()) {
    throw new GuardError("A path is required.");
  }
  const roots = [config.SAFE_DIR, ...config.ALLOWED_PATHS];
  const abs = path.normalize(path.resolve(config.SAFE_DIR, p));

  const root = roots.find(
    (r) =>
      abs.toLowerCase() === r.toLowerCase() ||
      abs.toLowerCase().startsWith((r + path.sep).toLowerCase())
  );
  if (!root) {
    throw new GuardError(
      `Path is outside the safe working directory (${config.SAFE_DIR}). ` +
        `MORPH cannot access it. The user may add roots via MORPH_ALLOWED_PATHS in .env.`
    );
  }

  // Only inspect the part below the allowed root (the root itself is trusted).
  for (const seg of segments(abs.slice(root.length))) {
    const s = seg.toLowerCase();
    if (BLOCKED_EXACT.has(s)) {
      throw new GuardError(`Blocked system directory name in path: "${seg}"`);
    }
    if (s.includes("system") || s.includes("windows") || /\broot\b/.test(s)) {
      throw new GuardError(
        `Blocked: folder/file names containing "system", "windows" or "root" are not allowed ("${seg}").`
      );
    }
    if (s.startsWith(".")) {
      throw new GuardError(`Blocked: hidden dot files/folders are not allowed ("${seg}").`);
    }
  }
  return abs;
}

const SENSITIVE_WORDS = /(private|confidential|secret|password|credential)/i;

/**
 * SAFE MODE rule: files whose name or path suggests secrets must never be
 * read into, summarized by, or transmitted through any API call.
 */
export function isSensitivePath(p) {
  const str = String(p);
  if (SENSITIVE_WORDS.test(str)) return true;
  // "env" as a standalone token in any path segment (.env, env.local, my_env, …)
  return segments(str).some((seg) => {
    const tokens = seg.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return tokens.includes("env") || tokens.includes("dotenv");
  });
}

export function assertNotSensitive(p) {
  if (isSensitivePath(p)) {
    throw new GuardError(
      "This file's name suggests it contains sensitive data (private/confidential/secret/password/credentials/env). " +
        "Safe Mode forbids reading, sharing, or transmitting it."
    );
  }
}
