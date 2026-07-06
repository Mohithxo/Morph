import { MongoClient } from "mongodb";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { config } from "./config.js";

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
const MSG_FALLBACK = path.join(DATA_DIR, "messages-fallback.jsonl");

let db = null;

export async function connectMongo() {
  try {
    const client = new MongoClient(config.MONGODB_URI, {
      serverSelectionTimeoutMS: 3000,
    });
    await client.connect();
    db = client.db(config.MONGODB_DB);
    await db.command({ ping: 1 });
    console.log(`MongoDB connected (${config.MONGODB_DB})`);
  } catch (e) {
    db = null;
    console.warn(
      `[WARN] MongoDB unavailable (${e.message}) — conversation memory and audit log fall back to local files in /data.`
    );
  }
}

export function getDb() {
  return db;
}

export function mongoAvailable() {
  return !!db;
}

export async function saveMessage(role, content) {
  const doc = { sessionId: "default", role, content, ts: new Date() };
  try {
    if (db) {
      await db.collection("morph_messages").insertOne(doc);
      return;
    }
  } catch {
    /* fall through to file */
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(MSG_FALLBACK, JSON.stringify(doc) + "\n");
  } catch {
    /* last resort: drop */
  }
}

export async function getHistory(limit = 30) {
  try {
    if (db) {
      const rows = await db
        .collection("morph_messages")
        .find({ sessionId: "default" })
        .sort({ ts: -1 })
        .limit(limit)
        .toArray();
      return rows.reverse().map(({ role, content }) => ({ role, content }));
    }
  } catch {
    /* fall through */
  }
  try {
    if (!fs.existsSync(MSG_FALLBACK)) return [];
    const lines = fs.readFileSync(MSG_FALLBACK, "utf8").trim().split("\n");
    return lines
      .slice(-limit)
      .map((l) => {
        try {
          const { role, content } = JSON.parse(l);
          return { role, content };
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}
