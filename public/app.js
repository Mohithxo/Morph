/* MORPH frontend — chat streaming, voice I/O, confirmations, activity feed, lock, panic */

const $ = (id) => document.getElementById(id);
const messagesEl = $("messages");
const inputEl = $("input");
const feedEl = $("activityFeed");

let pendingImages = []; // [{media_type, data, name}]
let ttsEnabled = false;
let currentBubble = null; // active assistant bubble
let currentRaw = "";
let needNewBubble = false;
let sending = false;

/* ---------------- tiny markdown renderer (escapes HTML first) ---------------- */
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function md(text) {
  let out = "";
  const parts = String(text).split("```");
  parts.forEach((part, i) => {
    if (i % 2 === 1) {
      const nl = part.indexOf("\n");
      const code = nl >= 0 ? part.slice(nl + 1) : part;
      out += `<pre><code>${esc(code)}</code></pre>`;
    } else {
      let t = esc(part);
      t = t.replace(/`([^`\n]+)`/g, "<code>$1</code>");
      t = t.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
      t = t.replace(/^#{3,4} (.*)$/gm, "<h4>$1</h4>");
      t = t.replace(/^## (.*)$/gm, "<h3>$1</h3>");
      t = t.replace(/^[-*] (.*)$/gm, "&nbsp;•&nbsp;$1");
      t = t.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
      t = t.replace(/\n/g, "<br>");
      out += t;
    }
  });
  return out;
}

/* ---------------- chat rendering ---------------- */
function addMsg(role, html) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  div.innerHTML = html;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}
function ensureAssistantBubble() {
  if (!currentBubble || needNewBubble) {
    currentBubble = addMsg("assistant", "");
    currentRaw = "";
    needNewBubble = false;
  }
  return currentBubble;
}
function addToolChip(name, summary, risk) {
  const div = document.createElement("div");
  div.className = "tool-chip";
  div.innerHTML = `<span class="dot ${risk}"></span> ⚙ ${esc(summary || name)}`;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

/* ---------------- confirmation cards ---------------- */
function addConfirmCard(ev) {
  const card = document.createElement("div");
  card.className = `confirm-card ${ev.risk}`;
  const isHigh = ev.risk === "high";
  card.innerHTML = `
    <h4>⚠ Confirmation required <span class="risk-badge ${ev.risk}">${ev.risk} risk</span></h4>
    ${isHigh ? '<div class="warning">HIGH RISK ACTION — type CONFIRM to approve</div>' : ""}
    <div>${esc(ev.summary)}</div>
    <div class="detail">${esc(ev.detail || "")}</div>
    <div class="confirm-actions">
      ${isHigh ? '<input class="confirm-text" placeholder="Type CONFIRM" autocomplete="off">' : ""}
      <button class="btn approve" ${isHigh ? "disabled" : ""}>✓ Approve</button>
      <button class="btn deny">✗ Deny</button>
    </div>`;
  messagesEl.appendChild(card);
  messagesEl.scrollTop = messagesEl.scrollHeight;

  const approveBtn = card.querySelector(".approve");
  const denyBtn = card.querySelector(".deny");
  const confirmInput = card.querySelector(".confirm-text");

  if (confirmInput) {
    confirmInput.addEventListener("input", () => {
      approveBtn.disabled = confirmInput.value.trim() !== "CONFIRM";
    });
  }
  const decide = async (approved) => {
    const body = { id: ev.id, approved };
    if (confirmInput) body.confirmText = confirmInput.value;
    const r = await fetch("/api/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => r.json());
    if (r.ok === false && r.error) {
      alert(r.error);
      return;
    }
    card.dataset.resolvedLocally = "1";
  };
  approveBtn.onclick = () => decide(true);
  denyBtn.onclick = () => decide(false);
  card.dataset.confirmId = ev.id;
  needNewBubble = true;
}

function resolveConfirmCard(id, approved) {
  const card = [...document.querySelectorAll(".confirm-card")].find(
    (c) => c.dataset.confirmId === id
  );
  if (!card) return;
  const actions = card.querySelector(".confirm-actions");
  actions.innerHTML = `<span class="resolved ${approved ? "ok" : "no"}">${
    approved ? "✓ Approved" : "✗ Denied"
  }</span>`;
}

/* ---------------- send message ---------------- */
async function sendMessage() {
  const text = inputEl.value.trim();
  if ((!text && !pendingImages.length) || sending) return;
  sending = true;
  $("sendBtn").disabled = true;

  let userHtml = esc(text).replace(/\n/g, "<br>");
  for (const img of pendingImages) {
    userHtml += `<img src="data:${img.media_type};base64,${img.data}" alt="${esc(img.name)}">`;
  }
  addMsg("user", userHtml || "(image)");

  const payload = {
    message: text,
    images: pendingImages.map(({ media_type, data }) => ({ media_type, data })),
  };
  inputEl.value = "";
  inputEl.style.height = "auto";
  clearAttachments();
  currentBubble = null;
  currentRaw = "";
  needNewBubble = false;

  const typing = addMsg("system", "MORPH is thinking…");
  typing.classList.add("typing");

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok || !res.body) throw new Error(`server error ${res.status}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let fullText = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        typing.remove();
        switch (ev.type) {
          case "text":
            ensureAssistantBubble();
            currentRaw += ev.delta;
            fullText += ev.delta;
            currentBubble.innerHTML = md(currentRaw);
            messagesEl.scrollTop = messagesEl.scrollHeight;
            break;
          case "tool":
            addToolChip(ev.name, ev.summary, ev.risk);
            needNewBubble = true;
            break;
          case "confirm_required":
            addConfirmCard(ev);
            break;
          case "confirm_resolved":
            resolveConfirmCard(ev.id, ev.approved);
            break;
          case "screenshot":
            addMsg("assistant", `<img src="${ev.url}" alt="screenshot">`);
            needNewBubble = true;
            break;
          case "turn_break":
            needNewBubble = true;
            break;
          case "error":
            addMsg("system", `⚠ ${esc(ev.message)}`);
            break;
          case "done":
            if (ev.locked) showLock(true);
            break;
        }
      }
    }
    if (ttsEnabled && fullText.trim()) speak(fullText);
  } catch (e) {
    typing.remove();
    addMsg("system", `⚠ ${esc(String(e.message || e))}`);
  } finally {
    sending = false;
    $("sendBtn").disabled = false;
    refreshStatus();
  }
}

/* ---------------- attachments ---------------- */
function clearAttachments() {
  pendingImages = [];
  $("attachPreview").innerHTML = "";
}

$("fileInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;

  if (/^image\//.test(file.type)) {
    const dataUrl = await new Promise((res) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.readAsDataURL(file);
    });
    const [meta, data] = dataUrl.split(",");
    const media_type = meta.match(/data:([^;]+)/)[1];
    pendingImages.push({ media_type, data, name: file.name });
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.innerHTML = `<img src="${dataUrl}"> ${esc(file.name)} <button>✕</button>`;
    chip.querySelector("button").onclick = () => {
      pendingImages = pendingImages.filter((p) => p.name !== file.name);
      chip.remove();
    };
    $("attachPreview").appendChild(chip);
  } else {
    // document → upload + RAG ingest
    const note = addMsg("system", `Uploading & indexing "${esc(file.name)}"…`);
    const fd = new FormData();
    fd.append("file", file);
    try {
      const r = await fetch("/api/upload", { method: "POST", body: fd }).then((r) => r.json());
      if (r.error) throw new Error(r.error);
      note.innerHTML = `📄 "${esc(file.name)}" indexed (${r.chunks} chunks, ${esc(r.store)} store). Ask MORPH anything about it.`;
    } catch (err) {
      note.innerHTML = `⚠ Failed to index "${esc(file.name)}": ${esc(err.message)}`;
    }
  }
});

/* ---------------- voice input (Web Speech API) ---------------- */
let recognition = null;
let listening = false;

function setupRecognition() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  const rec = new SR();
  rec.lang = "en-US";
  rec.interimResults = true;
  rec.continuous = false;
  rec.onresult = (e) => {
    let interim = "";
    let final = "";
    for (const res of e.results) {
      if (res.isFinal) final += res[0].transcript;
      else interim += res[0].transcript;
    }
    inputEl.value = final || interim;
    if (final) {
      stopListening();
      sendMessage();
    }
  };
  rec.onend = stopListening;
  rec.onerror = stopListening;
  return rec;
}
function startListening() {
  recognition = recognition || setupRecognition();
  if (!recognition) {
    addMsg("system", "⚠ Voice input needs Chrome/Edge (Web Speech API not available).");
    return;
  }
  listening = true;
  $("micBtn").classList.add("listening");
  $("micStatus").hidden = false;
  recognition.start();
}
function stopListening() {
  listening = false;
  $("micBtn").classList.remove("listening");
  $("micStatus").hidden = true;
  try { recognition && recognition.stop(); } catch {}
}
$("micBtn").onclick = () => (listening ? stopListening() : startListening());

/* ---------------- voice output ---------------- */
function stripForSpeech(text) {
  return text
    .replace(/```[\s\S]*?```/g, " code block omitted. ")
    .replace(/[*_#`>]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .slice(0, 2500);
}
async function speak(text) {
  const clean = stripForSpeech(text);
  try {
    const r = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: clean }),
    });
    if (r.ok) {
      const blob = await r.blob();
      new Audio(URL.createObjectURL(blob)).play();
      return;
    }
  } catch {}
  // fallback: browser speech synthesis
  const u = new SpeechSynthesisUtterance(clean);
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}
$("ttsToggle").onclick = () => {
  ttsEnabled = !ttsEnabled;
  $("ttsToggle").textContent = ttsEnabled ? "🔊" : "🔈";
  $("ttsToggle").classList.toggle("active", ttsEnabled);
};

/* ---------------- activity feed (SSE) ---------------- */
function connectFeed() {
  const es = new EventSource("/api/events");
  es.onmessage = (e) => {
    let ev;
    try { ev = JSON.parse(e.data); } catch { return; }
    const div = document.createElement("div");
    div.className = `activity-item ${ev.risk || "low"} ${ev.status || ""}`;
    const time = new Date(ev.ts).toLocaleTimeString();
    div.innerHTML = `<span class="ts">${time} · ${esc(ev.kind || "")} · ${esc(ev.status || "")}</span>${esc(ev.text || "")}`;
    feedEl.appendChild(div);
    feedEl.scrollTop = feedEl.scrollHeight;
    while (feedEl.children.length > 150) feedEl.firstChild.remove();
  };
  es.onerror = () => {
    es.close();
    setTimeout(connectFeed, 3000);
  };
}
connectFeed();

/* ---------------- panic ---------------- */
$("panicBtn").onclick = async () => {
  await fetch("/api/panic", { method: "POST" });
  addMsg("system", "🛑 PANIC — all operations stopped and pending confirmations cancelled.");
};

/* ---------------- session lock ---------------- */
function showLock(on) {
  $("lockOverlay").hidden = !on;
  if (on) $("unlockName").focus();
}
$("unlockBtn").onclick = async () => {
  const r = await fetch("/api/unlock", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: $("unlockName").value }),
  }).then((r) => r.json());
  if (r.ok) {
    showLock(false);
    $("unlockError").hidden = true;
    $("unlockName").value = "";
  } else {
    $("unlockError").hidden = false;
  }
};
$("unlockName").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("unlockBtn").click();
});

/* ---------------- status ---------------- */
async function refreshStatus() {
  try {
    const s = await fetch("/api/status").then((r) => r.json());
    showLock(s.locked);
    $("statusBadges").innerHTML = `
      <span class="badge on">${esc(s.model)}</span>
      <span class="badge ${s.mongo ? "on" : ""}">mongo</span>
      <span class="badge ${s.hasTavily ? "on" : ""}">search</span>
      <span class="badge ${s.hasElevenLabs ? "on" : ""}">voice</span>
      <span class="badge on" title="Safe working directory">🔐 safe mode</span>`;
  } catch {}
}
refreshStatus();
setInterval(refreshStatus, 20000);

/* ---------------- history on load ---------------- */
(async () => {
  try {
    const hist = await fetch("/api/history").then((r) => r.json());
    for (const m of hist) {
      addMsg(m.role === "user" ? "user" : "assistant", md(m.content));
    }
    if (!hist.length) {
      addMsg(
        "assistant",
        md(
          "Hey — I'm **MORPH** 👋\n\nI can chat, review code, analyze images, search the web when needed, answer questions about documents you upload, and control this PC (open apps, manage files, run commands, take screenshots) — always inside Safe Mode with your confirmation for anything risky.\n\nWhat should we do first?"
        )
      );
    }
  } catch {}
})();

/* ---------------- composer ergonomics ---------------- */
inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});
inputEl.addEventListener("input", () => {
  inputEl.style.height = "auto";
  inputEl.style.height = Math.min(inputEl.scrollHeight, 140) + "px";
});
$("sendBtn").onclick = sendMessage;
