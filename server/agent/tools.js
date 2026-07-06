import fs from "fs";
import * as files from "../tools/files.js";
import { openApp, openWebsite } from "../tools/apps.js";
import { webSearch } from "../tools/web.js";
import { runCommand, checkCommand } from "../tools/terminal.js";
import { takeScreenshot } from "../tools/screenshot.js";
import { convertToPdf } from "../tools/pdf.js";
import { searchDocs } from "../rag/rag.js";
import { safeResolve, GuardError } from "../safemode/guard.js";
import { confirmations } from "../safemode/confirmations.js";
import { sessionLock } from "../safemode/sessionLock.js";
import { audit } from "../audit.js";
import { activity } from "../events.js";

// Every tool declares:
//  - definition: schema sent to Claude
//  - computerControl: whether the session lock applies
//  - describe(input): { summary, detail, risk } — risk may depend on fs state
//  - run(input, ctx): executes and returns a string for the tool_result
//
// executeTool() enforces, for every call: session lock → risk classification →
// confirmation card for medium/high (typed CONFIRM for high) → audit log entry
// → live activity-feed event. No tool runs outside this pipeline.

const str = { type: "string" };
const obj = (props, required) => ({ type: "object", properties: props, required });

function tryResolve(p) {
  try {
    return safeResolve(p);
  } catch {
    return String(p);
  }
}

const REGISTRY = {
  web_search: {
    computerControl: false,
    definition: {
      name: "web_search",
      description:
        "Search the web (Tavily) for current information: news, prices, versions, events, anything after your knowledge cutoff or that needs verification. Decide to use this yourself whenever fresh external information would change the answer — the user does not need to ask for a search.",
      input_schema: obj({ query: { ...str, description: "The search query" } }, ["query"]),
    },
    describe: (i) => ({ summary: `Web search: "${i.query}"`, detail: `tavily.com/search → ${i.query}`, risk: "low" }),
    run: (i) => webSearch(i.query),
  },

  search_documents: {
    computerControl: false,
    definition: {
      name: "search_documents",
      description:
        "Semantic search over documents the user has uploaded (PDF, DOCX, TXT, CSV, JSON). Call this FIRST whenever a question could relate to the user's uploaded files, then answer using only the retrieved passages, citing the source file.",
      input_schema: obj({ query: { ...str, description: "What to look for in the documents" } }, ["query"]),
    },
    describe: (i) => ({ summary: `Document search: "${i.query}"`, detail: "vector search over uploaded docs", risk: "low" }),
    run: (i) => searchDocs(i.query),
  },

  list_folder: {
    computerControl: true,
    definition: {
      name: "list_folder",
      description:
        "List the contents of a folder inside the safe working directory. Relative paths resolve inside the safe directory; '.' is its root.",
      input_schema: obj({ path: { ...str, description: "Folder path (relative to the safe directory)" } }, []),
    },
    describe: (i) => ({ summary: `List folder ${i.path || "."}`, detail: tryResolve(i.path || "."), risk: "low" }),
    run: (i) => files.listFolder(i.path || "."),
  },

  read_file: {
    computerControl: true,
    definition: {
      name: "read_file",
      description:
        "Read a file inside the safe directory and return its text. Supports txt, pdf, docx, csv, json, md, code files. Use this to read or summarize files. Files with sensitive-looking names (private/secret/password/credentials/env) are blocked by Safe Mode.",
      input_schema: obj({ path: { ...str, description: "File path" } }, ["path"]),
    },
    describe: (i) => ({ summary: `Read file ${i.path}`, detail: tryResolve(i.path), risk: "low" }),
    run: (i) => files.readFileSmart(i.path),
  },

  write_file: {
    computerControl: true,
    definition: {
      name: "write_file",
      description:
        "Create a new file or overwrite an existing one with the given text content, inside the safe directory. Requires user confirmation.",
      input_schema: obj(
        { path: { ...str, description: "File path" }, content: { ...str, description: "Full text content to write" } },
        ["path", "content"]
      ),
    },
    describe: (i) => {
      const abs = tryResolve(i.path);
      const exists = files.pathExists(i.path);
      return {
        summary: `${exists ? "Overwrite" : "Create"} file ${i.path} (${Buffer.byteLength(String(i.content ?? ""))} bytes)`,
        detail: abs,
        risk: exists ? "high" : "medium", // modifying an existing file is high risk
      };
    },
    run: (i) => files.writeFile(i.path, i.content),
  },

  create_folder: {
    computerControl: true,
    definition: {
      name: "create_folder",
      description: "Create a folder (and parents) inside the safe directory. Requires user confirmation.",
      input_schema: obj({ path: { ...str, description: "Folder path" } }, ["path"]),
    },
    describe: (i) => ({ summary: `Create folder ${i.path}`, detail: tryResolve(i.path), risk: "medium" }),
    run: (i) => files.createFolder(i.path),
  },

  copy_file: {
    computerControl: true,
    definition: {
      name: "copy_file",
      description: "Copy a file or folder to a new location inside the safe directory. Requires user confirmation.",
      input_schema: obj(
        { source: { ...str }, destination: { ...str } },
        ["source", "destination"]
      ),
    },
    describe: (i) => ({
      summary: `Copy ${i.source} → ${i.destination}`,
      detail: `${tryResolve(i.source)} → ${tryResolve(i.destination)}`,
      risk: files.pathExists(i.destination) ? "high" : "medium",
    }),
    run: (i) => files.copyPath(i.source, i.destination),
  },

  move_file: {
    computerControl: true,
    definition: {
      name: "move_file",
      description: "Move a file or folder inside the safe directory. HIGH RISK — requires the user to type CONFIRM.",
      input_schema: obj({ source: { ...str }, destination: { ...str } }, ["source", "destination"]),
    },
    describe: (i) => ({
      summary: `Move ${i.source} → ${i.destination}`,
      detail: `${tryResolve(i.source)} → ${tryResolve(i.destination)}`,
      risk: "high",
    }),
    run: (i) => files.movePath(i.source, i.destination),
  },

  rename_file: {
    computerControl: true,
    definition: {
      name: "rename_file",
      description: "Rename a file or folder inside the safe directory. HIGH RISK — requires the user to type CONFIRM.",
      input_schema: obj(
        { path: { ...str }, newName: { ...str, description: "New name (not a path)" } },
        ["path", "newName"]
      ),
    },
    describe: (i) => ({ summary: `Rename ${i.path} → ${i.newName}`, detail: tryResolve(i.path), risk: "high" }),
    run: (i) => files.renamePath(i.path, i.newName),
  },

  delete_file: {
    computerControl: true,
    definition: {
      name: "delete_file",
      description:
        "Delete a file or folder (recursively) inside the safe directory. HIGH RISK — requires the user to type CONFIRM. Never call this unless the user explicitly asked for a deletion.",
      input_schema: obj({ path: { ...str } }, ["path"]),
    },
    describe: (i) => ({ summary: `DELETE ${i.path}`, detail: tryResolve(i.path), risk: "high" }),
    run: (i) => files.deletePath(i.path),
  },

  open_app: {
    computerControl: true,
    definition: {
      name: "open_app",
      description:
        'Open a desktop application by name, e.g. "chrome", "vs code", "mongodb compass", "postman", "notepad", "calculator", "explorer", "word", "excel".',
      input_schema: obj({ name: { ...str, description: "Application name" } }, ["name"]),
    },
    describe: (i) => ({ summary: `Open app "${i.name}"`, detail: `Start-Process ${i.name}`, risk: "low" }),
    run: (i) => openApp(i.name),
  },

  open_website: {
    computerControl: true,
    definition: {
      name: "open_website",
      description: "Open a website URL in the user's default browser.",
      input_schema: obj({ url: { ...str, description: "The URL to open" } }, ["url"]),
    },
    describe: (i) => ({ summary: `Open website ${i.url}`, detail: String(i.url), risk: "low" }),
    run: (i) => openWebsite(i.url),
  },

  run_command: {
    computerControl: true,
    definition: {
      name: "run_command",
      description:
        "Execute a terminal command with the working directory pinned to the safe directory. HIGH RISK — requires the user to type CONFIRM. Network operations (curl, wget, ssh, ping, Invoke-WebRequest, …) are blocked by Safe Mode. 30s timeout.",
      input_schema: obj({ command: { ...str, description: "The command to run" } }, ["command"]),
    },
    describe: (i) => {
      checkCommand(i.command); // throws GuardError early for blocked commands
      return { summary: `Run command`, detail: String(i.command), risk: "high" };
    },
    run: (i) => runCommand(i.command),
  },

  take_screenshot: {
    computerControl: true,
    definition: {
      name: "take_screenshot",
      description:
        "Capture a screenshot of the screen, save it into the safe directory, and display it in the chat. Requires user confirmation.",
      input_schema: obj({}, []),
    },
    describe: () => ({ summary: "Take a screenshot", detail: "screen capture → safe_dir/screenshots", risk: "medium" }),
    run: async (i, ctx) => {
      const { abs, url } = await takeScreenshot();
      ctx.send({ type: "screenshot", url });
      return `Screenshot saved to ${abs} and displayed to the user.`;
    },
  },

  convert_to_pdf: {
    computerControl: true,
    definition: {
      name: "convert_to_pdf",
      description:
        "Convert a document (txt, md, docx, csv, json) inside the safe directory to a PDF file. Requires user confirmation.",
      input_schema: obj(
        {
          source: { ...str, description: "Source document path" },
          destination: { ...str, description: "Optional output .pdf path" },
        },
        ["source"]
      ),
    },
    describe: (i) => ({
      summary: `Convert ${i.source} to PDF`,
      detail: tryResolve(i.source),
      risk: i.destination && files.pathExists(i.destination) ? "high" : "medium",
    }),
    run: (i) => convertToPdf(i.source, i.destination),
  },
};

export const toolDefinitions = Object.values(REGISTRY).map((t) => t.definition);

/** Execute one tool call under full Safe Mode enforcement. */
export async function executeTool(name, input, ctx) {
  const spec = REGISTRY[name];
  if (!spec) return { text: `Unknown tool: ${name}`, isError: true };

  // 1. Describe + classify risk (may throw GuardError for blocked inputs)
  let action;
  try {
    action = spec.describe(input || {});
  } catch (e) {
    const msg = e instanceof GuardError ? `SAFE MODE BLOCKED: ${e.message}` : `Invalid input: ${e.message}`;
    await audit({ actionType: name, detail: JSON.stringify(input).slice(0, 500), risk: "high", status: "blocked", prompt: ctx.prompt, note: msg });
    activity.emit({ kind: name, risk: "high", text: `${name} — ${msg}`, status: "blocked" });
    return { text: msg, isError: true };
  }

  ctx.send({ type: "tool", name, summary: action.summary, risk: action.risk });

  // 2. Session lock applies to all computer-control tools
  if (spec.computerControl && sessionLock.check()) {
    await audit({ actionType: name, detail: action.detail, risk: action.risk, status: "blocked", prompt: ctx.prompt, note: "session locked" });
    activity.emit({ kind: name, risk: action.risk, text: `${action.summary} — blocked (session locked)`, status: "blocked" });
    return {
      text: "BLOCKED: MORPH is locked after 30 minutes of inactivity. Tell the user to unlock it by typing their name in the lock screen.",
      isError: true,
    };
  }

  // 3. Confirmation gate for anything that is not low risk
  if (action.risk !== "low") {
    const { id, promise } = confirmations.create({ tool: name, ...action });
    ctx.send({ type: "confirm_required", id, tool: name, summary: action.summary, detail: action.detail, risk: action.risk });
    activity.emit({ kind: name, risk: action.risk, text: `Awaiting confirmation: ${action.summary}`, status: "pending" });
    const decision = await promise;
    ctx.send({ type: "confirm_resolved", id, approved: decision.approved });
    if (!decision.approved) {
      await audit({ actionType: name, detail: action.detail, risk: action.risk, status: "blocked", prompt: ctx.prompt, note: decision.reason });
      activity.emit({ kind: name, risk: action.risk, text: `${action.summary} — DENIED (${decision.reason})`, status: "blocked" });
      return { text: `The user DENIED this action (${decision.reason}). Do not retry it unless the user explicitly asks again.` };
    }
  }

  // 4. Execute + audit
  try {
    const resText = await spec.run(input || {}, ctx);
    await audit({ actionType: name, detail: action.detail, risk: action.risk, status: "approved", prompt: ctx.prompt });
    activity.emit({ kind: name, risk: action.risk, text: `${action.summary} — done`, status: "ok" });
    return { text: String(resText) };
  } catch (e) {
    const blocked = e instanceof GuardError;
    const msg = blocked ? `SAFE MODE BLOCKED: ${e.message}` : `Error: ${e.message || e}`;
    await audit({ actionType: name, detail: action.detail, risk: action.risk, status: blocked ? "blocked" : "error", prompt: ctx.prompt, note: msg });
    activity.emit({ kind: name, risk: action.risk, text: `${action.summary} — ${msg}`, status: blocked ? "blocked" : "error" });
    return { text: msg, isError: true };
  }
}
