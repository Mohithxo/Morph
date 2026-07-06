import { exec } from "child_process";
import { promisify } from "util";
import { config } from "../config.js";
import { GuardError } from "../safemode/guard.js";

const pexec = promisify(exec);

// SAFE MODE: computer-control commands may not perform network operations.
const NETWORK_RE =
  /\b(curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|start-bitstransfer|bitsadmin|certutil|ssh|scp|sftp|ftp|telnet|ncat|netcat|net\s+use|nslookup|test-netconnection|ping)\b/i;

// Commands that could disable safety or wreck the system
const DANGEROUS_RE =
  /\b(format|shutdown|restart-computer|stop-computer|reg\s+(add|delete)|bcdedit|diskpart|cipher|vssadmin|schtasks|takeown|icacls|rd\s+\/s\s+\/q\s+c:|del\s+\/s\s+\/q\s+c:)\b/i;

export function checkCommand(cmd) {
  const c = String(cmd || "");
  if (!c.trim()) throw new GuardError("Command required.");
  if (NETWORK_RE.test(c)) {
    throw new GuardError(
      "Safe Mode blocks network operations from terminal commands (no downloads, uploads, or outbound connections)."
    );
  }
  if (DANGEROUS_RE.test(c)) {
    throw new GuardError("Safe Mode blocks this command as dangerous to the system.");
  }
  return c;
}

/** Execute a (confirmed) command with cwd pinned to the safe directory. */
export async function runCommand(cmd) {
  checkCommand(cmd);
  try {
    const { stdout, stderr } = await pexec(cmd, {
      cwd: config.SAFE_DIR,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    const out = `${stdout || ""}${stderr ? "\n[stderr]\n" + stderr : ""}`.trim();
    return `Command finished (exit 0).\n${out || "(no output)"}`.slice(0, 8000);
  } catch (e) {
    const out = `${e.stdout || ""}${e.stderr ? "\n[stderr]\n" + e.stderr : ""}`.trim();
    return `Command failed (${e.killed ? "timeout" : "exit " + (e.code ?? "?")}).\n${out || e.message}`.slice(0, 8000);
  }
}
