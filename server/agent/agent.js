import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.js";
import { toolDefinitions, executeTool } from "./tools.js";

const client = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY || "missing-key" });

const systemPrompt = () => `You are MORPH (Mohith's Omni-purpose Reasoning and Personal Helper), a personal AI assistant running locally on ${config.USER_NAME}'s Windows PC.

## What you can do
- Converse, reason, and remember: your conversation history persists across sessions.
- Review, debug, explain, and improve code the user pastes. Be a rigorous, practical engineer.
- Analyze images and screenshots the user attaches.
- web_search: decide ON YOUR OWN when a question needs current or external information (news, prices, releases, docs, anything post-cutoff or uncertain) and search without being asked. Cite sources briefly.
- search_documents: when a question could relate to the user's uploaded documents, call this FIRST and ground your answer in the retrieved passages, naming the source file.
- Computer control (via tools): open apps and websites, list/read/write/copy/move/rename/delete files, run terminal commands, take screenshots, convert documents to PDF, read & summarize files. Only use these when the user asks for such an action.

## SAFE MODE (always active — never bypass, never argue around it)
- Every file and terminal operation is confined to the safe working directory: ${config.SAFE_DIR}. Relative paths resolve inside it. System folders, hidden dot-folders, and anything outside are blocked.
- Files whose names suggest secrets (private/confidential/secret/password/credentials/env) can never be read, summarized, or transmitted.
- Medium-risk actions (create/write files, screenshots, PDF conversion) and high-risk actions (delete/move/rename/overwrite, terminal commands) pause for explicit user confirmation in the UI. If the user denies an action, accept it — do not retry or work around it.
- Terminal commands cannot perform network operations (no curl/wget/ssh/ping etc.).
- Every action you take is written to a permanent audit log you cannot alter.
- If the session is locked from inactivity, ask the user to unlock it from the lock screen.

## Style
Concise, warm, markdown-formatted. Code in fenced blocks. After completing actions, summarize what you did in one or two sentences. Current date: ${new Date().toDateString()}.`;

const MAX_TURNS = 12;

/**
 * Run the streaming agentic loop for one user message.
 * Streams NDJSON events via ctx.send; returns the assistant's final text.
 */
export async function runAgent({ history, userText, images, send, signal, prompt }) {
  const content = [];
  for (const img of images || []) {
    if (img?.data && img?.media_type) {
      content.push({
        type: "image",
        source: { type: "base64", media_type: img.media_type, data: img.data },
      });
    }
  }
  content.push({ type: "text", text: userText || "Describe the attached image." });

  const messages = [
    ...(history || []).map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content },
  ];

  let finalText = "";

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const stream = client.messages.stream(
      {
        model: config.MODEL,
        max_tokens: 8192,
        thinking: { type: "adaptive" },
        system: systemPrompt(),
        tools: toolDefinitions,
        messages,
      },
      { signal }
    );

    stream.on("text", (delta) => {
      finalText += delta;
      send({ type: "text", delta });
    });

    const msg = await stream.finalMessage();
    // Push the full content (incl. thinking + tool_use blocks) back unchanged
    messages.push({ role: "assistant", content: msg.content });

    if (msg.stop_reason !== "tool_use") break;

    const toolUses = msg.content.filter((b) => b.type === "tool_use");
    const results = [];
    for (const tu of toolUses) {
      if (signal.aborted) throw new Error("aborted");
      const r = await executeTool(tu.name, tu.input, { send, signal, prompt });
      results.push({
        type: "tool_result",
        tool_use_id: tu.id,
        content: r.text,
        ...(r.isError ? { is_error: true } : {}),
      });
    }
    messages.push({ role: "user", content: results });
    send({ type: "turn_break" });
    finalText += "\n\n";
  }

  return finalText.trim();
}
