import express from "express";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import multer from "multer";
import { Readable } from "stream";
import { config, assertConfig } from "./config.js";
import { connectMongo, getHistory, saveMessage, mongoAvailable } from "./db.js";
import { audit } from "./audit.js";
import { activity } from "./events.js";
import { safeResolve, isSensitivePath } from "./safemode/guard.js";
import { confirmations } from "./safemode/confirmations.js";
import { sessionLock } from "./safemode/sessionLock.js";
import { runAgent } from "./agent/agent.js";
import { ingestFile, ragStatus } from "./rag/rag.js";
import { ttsFetch } from "./voice/elevenlabs.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: "30mb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

// running agent runs, abortable by the panic button
const activeRuns = new Set();

// ---------------------------------------------------------------- activity SSE
app.get("/api/events", (req, res) => activity.addClient(req, res));

// ---------------------------------------------------------------- status
app.get("/api/status", (req, res) => {
  res.json({
    locked: sessionLock.check(),
    model: config.MODEL,
    safeDir: config.SAFE_DIR,
    mongo: mongoAvailable(),
    rag: ragStatus(),
    hasElevenLabs: !!config.ELEVENLABS_API_KEY,
    hasTavily: !!config.TAVILY_API_KEY,
    pendingConfirmations: confirmations.count(),
  });
});

// ---------------------------------------------------------------- unlock
app.post("/api/unlock", async (req, res) => {
  const ok = sessionLock.unlock(req.body?.name);
  await audit({
    actionType: "session_unlock",
    detail: ok ? "unlocked" : "wrong name",
    risk: "low",
    status: ok ? "approved" : "blocked",
    prompt: "(lock screen)",
  });
  activity.emit({
    kind: "session",
    risk: "low",
    text: ok ? "Session unlocked" : "Failed unlock attempt",
    status: ok ? "ok" : "blocked",
  });
  res.json({ ok });
});

// ---------------------------------------------------------------- confirmations
app.post("/api/confirm", (req, res) => {
  const { id, approved, confirmText } = req.body || {};
  sessionLock.touch();
  const result = confirmations.resolve(id, approved, confirmText);
  res.json(result);
});

// ---------------------------------------------------------------- panic button
app.post("/api/panic", async (req, res) => {
  for (const c of activeRuns) c.abort();
  confirmations.panic();
  await audit({
    actionType: "panic",
    detail: "panic button pressed — all operations aborted, pending confirmations cancelled",
    risk: "high",
    status: "approved",
    prompt: "(panic button)",
  });
  activity.emit({ kind: "panic", risk: "high", text: "🛑 PANIC — all operations stopped", status: "blocked" });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- history
app.get("/api/history", async (req, res) => res.json(await getHistory(50)));

// ---------------------------------------------------------------- safe-dir file serving (read-only, guarded)
app.get(/^\/safe\/(.*)/, (req, res) => {
  try {
    const rel = decodeURIComponent(req.params[0] || "");
    const abs = safeResolve(rel);
    if (isSensitivePath(abs)) return res.status(403).send("blocked by Safe Mode");
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return res.status(404).send("not found");
    res.sendFile(abs);
  } catch {
    res.status(403).send("blocked by Safe Mode");
  }
});

// ---------------------------------------------------------------- document upload + RAG ingest
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(config.SAFE_DIR, "uploads");
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) =>
      cb(null, `${Date.now()}-${file.originalname.replace(/[^\w.\- ]+/g, "_")}`),
  }),
  limits: { fileSize: 30 * 1024 * 1024 },
});

app.post("/api/upload", upload.single("file"), async (req, res) => {
  try {
    sessionLock.touch();
    const f = req.file;
    if (!f) return res.status(400).json({ error: "no file received" });
    await audit({
      actionType: "document_upload",
      detail: f.path,
      risk: "low",
      status: "approved",
      prompt: "(upload)",
    });
    const info = await ingestFile(f.path, f.originalname);
    activity.emit({
      kind: "upload",
      risk: "low",
      text: `Ingested "${f.originalname}" — ${info.chunks} chunks → ${info.store} store`,
      status: "ok",
    });
    res.json({ ok: true, ...info });
  } catch (e) {
    activity.emit({ kind: "upload", risk: "low", text: `Upload failed: ${e.message}`, status: "error" });
    res.status(500).json({ error: String(e.message || e) });
  }
});

// ---------------------------------------------------------------- ElevenLabs TTS proxy
app.post("/api/tts", async (req, res) => {
  try {
    const text = String(req.body?.text || "").trim();
    if (!text) return res.status(400).json({ error: "no text" });
    await audit({
      actionType: "api_call",
      detail: "elevenlabs text-to-speech",
      risk: "low",
      status: "approved",
      prompt: text.slice(0, 120),
    });
    const r = await ttsFetch(text);
    res.setHeader("Content-Type", "audio/mpeg");
    Readable.fromWeb(r.body).pipe(res);
  } catch (e) {
    if (e.noKey) return res.status(503).json({ error: "no ElevenLabs key", fallback: true });
    res.status(500).json({ error: String(e.message || e) });
  }
});

// ---------------------------------------------------------------- chat (NDJSON stream)
app.post("/api/chat", async (req, res) => {
  const { message, images } = req.body || {};
  if (!message && !(Array.isArray(images) && images.length)) {
    return res.status(400).json({ error: "empty message" });
  }
  res.setHeader("Content-Type", "application/x-ndjson");
  res.setHeader("Cache-Control", "no-cache");
  const send = (ev) => {
    try {
      res.write(JSON.stringify(ev) + "\n");
    } catch {
      /* client gone */
    }
  };

  const controller = new AbortController();
  activeRuns.add(controller);
  req.on("close", () => activeRuns.delete(controller));
  sessionLock.check();
  sessionLock.touch();

  const prompt = message || "(image attached)";
  try {
    const history = await getHistory(30);
    await saveMessage("user", prompt);
    await audit({
      actionType: "api_call",
      detail: `anthropic /v1/messages (${config.MODEL})`,
      risk: "low",
      status: "approved",
      prompt: prompt.slice(0, 300),
    });
    const finalText = await runAgent({
      history,
      userText: message || "",
      images: images || [],
      send,
      signal: controller.signal,
      prompt,
    });
    if (finalText) await saveMessage("assistant", finalText);
    send({ type: "done", locked: sessionLock.check() });
  } catch (e) {
    if (controller.signal.aborted) {
      send({ type: "error", message: "Stopped — panic button pressed." });
    } else {
      send({ type: "error", message: String(e.message || e) });
    }
  } finally {
    activeRuns.delete(controller);
    res.end();
  }
});

// ---------------------------------------------------------------- boot
async function start() {
  assertConfig();
  for (const d of ["", "uploads", "screenshots", "output"]) {
    fs.mkdirSync(path.join(config.SAFE_DIR, d), { recursive: true });
  }
  await connectMongo();
  app.listen(config.PORT, () => {
    console.log(`\n  MORPH is ready → http://localhost:${config.PORT}`);
    console.log(`  Model:    ${config.MODEL}`);
    console.log(`  Safe dir: ${config.SAFE_DIR}`);
    console.log(`  MongoDB:  ${mongoAvailable() ? "connected" : "FILE FALLBACK"}\n`);
  });
}
start();
