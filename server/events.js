// Real-time activity feed: broadcasts every action MORPH takes to the UI
// via Server-Sent Events, color-coded by risk level in the frontend.

const clients = new Set();
const recent = []; // ring buffer replayed to newly connected clients

export const activity = {
  addClient(req, res) {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    for (const ev of recent) res.write(`data: ${JSON.stringify(ev)}\n\n`);
    clients.add(res);
    const ping = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        /* ignore */
      }
    }, 25000);
    req.on("close", () => {
      clearInterval(ping);
      clients.delete(res);
    });
  },

  /** ev: { kind, risk: low|medium|high, text, status } */
  emit(ev) {
    const full = { ts: new Date().toISOString(), ...ev };
    recent.push(full);
    if (recent.length > 100) recent.shift();
    for (const res of clients) {
      try {
        res.write(`data: ${JSON.stringify(full)}\n\n`);
      } catch {
        /* dead client */
      }
    }
  },
};
