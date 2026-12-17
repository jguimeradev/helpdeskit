// HelpdeskIt front-end (no framework).
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let state = { settings: {}, tickets: [], kb: [], stats: null, ai: false };
const CATEGORIES = ["Accounts", "Email", "Network", "VPN", "Printer", "Hardware", "Software", "Security", "Other"];
const PRIORITIES = ["low", "medium", "high", "critical"];
const STATUSES = ["open", "in progress", "waiting on user", "resolved"];

// ------------------------------------------------------------ api
async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { "Content-Type": "application/json" },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
async function refresh() {
  state = await api("/api/state");
  renderAll();
}

// Streams an AI task into an element, rendering Markdown as it arrives.
async function streamAi(task, payload, outEl) {
  outEl.hidden = false;
  outEl.classList.add("cursor");
  outEl.innerHTML = "";
  let text = "";
  try {
    const res = await fetch(`/api/ai/${task}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    const related = res.headers.get("X-Related-KB");
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
      outEl.innerHTML = md(text);
    }
    outEl.innerHTML = md(text);
    addCopyButtons(outEl);
    return { text, related: related ? JSON.parse(decodeURIComponent(related)) : [] };
  } catch (e) {
    outEl.innerHTML = `<p><b>Error:</b> ${esc(e.message)}</p>`;
    return { text: "", related: [] };
  } finally {
    outEl.classList.remove("cursor");
  }
}

// ------------------------------------------------------------ tiny, safe Markdown renderer
function md(src) {
  const blocks = [];
  // Pull fenced code out first so nothing inside it gets formatted.
  src = src.replace(/```(\w*)\n?([\s\S]*?)(```|$)/g, (_, lang, code) => {
    blocks.push(`<pre><code data-lang="${esc(lang)}">${esc(code.replace(/\n$/, ""))}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  const inline = (s) => esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>")
    .replace(/(^|\W)_([^_\n]+)_(?=\W|$)/g, "$1<i>$2</i>");

  const out = [];
  let list = null;
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const line of src.split("\n")) {
    const code = line.match(/^\u0000(\d+)\u0000$/);
    let m;
    if (code) { closeList(); out.push(blocks[+code[1]]); }
    else if ((m = line.match(/^(#{1,4})\s+(.*)/))) { closeList(); const h = Math.min(m[1].length + 1, 4); out.push(`<h${h}>${inline(m[2])}</h${h}>`); }
    else if ((m = line.match(/^\s*[-*]\s+(.*)/))) { if (list !== "ul") { closeList(); list = "ul"; out.push("<ul>"); } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== "ol") { closeList(); list = "ol"; out.push("<ol>"); } out.push(`<li>${inline(m[1])}</li>`); }
    else if (!line.trim()) { closeList(); }
    else { closeList(); out.push(`<p>${inline(line)}</p>`); }
  }
  closeList();
  return out.join("\n").replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[+i]);
}
function addCopyButtons(el) {
  $$("pre", el).forEach((pre) => {
    const b = document.createElement("button");
    b.className = "btn ghost small"; b.textContent = "Copy";
    b.onclick = () => { navigator.clipboard.writeText($("code", pre).innerText); toast("Copied"); };
    pre.appendChild(b);
  });
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 1800);
}
const fmtHours = (h) => (h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1)} h`);
const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

// ------------------------------------------------------------ navigation
function show(view) {
  $$("nav button").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${view}`));
  location.hash = view;
}
$$("nav button").forEach((b) => (b.onclick = () => show(b.dataset.view)));

// ------------------------------------------------------------ render
function renderAll() {
  renderSidebar(); renderDashboard(); renderTickets(); renderKb(); renderSettings();
}

function renderSidebar() {
  $("#openBadge").textContent = state.stats.open || "";
  $("#aiStatus").innerHTML = state.ai
    ? `AI: <b class="on">on</b><br><span class="small">${esc(state.model)}</span>`
    : `AI: <b class="off">off</b><br><span class="small">Set ANTHROPIC_API_KEY and restart. Everything else works without it.</span>`;
}

function renderDashboard() {
  const s = state.stats;
  const name = state.settings.name;
  $("#heroTeam").textContent = state.settings.team || "IT Support";
  $("#heroName").textContent = name ? `${name}'s scoreboard` : "Your scoreboard";
  $("#heroLevelLine").textContent = s.resolvedTotal
    ? `${s.resolvedTotal} problems solved · ${s.streak}-day streak · ${s.hoursSaved.toFixed(1)} h saved through documentation`
    : "Log your work. Get the credit.";
  $("#levelName").textContent = s.level;
  const pct = s.nextLevel ? ((s.xp - s.levelFloor) / (s.nextLevel.at - s.levelFloor)) * 100 : 100;
  $("#xpFill").style.width = `${Math.min(100, pct)}%`;
  $("#xpText").textContent = s.nextLevel ? `${s.xp} XP · ${s.nextLevel.at - s.xp} XP to ${s.nextLevel.name}` : `${s.xp} XP · max level 👑`;

  const kpis = [
    [s.resolvedWeek, "Resolved this week"],
    [s.resolvedTotal ? fmtHours(s.avgResolutionHours) : "—", "Avg. time to resolve"],
    [s.resolvedTotal ? `${Math.round(s.fcr * 100)}%` : "—", "Fixed on first contact"],
    [s.ratedCount ? `${s.csat.toFixed(1)} ★` : "—", "User satisfaction"],
    [s.open, "Open tickets"],
    [`${s.hoursSaved.toFixed(1)} h`, "Saved by your KB"],
  ];
  $("#kpis").innerHTML = kpis.map(([v, l]) => `<div class="kpi"><div class="v">${esc(v)}</div><div class="l">${l}</div></div>`).join("");

  const max = Math.max(1, ...s.daily.map((d) => d.count));
  $("#bars").innerHTML = s.daily.map((d) => `
    <div class="bar" title="${d.day}: ${d.count}">
      <b>${d.count || ""}</b>
      <div style="height:${(d.count / max) * 100}%"></div>
      <span>${d.day.slice(8)}</span>
    </div>`).join("");

  const cats = Object.entries(s.byCategory).sort((a, b) => b[1] - a[1]).slice(0, 7);
  const cmax = Math.max(1, ...cats.map((c) => c[1]));
  $("#cats").innerHTML = cats.length
    ? cats.map(([c, n]) => `<div class="catrow"><span>${esc(c)}</span><div class="track"><div style="width:${(n / cmax) * 100}%"></div></div><b>${n}</b></div>`).join("")
    : `<p class="muted">No resolved tickets yet.</p>`;

  $("#badges").innerHTML = s.badges.length
    ? s.badges.map((b) => `<div class="badge"><span class="i">${b.icon}</span><div><b>${esc(b.name)}</b><small>${esc(b.desc)}</small></div></div>`).join("")
    : `<p class="muted">Resolve your first ticket to earn a badge.</p>`;

  $("#emptyState").hidden = state.tickets.length > 0;
}

function renderTickets() {
  const q = $("#ticketSearch").value.toLowerCase();
  const f = $("#ticketFilter").value;
  const list = state.tickets.filter((t) =>
    (f === "all" || (f === "resolved" ? t.status === "resolved" : t.status !== "resolved")) &&
    (!q || `${t.title} ${t.requester} ${t.description} ${t.category}`.toLowerCase().includes(q)));
  $("#ticketList").innerHTML = list.length ? list.map((t) => `
    <div class="item">
      <div class="main" data-edit="${t.id}">
        <div class="t">${esc(t.title)}</div>
        <div class="meta">
          <span class="tag p-${t.priority}">${esc(t.priority)}</span>
          <span class="tag ${t.status === "resolved" ? "s-resolved" : ""}">${esc(t.status)}</span>
          <span>${esc(t.category)}</span>
          ${t.requester ? `<span>👤 ${esc(t.requester)}</span>` : ""}
          <span>${t.status === "resolved" && t.resolvedAt ? `resolved ${ago(t.resolvedAt)}` : `opened ${ago(t.createdAt)}`}</span>
        </div>
      </div>
      ${t.status !== "resolved" ? `<button class="btn small" data-resolve="${t.id}">Resolve ✓</button>` : `<button class="btn ghost small" data-tokb="${t.id}">→ KB</button>`}
    </div>`).join("") : `<div class="empty">No tickets here.</div>`;
}

function renderKb() {
  const q = $("#kbSearch").value.toLowerCase();
  const list = state.kb.filter((k) => !q || `${k.title} ${k.symptoms} ${k.tags} ${k.fix} ${k.category}`.toLowerCase().includes(q));
  $("#kbList").innerHTML = list.length ? list.map((k) => `
    <div class="item">
      <div class="main" data-kb="${k.id}">
        <div class="t">${esc(k.title)}</div>
        <div class="meta"><span>${esc(k.category || "")}</span><span>${esc(k.symptoms || "").slice(0, 120)}</span><span>Used ${k.uses || 0}×</span></div>
      </div>
      <button class="btn ghost small" data-use="${k.id}">Used it 👍</button>
    </div>`).join("") : `<div class="empty">No articles yet. Resolve a ticket and click “→ KB” to turn it into one.</div>`;
}

function renderSettings() {
  const f = $("#settingsForm");
  f.name.value = state.settings.name || "";
  f.team.value = state.settings.team || "";
}

// ------------------------------------------------------------ ticket modal
const opt = (arr, v) => arr.map((x) => `<option ${x === v ? "selected" : ""}>${x}</option>`).join("");

function ticketModal(t = {}, { resolving = false } = {}) {
  const isNew = !t.id;
  const status = resolving ? "resolved" : t.status || "open";
  const f = $("#modalForm");
  f.innerHTML = `
    <h2>${isNew ? "New ticket" : resolving ? "Resolve ticket" : "Edit ticket"}</h2>
    <label>Title <input name="title" required value="${esc(t.title)}"></label>
    <div class="grid2">
      <label>Requester <input name="requester" value="${esc(t.requester)}"></label>
      <label>Category <select name="category">${opt(CATEGORIES, t.category || "Other")}</select></label>
      <label>Priority <select name="priority">${opt(PRIORITIES, t.priority || "medium")}</select></label>
      <label>Status <select name="status">${opt(STATUSES, status)}</select></label>
    </div>
    <label>Description <textarea name="description" rows="3">${esc(t.description)}</textarea></label>
    <div class="resolve-fields">
      <label>How did you fix it? <textarea name="resolution" rows="3" placeholder="This becomes your knowledge base later">${esc(t.resolution)}</textarea></label>
      <div class="grid2">
        <label>User satisfaction <select name="csat">${["", 1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${Number(t.csat) === n ? "selected" : ""}>${n ? "★".repeat(n) : "not rated"}</option>`).join("")}</select></label>
        <label>Minutes spent <input name="minutesSpent" type="number" min="0" value="${esc(t.minutesSpent ?? "")}"></label>
      </div>
      <label class="check"><input type="checkbox" name="firstContact" ${t.firstContact ?? true ? "checked" : ""}> Fixed on first contact (no back-and-forth)</label>
    </div>
    <div class="row between">
      <div>${isNew ? "" : `<button type="button" class="btn danger small" id="delTicket">Delete</button>`}</div>
      <div class="row"><button type="button" class="btn ghost" value="cancel" id="cancelModal">Cancel</button><button class="btn" value="ok">Save</button></div>
    </div>`;
  const toggle = () => { $(".resolve-fields", f).style.display = f.status.value === "resolved" ? "" : "none"; };
  f.status.onchange = toggle; toggle();
  $("#cancelModal").onclick = () => $("#modal").close();
  if (!isNew) $("#delTicket").onclick = async () => {
    if (!confirm("Delete this ticket?")) return;
    await api(`/api/tickets/${t.id}`, { method: "DELETE" }); $("#modal").close(); refresh();
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(f));
    data.firstContact = f.firstContact.checked;
    data.csat = Number(data.csat) || 0;
    data.minutesSpent = Number(data.minutesSpent) || 0;
    const wasOpen = t.status !== "resolved";
    const saved = isNew ? await api("/api/tickets", { method: "POST", body: data }) : await api(`/api/tickets/${t.id}`, { method: "PUT", body: data });
    $("#modal").close();
    await refresh();
    if (saved.status === "resolved" && wasOpen) {
      toast(`+XP! Now ${state.stats.xp} XP — ${state.stats.level}`);
      if (saved.resolution && confirm("Nice fix! Turn it into a knowledge-base article so it never costs you time again?")) kbFromTicket(saved);
    }
  };
  $("#modal").showModal();
}

// ------------------------------------------------------------ KB modal
function kbModal(k = {}) {
  const isNew = !k.id;
  const f = $("#modalForm");
  f.innerHTML = `
    <h2>${isNew ? "New article" : "Article"}</h2>
    <label>Title <input name="title" required value="${esc(k.title)}"></label>
    <div class="grid2">
      <label>Category <select name="category">${opt(CATEGORIES, k.category || "Other")}</select></label>
      <label>Tags <input name="tags" value="${esc(k.tags)}" placeholder="outlook password m365"></label>
    </div>
    <label>Symptoms <textarea name="symptoms" rows="2">${esc(k.symptoms)}</textarea></label>
    <label>Fix (Markdown) <textarea name="fix" rows="10">${esc(k.fix)}</textarea></label>
    <div class="row between">
      <div>${isNew ? "" : `<button type="button" class="btn danger small" id="delKb">Delete</button>`}</div>
      <div class="row"><button type="button" class="btn ghost" id="cancelModal">Cancel</button><button class="btn">Save</button></div>
    </div>`;
  $("#cancelModal").onclick = () => $("#modal").close();
  if (!isNew) $("#delKb").onclick = async () => {
    if (!confirm("Delete this article?")) return;
    await api(`/api/kb/${k.id}`, { method: "DELETE" }); $("#modal").close(); refresh();
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(f));
    if (isNew) await api("/api/kb", { method: "POST", body: data });
    else await api(`/api/kb/${k.id}`, { method: "PUT", body: data });
    $("#modal").close(); toast("Article saved (+25 XP)"); refresh();
  };
  $("#modal").showModal();
}

async function kbFromTicket(t) {
  const base = { title: t.title, category: t.category, symptoms: t.description, tags: t.category.toLowerCase() };
  if (!state.ai) return kbModal({ ...base, fix: t.resolution });
  kbModal({ ...base, fix: "✍️ Writing the article with AI…" });
  const ta = $("#modalForm").fix;
  const hidden = document.createElement("div");
  const { text } = await streamAi("kbArticle", t, hidden);
  ta.value = text || t.resolution;
}

// ------------------------------------------------------------ events
document.addEventListener("click", async (e) => {
  const d = e.target.closest("[data-edit],[data-resolve],[data-tokb],[data-kb],[data-use]")?.dataset;
  if (!d) return;
  if (d.edit) ticketModal(state.tickets.find((t) => t.id === d.edit));
  if (d.resolve) ticketModal(state.tickets.find((t) => t.id === d.resolve), { resolving: true });
  if (d.tokb) kbFromTicket(state.tickets.find((t) => t.id === d.tokb));
  if (d.kb) kbModal(state.kb.find((k) => k.id === d.kb));
  if (d.use) { await api(`/api/kb/${d.use}/use`, { method: "POST" }); toast("Logged: 20 min saved"); refresh(); }
});
$("#newTicket").onclick = () => ticketModal();
$("#newKb").onclick = () => kbModal();
$("#ticketSearch").oninput = renderTickets;
$("#ticketFilter").onchange = renderTickets;
$("#kbSearch").oninput = renderKb;

for (const btn of [$("#demoBtn"), $("#demoBtn2")]) btn.onclick = async () => { await api("/api/demo", { method: "POST" }); toast("Demo data loaded"); refresh(); };
$("#resetBtn").onclick = async () => {
  if (!confirm("Erase ALL tickets and articles? Download a backup first if unsure.")) return;
  await api("/api/reset", { method: "POST" }); refresh();
};
$("#settingsForm").onsubmit = async (e) => {
  e.preventDefault();
  await api("/api/settings", { method: "PUT", body: Object.fromEntries(new FormData(e.target)) });
  toast("Saved"); refresh();
};

// Assistant
let aiMode = "triage";
$$(".tab").forEach((tab) => (tab.onclick = () => {
  aiMode = tab.dataset.mode;
  $$(".tab").forEach((t) => t.classList.toggle("active", t === tab));
  $$("[data-only]").forEach((el) => (el.hidden = el.dataset.only !== aiMode));
  $("#aiToTicket").hidden = true;
}));
$("#aiForm").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  const payload = aiMode === "triage"
    ? { title: f.title.value, requester: f.requester.value, description: f.description.value }
    : { question: f.question.value };
  if (!Object.values(payload).some((v) => v.trim())) return;

  // Always show local KB matches instantly, even without AI.
  const q = aiMode === "triage" ? `${payload.title} ${payload.description}` : payload.question;
  const matches = await api(`/api/kb/search?q=${encodeURIComponent(q)}`);
  $("#relatedKb").innerHTML = matches.length
    ? `<div class="related">From your KB: ${matches.map((k) => `<button class="btn ghost small" data-kb="${k.id}">${esc(k.title)}</button>`).join("")}</div>` : "";

  if (!state.ai) {
    $("#aiOut").hidden = false;
    $("#aiOut").innerHTML = `<p>The AI assistant is off. To turn it on, set <code>ANTHROPIC_API_KEY</code> and restart the server (see README). ${matches.length ? "Matching articles from your knowledge base are shown above." : ""}</p>`;
  } else {
    $("#aiGo").disabled = true;
    await streamAi(aiMode, payload, $("#aiOut"));
    $("#aiGo").disabled = false;
  }
  $("#aiToTicket").hidden = aiMode !== "triage";
};
$("#aiToTicket").onclick = () => {
  const f = $("#aiForm");
  const text = $("#aiOut").innerText;
  const prio = (text.match(/\b(critical|high|medium|low)\b/i) || [])[1]?.toLowerCase();
  const cat = CATEGORIES.find((c) => new RegExp(`\\b${c}\\b`, "i").test(text.slice(0, 400)));
  ticketModal({ title: f.title.value, requester: f.requester.value, description: f.description.value, priority: prio, category: cat, status: "in progress" });
};

// Impact report
function reportData() {
  const s = state.stats;
  const week = Date.now() - 7 * 86400000;
  const resolved = state.tickets.filter((t) => t.status === "resolved" && Date.parse(t.resolvedAt) >= week);
  return {
    period: "last 7 days",
    resolvedThisWeek: s.resolvedWeek, resolvedAllTime: s.resolvedTotal, openNow: s.open,
    avgResolution: fmtHours(s.avgResolutionHours), firstContactRate: `${Math.round(s.fcr * 100)}%`,
    csat: s.ratedCount ? s.csat.toFixed(1) + "/5" : "not rated",
    kbArticles: s.kbCount, hoursSavedByKb: s.hoursSaved.toFixed(1), streakDays: s.streak, level: s.level,
    criticalOrHighFixed: resolved.filter((t) => ["critical", "high"].includes(t.priority)).map((t) => `${t.title}: ${t.resolution}`),
    categoriesThisWeek: resolved.reduce((a, t) => ((a[t.category] = (a[t.category] || 0) + 1), a), {}),
  };
}
$("#genReport").onclick = async () => {
  if (!state.ai) return toast("AI is off — use the plain version");
  $("#genReport").disabled = true;
  await streamAi("report", { name: state.settings.name, team: state.settings.team, data: reportData() }, $("#reportOut"));
  $("#genReport").disabled = false;
};
$("#plainReport").onclick = () => {
  const d = reportData();
  const who = state.settings.name || "IT Support";
  const cats = Object.entries(d.categoriesThisWeek).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} (${n})`).join(", ") || "—";
  $("#reportOut").innerHTML = md(`**Subject:** IT Support weekly update — ${who}

## This week
- **${d.resolvedThisWeek}** issues resolved (${d.resolvedAllTime} all-time), **${d.openNow}** open
- Average time to resolve: **${d.avgResolution}**
- Fixed on first contact: **${d.firstContactRate}**
- User satisfaction: **${d.csat}**
- Knowledge base: **${d.kbArticles}** articles, **${d.hoursSavedByKb} h** saved through reuse

## Highlights
${d.criticalOrHighFixed.map((x) => `- ${x}`).join("\n") || "- No high-priority incidents this week"}

## Where the work went
${cats}`);
};
$("#copyReport").onclick = () => { navigator.clipboard.writeText($("#reportOut").innerText); toast("Copied — paste it into email/Teams/Slack"); };

// boot
refresh().then(() => show(location.hash.slice(1) || "dashboard"));
