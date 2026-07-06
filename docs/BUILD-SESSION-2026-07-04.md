# MORPH — Build Session Log (2026-07-04)

Record of the Claude Code session that designed, built, and verified this project.

## What was requested

Build **MORPH** (Mohith's Omni-purpose Reasoning and Personal Helper): a local personal AI assistant with Claude chat (streaming), persistent MongoDB memory, voice in/out, autonomous web search, document RAG, vision, code assistance, Windows computer control, and a strict always-on **Safe Mode** (path jail, risk-classified confirmations, audit log, session lock, activity feed, panic button).

## Architecture decisions

| Decision | Choice | Why |
|---|---|---|
| Runtime / stack | Node.js ESM + Express 5, vanilla-JS frontend | No build step; single `npm start` |
| Model | `claude-sonnet-4-6`, adaptive thinking | As specified; adaptive thinking is the recommended mode for 4.6 |
| Agent loop | Manual streaming loop (`client.messages.stream` + `finalMessage()`) | Required for human-in-the-loop confirmation gates mid-loop |
| Chat transport | POST `/api/chat` streaming NDJSON events | Word-by-word streaming + structured events (tool, confirm, screenshot) on one stream |
| Memory | MongoDB `morph_messages` (file fallback in `data/`) | Persists across sessions; last 30 messages loaded per turn |
| Audit | MongoDB `morph_audit_log`, append-only, file fallback | No delete/update code path exists anywhere |
| RAG | LangChain splitter → local `@huggingface/transformers` embeddings (Xenova/all-MiniLM-L6-v2) → Chroma; in-process vector store fallback; keyword-search last resort | Works offline and without a Chroma server; chunks mirrored to `data/chunks.json` |
| Voice | Web Speech API (input) + ElevenLabs proxy (output) with browser-TTS fallback | |
| Confirmations | Server-side pending-promise map; high risk requires typed `CONFIRM` validated **server-side** | UI cannot bypass |
| Risk levels | low = read/list/open · medium = create/write/screenshot/pdf · high = delete/move/rename/overwrite/terminal | Overwrite of an existing file auto-escalates to high |
| Terminal | cwd pinned to safe dir, 30s timeout, network commands (curl/wget/ssh/ping/IWR…) rejected | Safe Mode "no network from computer control" |
| Session lock | 30-min idle → locked; unlock = type `MORPH_USER_NAME` | |
| Panic | Aborts all AbortControllers + cancels pending confirmations + audit entry | |

## Files created

```
server/index.js                 Express app + all routes (chat, upload, tts, confirm, panic, unlock, events, /safe)
server/config.js                env config, safe-dir default Desktop\MORPH
server/db.js, audit.js          Mongo memory + append-only audit (file fallbacks)
server/events.js                SSE activity feed
server/safemode/guard.js        path jail, system-dir + hidden-dir blocklist, sensitive-file detection
server/safemode/confirmations.js  confirmation engine (typed CONFIRM for high risk)
server/safemode/sessionLock.js  30-min idle lock
server/agent/agent.js           Claude streaming agentic loop
server/agent/tools.js           15-tool registry + risk classification + enforcement pipeline
server/tools/{files,apps,terminal,web,screenshot,pdf}.js
server/rag/rag.js               ingest + retrieval with Chroma/memory/keyword tiers
server/voice/elevenlabs.js      TTS proxy
public/{index.html,styles.css,app.js}  chat UI, mic, TTS, confirm cards, feed, lock, panic
```

## Issues hit & fixes

1. **npm ERESOLVE**: `@langchain/community@1.x` demanded `@langchain/core@1.x` while `langchain@0.3` wanted core 0.3 → pinned the whole 0.3 line; a second optional-peer conflict (better-sqlite3/typeorm) required `--legacy-peer-deps`. Reinstalls should keep that flag.
2. **pdf-parse v2**: npm installed v2, which replaced the v1 function API with a `PDFParse` class → `extractTextFromFile` uses `new PDFParse({data}).getText()`.
3. **Embeddings package**: `@langchain/community@0.3.59`'s `huggingface_transformers` module imports `@huggingface/transformers` (not the older `@xenova/transformers`) → installed it; server restart required because the failed init was memoized.

## Verified working

- Server boot; MongoDB connected (`morph` db)
- `/safe` file serving; path traversal → blocked; sensitive filename (`my-passwords.txt`) → blocked
- Unlock: wrong name rejected, "Mohith" accepted
- Document upload → LangChain split → local embeddings → in-process store (Chroma not running) → semantic retrieval returned the right passage

## Remaining setup (user)

- Add `ANTHROPIC_API_KEY` to `.env` (chat is dead without it); optional `TAVILY_API_KEY`, `ELEVENLABS_API_KEY`
- Optional: run MongoDB (already running) and `chroma run` for the Chroma store
- `data/chunks.json` contains a few duplicate test chunks from debugging — delete for a clean slate
- Start: `npm start` → http://localhost:3000

---
*Tip: the full interactive transcript of this session is stored by Claude Code itself — run `claude --resume` in this folder to reopen it.*
