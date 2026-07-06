import crypto from "crypto";

// Pause-and-confirm engine. Every medium/high risk action creates a pending
// confirmation; the agent loop awaits its promise while the UI shows a card.
// High-risk actions additionally require the user to type CONFIRM (verified
// server-side here — the UI cannot bypass it).

const pending = new Map(); // id -> { resolveFn, timeout, action }
const TIMEOUT_MS = 3 * 60 * 1000;

export const confirmations = {
  /** action: { tool, summary, detail, risk } → { id, promise } */
  create(action) {
    const id = crypto.randomUUID();
    let resolveFn;
    const promise = new Promise((res) => (resolveFn = res));
    const timeout = setTimeout(() => {
      if (pending.delete(id)) resolveFn({ approved: false, reason: "timed out (no response)" });
    }, TIMEOUT_MS);
    pending.set(id, { resolveFn, timeout, action });
    return { id, promise };
  },

  /** Resolve from the /api/confirm route. Returns {ok} or {ok:false, error}. */
  resolve(id, approved, confirmText) {
    const p = pending.get(id);
    if (!p) return { ok: false, error: "unknown or expired confirmation" };
    if (approved && p.action.risk === "high") {
      if (String(confirmText || "").trim() !== "CONFIRM") {
        return { ok: false, error: 'High-risk actions require typing "CONFIRM".' };
      }
    }
    clearTimeout(p.timeout);
    pending.delete(id);
    p.resolveFn({ approved: !!approved, reason: approved ? undefined : "denied by user" });
    return { ok: true };
  },

  /** Panic button: cancel every pending confirmation immediately. */
  panic() {
    for (const [, p] of pending) {
      clearTimeout(p.timeout);
      p.resolveFn({ approved: false, reason: "PANIC — all operations stopped" });
    }
    pending.clear();
  },

  count() {
    return pending.size;
  },
};
