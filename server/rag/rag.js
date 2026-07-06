import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { config } from "../config.js";
import { extractTextFromFile } from "../tools/files.js";
import { assertNotSensitive } from "../safemode/guard.js";

// RAG pipeline: LangChain text splitter + local transformer embeddings →
// Chroma vector DB. Falls back to an in-process vector store when the Chroma
// server is unreachable, and to keyword scoring when embeddings can't load.
// Chunks are always mirrored to data/chunks.json so the fallback stores can
// re-hydrate across restarts.

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "data");
const CHUNK_FILE = path.join(DATA_DIR, "chunks.json");

let chunks = loadChunks(); // [{text, source}]
let vectorStore = null;
let storeKind = "uninitialized"; // chroma | memory | keyword
let initPromise = null;

function loadChunks() {
  try {
    return JSON.parse(fs.readFileSync(CHUNK_FILE, "utf8"));
  } catch {
    return [];
  }
}

function persistChunks() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(CHUNK_FILE, JSON.stringify(chunks));
  } catch {
    /* non-fatal */
  }
}

async function makeSplitter() {
  try {
    const { RecursiveCharacterTextSplitter } = await import("@langchain/textsplitters");
    const s = new RecursiveCharacterTextSplitter({ chunkSize: 1000, chunkOverlap: 150 });
    return (text) => s.splitText(text);
  } catch {
    // naive fallback splitter
    return async (text) => {
      const out = [];
      for (let i = 0; i < text.length; i += 850) out.push(text.slice(i, i + 1000));
      return out;
    };
  }
}

async function makeEmbeddings() {
  let mod;
  try {
    mod = await import("@langchain/community/embeddings/huggingface_transformers");
  } catch {
    mod = await import("@langchain/community/embeddings/hf_transformers");
  }
  const Embeddings = mod.HuggingFaceTransformersEmbeddings;
  return new Embeddings({ model: "Xenova/all-MiniLM-L6-v2" });
}

async function init() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const embeddings = await makeEmbeddings();
      // Prefer a running Chroma server
      try {
        const hb = await fetch(config.CHROMA_URL + "/api/v2/heartbeat").catch(() =>
          fetch(config.CHROMA_URL + "/api/v1/heartbeat")
        );
        if (!hb || !hb.ok) throw new Error("no heartbeat");
        const { Chroma } = await import("@langchain/community/vectorstores/chroma");
        vectorStore = new Chroma(embeddings, {
          collectionName: "morph_docs",
          url: config.CHROMA_URL,
        });
        storeKind = "chroma";
        console.log("RAG: using Chroma at " + config.CHROMA_URL);
        return;
      } catch {
        const { MemoryVectorStore } = await import("langchain/vectorstores/memory");
        vectorStore = new MemoryVectorStore(embeddings);
        storeKind = "memory";
        if (chunks.length) {
          await vectorStore.addDocuments(
            chunks.map((c) => ({ pageContent: c.text, metadata: { source: c.source } }))
          );
        }
        console.log("RAG: Chroma unreachable — using in-process vector store (" + chunks.length + " chunks re-hydrated)");
      }
    } catch (e) {
      storeKind = "keyword";
      console.warn("RAG: embeddings unavailable (" + (e.message || e) + ") — using keyword search fallback.");
    }
  })();
  return initPromise;
}

/** Ingest a document: extract → split → embed → store. Returns {chunks, store}. */
export async function ingestFile(absPath, displayName) {
  assertNotSensitive(absPath);
  await init();
  const text = (await extractTextFromFile(absPath)).trim();
  if (!text) throw new Error("No readable text found in the document.");
  const split = await makeSplitter();
  const parts = await split(text);
  const source = displayName || path.basename(absPath);

  chunks.push(...parts.map((t) => ({ text: t, source })));
  persistChunks();

  if (vectorStore) {
    await vectorStore.addDocuments(
      parts.map((t) => ({ pageContent: t, metadata: { source } }))
    );
  }
  return { chunks: parts.length, store: storeKind, source };
}

/** Retrieve the most relevant chunks for a question. */
export async function searchDocs(query) {
  await init();
  if (!chunks.length && storeKind !== "chroma") {
    return "No documents have been uploaded yet. Ask the user to upload a PDF or document first.";
  }
  let hits = [];
  if (vectorStore) {
    try {
      const docs = await vectorStore.similaritySearch(String(query || ""), 4);
      hits = docs.map((d) => ({ text: d.pageContent, source: d.metadata?.source }));
    } catch (e) {
      console.warn("RAG similaritySearch failed, using keyword fallback:", e.message);
    }
  }
  if (!hits.length) hits = keywordSearch(query);
  if (!hits.length) return "No relevant passages found in the uploaded documents.";
  return hits
    .map((h, i) => `[${i + 1}] (from ${h.source || "unknown"})\n${h.text}`)
    .join("\n\n---\n\n")
    .slice(0, 12_000);
}

function keywordSearch(query) {
  const terms = String(query || "")
    .toLowerCase()
    .split(/\W+/)
    .filter((t) => t.length > 2);
  if (!terms.length) return [];
  return chunks
    .map((c) => {
      const lower = c.text.toLowerCase();
      const score = terms.reduce((s, t) => s + (lower.includes(t) ? 1 : 0), 0);
      return { ...c, score };
    })
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);
}

export function ragStatus() {
  return { store: storeKind, chunks: chunks.length };
}
