import { config } from "../config.js";

// SAFE MODE session lock: after IDLE_LOCK_MINUTES of inactivity MORPH locks
// itself. While locked, no computer-control action executes until the user
// types their configured name.

let lastActivity = Date.now();
let locked = false;

export const sessionLock = {
  /** Returns true if the session is currently locked (evaluates idle time). */
  check() {
    if (!locked && Date.now() - lastActivity > config.IDLE_LOCK_MINUTES * 60_000) {
      locked = true;
    }
    return locked;
  },

  /** Record user activity. Does nothing while locked — unlock first. */
  touch() {
    if (!this.check()) lastActivity = Date.now();
  },

  /** Unlock by typing the configured user name (case-insensitive). */
  unlock(name) {
    if (
      String(name || "").trim().toLowerCase() ===
      config.USER_NAME.trim().toLowerCase()
    ) {
      locked = false;
      lastActivity = Date.now();
      return true;
    }
    return false;
  },
};
