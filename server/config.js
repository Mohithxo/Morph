import "dotenv/config";
import path from "path";
import os from "os";

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

export const config = {
  PORT: num(process.env.PORT, 3000),
  MODEL: process.env.MORPH_MODEL || "claude-sonnet-4-6",

  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || "",
  TAVILY_API_KEY: process.env.TAVILY_API_KEY || "",
  ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY || "",
  ELEVENLABS_VOICE_ID: process.env.ELEVENLABS_VOICE_ID || "21m00Tcm4TlvDq8ikWAM",

  MONGODB_URI: process.env.MONGODB_URI || "mongodb://127.0.0.1:27017",
  MONGODB_DB: process.env.MONGODB_DB || "morph",

  // ---- SAFE MODE ----
  SAFE_DIR: path.resolve(
    process.env.MORPH_SAFE_DIR || path.join(os.homedir(), "Desktop", "MORPH")
  ),
  ALLOWED_PATHS: (process.env.MORPH_ALLOWED_PATHS || "")
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => path.resolve(p)),
  USER_NAME: process.env.MORPH_USER_NAME || "Mohith",
  IDLE_LOCK_MINUTES: num(process.env.MORPH_IDLE_LOCK_MINUTES, 30),

  CHROMA_URL: process.env.CHROMA_URL || "http://127.0.0.1:8000",
};

export function assertConfig() {
  if (!config.ANTHROPIC_API_KEY) {
    console.warn(
      "\n[WARN] ANTHROPIC_API_KEY is not set — chat will fail until you add it to .env\n"
    );
  }
  if (!config.TAVILY_API_KEY) {
    console.warn("[info] TAVILY_API_KEY not set — web search tool disabled.");
  }
  if (!config.ELEVENLABS_API_KEY) {
    console.warn(
      "[info] ELEVENLABS_API_KEY not set — voice output falls back to browser TTS."
    );
  }
}
