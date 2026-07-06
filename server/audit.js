import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { getDb } from "./db.js";

// SAFE MODE rule: the audit log is append-only. MORPH exposes no API, tool, or
// code path that can modify or delete entries in morph_audit_log.

const FALLBACK = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "data",
  "audit-fallback.jsonl"
);

/**
 * Write one audit entry. Never throws (auditing must not break the app),
 * but always records somewhere: MongoDB morph_audit_log, else local JSONL.
 * entry: { actionType, detail, risk, status, prompt, note? }
 */
export async function audit(entry) {
  const doc = { timestamp: new Date(), ...entry };
  try {
    const db = getDb();
    if (db) {
      await db.collection("morph_audit_log").insertOne(doc);
      return;
    }
  } catch {
    /* fall through to file */
  }
  try {
    fs.mkdirSync(path.dirname(FALLBACK), { recursive: true });
    fs.appendFileSync(FALLBACK, JSON.stringify(doc) + "\n");
  } catch {
    /* never throw from audit */
  }
}
