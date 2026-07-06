import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";
import os from "os";
import { GuardError } from "../safemode/guard.js";

const pexec = promisify(exec);

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");

// Friendly name → executable Start-Process can resolve (PATH or App Paths)
const APP_MAP = {
  chrome: "chrome", "google chrome": "chrome",
  edge: "msedge", "microsoft edge": "msedge",
  firefox: "firefox",
  notepad: "notepad",
  calculator: "calc", calc: "calc",
  "vs code": "code", vscode: "code", code: "code", "visual studio code": "code",
  explorer: "explorer", "file explorer": "explorer", files: "explorer",
  word: "winword", excel: "excel", powerpoint: "powerpnt",
  paint: "mspaint",
  cmd: "cmd", "command prompt": "cmd",
  terminal: "wt", "windows terminal": "wt",
  powershell: "powershell",
  "task manager": "taskmgr",
  "mongodb compass": "MongoDBCompass", compass: "MongoDBCompass", mongodbcompass: "MongoDBCompass",
  postman: "Postman",
  spotify: "spotify",
  "task scheduler": "taskschd.msc",
  settings: "ms-settings:",
};

// Fallback install locations for apps that are not on PATH
const CANDIDATE_PATHS = {
  MongoDBCompass: [
    path.join(LOCAL, "MongoDBCompass", "MongoDBCompass.exe"),
    "C:\\Program Files\\MongoDB Compass\\MongoDBCompass.exe",
  ],
  Postman: [path.join(LOCAL, "Postman", "Postman.exe")],
  code: [path.join(LOCAL, "Programs", "Microsoft VS Code", "Code.exe")],
};

async function startProcess(target) {
  const escaped = target.replace(/'/g, "''");
  await pexec(`powershell -NoProfile -Command "Start-Process '${escaped}'"`, {
    timeout: 15000,
    windowsHide: true,
  });
}

export async function openApp(name) {
  if (typeof name !== "string" || !name.trim()) throw new GuardError("App name required.");
  const key = name.trim().toLowerCase();
  const target = APP_MAP[key] || name.trim();

  try {
    await startProcess(target);
    return `Launched "${target}".`;
  } catch (first) {
    const candidates = CANDIDATE_PATHS[target] || [];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        await startProcess(c);
        return `Launched "${target}" from ${c}.`;
      }
    }
    throw new Error(
      `Could not launch "${name}". It may not be installed or is not on PATH. (${first.message?.split("\n")[0] || first})`
    );
  }
}

export async function openWebsite(url) {
  let u = String(url || "").trim();
  if (!u) throw new GuardError("URL required.");
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try {
    new URL(u);
  } catch {
    throw new GuardError("Invalid URL: " + url);
  }
  const open = (await import("open")).default;
  await open(u);
  return `Opened ${u} in the default browser.`;
}
