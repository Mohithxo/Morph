import fs from "fs";
import path from "path";
import { safeResolve, assertNotSensitive, GuardError } from "../safemode/guard.js";

const MAX_READ_BYTES = 25 * 1024 * 1024;
const MAX_TEXT_CHARS = 40_000;

const TEXT_EXTS = new Set([
  ".txt", ".md", ".csv", ".json", ".log", ".xml", ".yaml", ".yml", ".html",
  ".css", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".java", ".c",
  ".cpp", ".h", ".cs", ".go", ".rs", ".rb", ".php", ".sql", ".sh", ".ps1",
  ".bat", ".ini", ".toml", ".svg",
]);

/** Extract readable text from txt/pdf/docx/csv/json/code files. */
export async function extractTextFromFile(abs) {
  const ext = path.extname(abs).toLowerCase();
  const stat = fs.statSync(abs);
  if (!stat.isFile()) throw new GuardError("Not a file: " + abs);
  if (stat.size > MAX_READ_BYTES) {
    throw new GuardError(`File too large to read (${(stat.size / 1e6).toFixed(1)} MB, limit 25 MB).`);
  }
  if (ext === ".pdf") {
    const { PDFParse } = await import("pdf-parse");
    const parser = new PDFParse({ data: new Uint8Array(fs.readFileSync(abs)) });
    try {
      const result = await parser.getText();
      return result.text || "";
    } finally {
      await parser.destroy?.();
    }
  }
  if (ext === ".docx") {
    const mammoth = await import("mammoth");
    const r = await mammoth.extractRawText({ path: abs });
    return r.value || "";
  }
  if (TEXT_EXTS.has(ext) || ext === "") {
    return fs.readFileSync(abs, "utf8");
  }
  throw new GuardError(`Unsupported file type for text extraction: "${ext}"`);
}

export async function readFileSmart(p) {
  const abs = safeResolve(p);
  assertNotSensitive(abs);
  let text = await extractTextFromFile(abs);
  if (text.length > MAX_TEXT_CHARS) {
    text =
      text.slice(0, MAX_TEXT_CHARS) +
      `\n\n[... truncated: showing first ${MAX_TEXT_CHARS} of ${text.length} characters]`;
  }
  return `Contents of ${abs}:\n\n${text || "(empty file)"}`;
}

export function listFolder(p) {
  const abs = safeResolve(p || ".");
  if (!fs.existsSync(abs)) throw new GuardError("Folder does not exist: " + abs);
  const entries = fs.readdirSync(abs, { withFileTypes: true }).slice(0, 300);
  if (!entries.length) return `${abs} is empty.`;
  const lines = entries.map((e) => {
    if (e.isDirectory()) return `[dir]  ${e.name}`;
    let size = "";
    try {
      size = ` (${(fs.statSync(path.join(abs, e.name)).size / 1024).toFixed(1)} KB)`;
    } catch { /* ignore */ }
    return `[file] ${e.name}${size}`;
  });
  return `Contents of ${abs}:\n` + lines.join("\n");
}

export function writeFile(p, content) {
  const abs = safeResolve(p);
  assertNotSensitive(abs);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, String(content ?? ""), "utf8");
  return `Wrote ${Buffer.byteLength(String(content ?? ""))} bytes to ${abs}`;
}

export function createFolder(p) {
  const abs = safeResolve(p);
  fs.mkdirSync(abs, { recursive: true });
  return `Created folder ${abs}`;
}

export function copyPath(source, destination) {
  const src = safeResolve(source);
  const dst = safeResolve(destination);
  assertNotSensitive(src);
  if (!fs.existsSync(src)) throw new GuardError("Source does not exist: " + src);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
  return `Copied ${src} → ${dst}`;
}

export function movePath(source, destination) {
  const src = safeResolve(source);
  const dst = safeResolve(destination);
  assertNotSensitive(src);
  if (!fs.existsSync(src)) throw new GuardError("Source does not exist: " + src);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.renameSync(src, dst);
  return `Moved ${src} → ${dst}`;
}

export function renamePath(p, newName) {
  const src = safeResolve(p);
  if (!fs.existsSync(src)) throw new GuardError("Path does not exist: " + src);
  if (/[\\/]/.test(newName)) throw new GuardError("newName must be a plain name, not a path.");
  const dst = safeResolve(path.join(path.dirname(src), newName));
  fs.renameSync(src, dst);
  return `Renamed ${src} → ${dst}`;
}

export function deletePath(p) {
  const abs = safeResolve(p);
  if (!fs.existsSync(abs)) throw new GuardError("Path does not exist: " + abs);
  fs.rmSync(abs, { recursive: true, force: false });
  return `Deleted ${abs}`;
}

export function pathExists(p) {
  try {
    return fs.existsSync(safeResolve(p));
  } catch {
    return false;
  }
}
