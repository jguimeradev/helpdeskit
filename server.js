// HelpdeskIt — personal IT helpdesk cockpit.
// Zero-framework Node server: JSON-file storage + static UI + Claude-powered assistant.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(here, "public");
const DB_FILE = path.join(here, "data", "db.json");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1"; // local-only by default
const MODEL = process.env.HELPDESKIT_MODEL || "claude-opus-5-5";

// ---------------------------------------------------------------- storage
const emptyDb = () => ({ settings: { name: "", team: "IT Support" }, tickets: [], kb: [] });

function loadDb() {
  try {
    return { ...emptyDb(), ...JSON.parse(fs.readFileSync(DB_FILE, "utf8")) };
  } catch {
    return emptyDb();
  }
}
let db = loadDb();
function saveDb() {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE); // atomic replace so a crash never corrupts data
}

const id = () => crypto.randomUUID().slice(0, 8);
const now = () => new Date().toISOString();

const TICKET_FIELDS = ["title", "requester", "category", "priority", "status", "description",
  "resolution", "firstContact", "csat", "minutesSpent", "kbUsed"];
const KB_FIELDS = ["title", "category", "symptoms", "fix", "tags"];
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));

// ---------------------------------------------------------------- stats ("I'm the guy" engine)
const DAY = 86400000;
const dayKey = (d) => new Date(d).toISOString().slice(0, 10);

const LEVELS = [
  [0, "Rookie"], [100, "Fixer"], [300, "Troubleshooter"], [700, "Sysadmin Sage"],
  [1500, "IT Wizard"], [3000, "The Guy™"],
];
const PRIORITY_XP = { low: 10, medium: 20, high: 35, critical: 60 };

function computeStats() {
  const t = db.tickets;
  const resolved = t.filter((x) => x.status === "resolved" && x.resolvedAt);
  const weekAgo = Date.now() - 7 * DAY;
  const thisWeek = resolved.filter((x) => Date.parse(x.resolvedAt) >= weekAgo);

  const hours = resolved.map((x) => (Date.parse(x.resolvedAt) - Date.parse(x.createdAt)) / 3600000);
  const avgResolutionHours = hours.length ? hours.reduce((a, b) => a + b, 0) / hours.length : 0;

  const fcr = resolved.length ? resolved.filter((x) => x.firstContact).length / resolved.length : 0;
  const rated = resolved.filter((x) => Number(x.csat) > 0);
  const csat = rated.length ? rated.reduce((a, x) => a + Number(x.csat), 0) / rated.length : 0;

  // Time saved: every time a KB article is reused, assume it saved 20 minutes of re-research.
  const kbReuses = db.kb.reduce((a, k) => a + (k.uses || 0), 0);
  const hoursSaved = (kbReuses * 20) / 60;

  // XP: priority-weighted, with bonuses for first-contact fixes, happy users and writing docs.
  let xp = 0;
  for (const x of resolved) {
    xp += PRIORITY_XP[x.priority] || 15;
    if (x.firstContact) xp += 10;
    if (Number(x.csat) === 5) xp += 5;
  }
  xp += db.kb.length * 25 + kbReuses * 5;
  let level = LEVELS[0], next = LEVELS[1];
  for (let i = 0; i < LEVELS.length; i++) {
    if (xp >= LEVELS[i][0]) { level = LEVELS[i]; next = LEVELS[i + 1] || null; }
  }

  // Streak: consecutive days (ending today or yesterday) with at least one resolution.
  const days = new Set(resolved.map((x) => dayKey(x.resolvedAt)));
  let streak = 0;
  let cursor = Date.now();
  if (!days.has(dayKey(cursor))) cursor -= DAY;
  while (days.has(dayKey(cursor))) { streak++; cursor -= DAY; }

  // Last 14 days of resolutions.
  const daily = [];
  for (let i = 13; i >= 0; i--) {
    const k = dayKey(Date.now() - i * DAY);
    daily.push({ day: k, count: resolved.filter((x) => dayKey(x.resolvedAt) === k).length });
  }

  const byCategory = {};
  for (const x of resolved) byCategory[x.category || "Other"] = (byCategory[x.category || "Other"] || 0) + 1;

  const badges = [];
  if (resolved.length >= 1) badges.push({ icon: "🛠️", name: "First Fix", desc: "Resolved your first ticket" });
  if (resolved.length >= 50) badges.push({ icon: "🏅", name: "Half Century", desc: "50 tickets resolved" });
  if (streak >= 5) badges.push({ icon: "🔥", name: "On Fire", desc: `${streak}-day resolution streak` });
  if (resolved.length >= 10 && fcr >= 0.7) badges.push({ icon: "🎯", name: "One-Touch Wonder", desc: "70%+ fixed on first contact" });
  if (rated.length >= 5 && csat >= 4.5) badges.push({ icon: "😍", name: "Users Love You", desc: "CSAT 4.5+" });
  if (db.kb.length >= 10) badges.push({ icon: "📚", name: "Librarian", desc: "10+ knowledge base articles" });
  if (hoursSaved >= 5) badges.push({ icon: "⏱️", name: "Time Lord", desc: `${hoursSaved.toFixed(1)}h saved by your docs` });
  if (resolved.some((x) => x.priority === "critical")) badges.push({ icon: "🚒", name: "Firefighter", desc: "Killed a critical incident" });

  return {
    open: t.filter((x) => x.status !== "resolved").length,
    resolvedTotal: resolved.length,
    resolvedWeek: thisWeek.length,
    avgResolutionHours,
    fcr, csat, ratedCount: rated.length,
    kbCount: db.kb.length, kbReuses, hoursSaved,
    xp, level: level[1], nextLevel: next ? { name: next[1], at: next[0] } : null, levelFloor: level[0],
    streak, daily, byCategory, badges,
  };
}

// ---------------------------------------------------------------- KB search (local, no AI needed)
function tokenize(s) {
  return String(s || "").toLowerCase().split(/[^a-z0-9áéíóúñü]+/i).filter((w) => w.length > 2);
}
function searchKb(query, limit = 5) {
  const q = new Set(tokenize(query));
  if (!q.size) return [];
  return db.kb
    .map((k) => {
      const words = tokenize(`${k.title} ${k.title} ${k.symptoms} ${k.tags} ${k.category}`);
      const score = words.reduce((a, w) => a + (q.has(w) ? 1 : 0), 0);
      return { k, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.k);
}

// ---------------------------------------------------------------- Claude
const client = new Anthropic(); // ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile
const aiConfigured = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.HELPDESKIT_AI === "on");

const SYSTEM_PROMPT = `You are the co-pilot of an IT helpdesk technician. Your job is to make them fast, accurate and look like the expert they are.

House rules:
- Be practical. Lead with the most likely cause and the quickest safe fix, then escalate to deeper steps.
- Give exact commands (PowerShell, cmd, bash, macOS) in fenced code blocks with the language tag, and say what each does.
- Flag anything destructive or risky (data loss, reboots of shared systems, registry edits) with a ⚠️ before the step.
- When the technician's own knowledge base has a relevant article, use it first and cite it by title.
- Write user-facing messages in plain, friendly, non-technical language.
- Use Markdown with short headings and lists. No filler.`;

const TASKS = {
  triage: (input) => {
    const related = searchKb(`${input.title} ${input.description}`);
    return {
      related,
      prompt: `A user reported this issue.

Title: ${input.title || "(none)"}
Requester: ${input.requester || "unknown"}
Details:
${input.description || "(none)"}

${kbContext(related)}

Respond with these sections:
## Triage
Category, suggested priority (low/medium/high/critical) with one-line justification, and whether it is likely a single-user or a wider incident.
## Most likely causes
Ranked, 2-4 items.
## Fix it — step by step
Numbered steps, quickest wins first, with commands.
## If that doesn't work
Escalation path and what info to collect.
## Reply to the user
A short, friendly message I can paste to the requester right now.`,
    };
  },
  ask: (input) => {
    const related = searchKb(input.question);
    return {
      related,
      prompt: `Technician question:
${input.question}

${kbContext(related)}

Answer directly and practically.`,
    };
  },
  kbArticle: (input) => ({
    related: [],
    prompt: `Turn this resolved ticket into a reusable knowledge-base article for my team.

Title: ${input.title}
Category: ${input.category}
Problem: ${input.description}
How it was resolved: ${input.resolution}

Write it with these sections: ## Symptoms, ## Cause, ## Fix (numbered, with commands), ## Prevention. Keep it tight and skimmable.`,
  }),
  report: (input) => ({
    related: [],
    prompt: `Write a short weekly impact report that an IT technician named ${input.name || "the technician"} (${input.team || "IT Support"}) can send to their manager. Confident and factual, never boastful or invented — use ONLY the data below. Lead with outcomes and business impact (people unblocked, downtime avoided, time saved through documentation), then highlights, then one or two improvement ideas for the team based on recurring categories.

Data (JSON):
${JSON.stringify(input.data, null, 2)}

Format: Markdown, a subject line first as "**Subject:** ...", under 300 words.`,
  }),
};

function kbContext(related) {
  if (!related.length) return "(No matching articles in my knowledge base.)";
  return "Relevant articles from MY knowledge base:\n" + related
    .map((k) => `### ${k.title}\nSymptoms: ${k.symptoms}\nFix:\n${k.fix}`).join("\n\n");
}

async function streamAi(task, input, res) {
  const builder = TASKS[task];
  if (!builder) return sendJson(res, 404, { error: "Unknown AI task" });
  const { prompt, related } = builder(input || {});

  res.writeHead(200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-cache",
    "X-Related-KB": encodeURIComponent(JSON.stringify(related.map((k) => ({ id: k.id, title: k.title })))),
  });

  try {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default", // if a request is declined, the API retries it on a suitable fallback model
      output_config: { effort: task === "triage" || task === "ask" ? "medium" : "low" },
      system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: prompt }],
    });
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        res.write(event.delta.text);
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") res.write("\n\n_The assistant declined this request. Try rephrasing it._");
    if (final.stop_reason === "max_tokens") res.write("\n\n_(Answer was cut off — ask a narrower question.)_");
  } catch (err) {
    res.write(`\n\n**AI error:** ${describeAiError(err)}`);
  }
  res.end();
}

function describeAiError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "Not signed in to the Claude API. See README → 'Turn on the AI'.";
  if (err instanceof Anthropic.PermissionDeniedError) return "This API account can't use that model.";
  if (err instanceof Anthropic.RateLimitError) return "Rate limited — wait a moment and retry.";
  if (err instanceof Anthropic.BadRequestError) return `Bad request: ${err.message}`;
  if (err instanceof Anthropic.APIError) return `API error ${err.status ?? ""}: ${err.message}`;
  return err?.message || String(err);
}

// ---------------------------------------------------------------- demo data
function seedDemo() {
  const samples = [
    ["Outlook keeps asking for password", "Email", "medium", "Cleared cached creds in Credential Manager, re-added profile."],
    ["Printer on 2nd floor offline", "Printer", "low", "Printer had new DHCP lease; set reservation and re-added port."],
    ["Can't connect to VPN from home", "VPN", "high", "ISP router blocked UDP 500/4500; switched client to SSL mode."],
    ["New hire needs laptop + accounts", "Accounts", "medium", "Provisioned AD/M365, enrolled laptop in Intune."],
    ["Whole office: Wi-Fi drops every 10 min", "Network", "critical", "AP firmware bug; rolled back firmware and opened vendor case."],
    ["Excel crashes on open", "Software", "medium", "Disabled faulty COM add-in, ran Office quick repair."],
    ["Laptop won't boot after update", "Hardware", "high", "Booted WinRE, uninstalled latest quality update."],
    ["Locked out of account", "Accounts", "low", "Unlocked in AD, found stale creds on phone mail app."],
  ];
  const people = ["Ana", "Marc", "Laura", "Pau", "Sergi", "Marta", "Jordi", "Núria"];
  for (let i = 0; i < 26; i++) {
    const [title, category, priority, resolution] = samples[i % samples.length];
    const created = Date.now() - Math.floor(Math.random() * 13 * DAY) - 3 * 3600000;
    const resolvedAt = i < 23 ? new Date(created + (0.3 + Math.random() * 6) * 3600000).toISOString() : null;
    db.tickets.push({
      id: id(), title, category, priority, requester: people[i % people.length],
      description: `${title}. Reported by ${people[i % people.length]}.`,
      status: resolvedAt ? "resolved" : i % 2 ? "in progress" : "open",
      resolution: resolvedAt ? resolution : "",
      firstContact: Math.random() > 0.3, csat: resolvedAt ? (Math.random() > 0.25 ? 5 : 4) : 0,
      minutesSpent: 10 + Math.floor(Math.random() * 50), kbUsed: [],
      createdAt: new Date(created).toISOString(), resolvedAt, updatedAt: now(),
    });
  }
  db.kb.push(
    { id: id(), title: "Outlook password prompt loop", category: "Email", tags: "outlook m365 password credential",
      symptoms: "Outlook repeatedly asks for password after a password change.",
      fix: "1. Close Outlook.\n2. Control Panel → Credential Manager → remove all MicrosoftOffice16 entries.\n3. Reopen Outlook and sign in.", uses: 4, createdAt: now() },
    { id: id(), title: "Network printer shows offline", category: "Printer", tags: "printer offline ip dhcp",
      symptoms: "Printer appears offline for users though it is powered on.",
      fix: "1. Print config page to get IP.\n2. Create DHCP reservation.\n3. Update TCP/IP port on the print server.", uses: 3, createdAt: now() },
    { id: id(), title: "VPN fails on home networks", category: "VPN", tags: "vpn ipsec udp home router",
      symptoms: "VPN connects at office but times out from home.",
      fix: "Switch client profile to SSL/TLS (TCP 443).\n```powershell\nTest-NetConnection vpn.company.com -Port 443\n```", uses: 6, createdAt: now() },
  );
  saveDb();
}

// ---------------------------------------------------------------- http plumbing
function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}
async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 2_000_000) throw new Error("Body too large");
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.normalize(path.join(PUBLIC_DIR, urlPath === "/" ? "index.html" : urlPath));
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); return res.end("Not found");
  }
  res.writeHead(200, { "Content-Type": (MIME[path.extname(file)] || "application/octet-stream") + "; charset=utf-8" });
  fs.createReadStream(file).pipe(res);
}

async function route(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  const m = req.method;
  if (!p.startsWith("/api/")) return serveStatic(req, res);

  if (p === "/api/state" && m === "GET")
    return sendJson(res, 200, { settings: db.settings, tickets: db.tickets, kb: db.kb, stats: computeStats(), ai: aiConfigured(), model: MODEL });

  if (p === "/api/settings" && m === "PUT") {
    db.settings = { ...db.settings, ...pick(await readBody(req), ["name", "team"]) };
    saveDb(); return sendJson(res, 200, db.settings);
  }

  // Tickets
  if (p === "/api/tickets" && m === "POST") {
    const body = pick(await readBody(req), TICKET_FIELDS);
    const t = { id: id(), status: "open", priority: "medium", category: "Other", kbUsed: [], ...body, createdAt: now(), updatedAt: now(), resolvedAt: null };
    if (t.status === "resolved") t.resolvedAt = now();
    db.tickets.unshift(t); saveDb(); return sendJson(res, 201, t);
  }
  const tm = p.match(/^\/api\/tickets\/([\w-]+)$/);
  if (tm) {
    const t = db.tickets.find((x) => x.id === tm[1]);
    if (!t) return sendJson(res, 404, { error: "Ticket not found" });
    if (m === "PUT") {
      const body = pick(await readBody(req), TICKET_FIELDS);
      const wasResolved = t.status === "resolved";
      Object.assign(t, body, { updatedAt: now() });
      if (!wasResolved && t.status === "resolved") t.resolvedAt = now();
      if (t.status !== "resolved") t.resolvedAt = null;
      saveDb(); return sendJson(res, 200, t);
    }
    if (m === "DELETE") { db.tickets = db.tickets.filter((x) => x !== t); saveDb(); return sendJson(res, 200, { ok: true }); }
  }

  // Knowledge base
  if (p === "/api/kb" && m === "POST") {
    const k = { id: id(), uses: 0, ...pick(await readBody(req), KB_FIELDS), createdAt: now() };
    db.kb.unshift(k); saveDb(); return sendJson(res, 201, k);
  }
  if (p === "/api/kb/search" && m === "GET") return sendJson(res, 200, searchKb(url.searchParams.get("q"), 8));
  const km = p.match(/^\/api\/kb\/([\w-]+)(\/use)?$/);
  if (km) {
    const k = db.kb.find((x) => x.id === km[1]);
    if (!k) return sendJson(res, 404, { error: "Article not found" });
    if (km[2] && m === "POST") { k.uses = (k.uses || 0) + 1; saveDb(); return sendJson(res, 200, k); }
    if (m === "PUT") { Object.assign(k, pick(await readBody(req), KB_FIELDS)); saveDb(); return sendJson(res, 200, k); }
    if (m === "DELETE") { db.kb = db.kb.filter((x) => x !== k); saveDb(); return sendJson(res, 200, { ok: true }); }
  }

  // AI (streams plain text)
  const am = p.match(/^\/api\/ai\/(\w+)$/);
  if (am && m === "POST") return streamAi(am[1], await readBody(req), res);

  // Demo / reset / export
  if (p === "/api/demo" && m === "POST") { seedDemo(); return sendJson(res, 200, { ok: true }); }
  if (p === "/api/reset" && m === "POST") { db = emptyDb(); saveDb(); return sendJson(res, 200, { ok: true }); }
  if (p === "/api/export" && m === "GET") {
    res.writeHead(200, { "Content-Type": "application/json", "Content-Disposition": "attachment; filename=helpdeskit-backup.json" });
    return res.end(JSON.stringify(db, null, 2));
  }

  sendJson(res, 404, { error: "Not found" });
}

http.createServer((req, res) => {
  route(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) sendJson(res, 400, { error: err.message });
    else res.end();
  });
}).listen(PORT, HOST, () => {
  console.log(`HelpdeskIt running → http://${HOST}:${PORT}`);
  console.log(aiConfigured() ? `AI assistant: on (${MODEL})` : "AI assistant: off — set ANTHROPIC_API_KEY (or HELPDESKIT_AI=on after `ant auth login`) to enable it");
});
