# ⚡ HelpdeskIt

Your personal IT helpdesk cockpit. It does three things:

1. **Makes you faster.** An AI troubleshooter takes what the user told you and gives back triage, likely causes, step-by-step fixes with copy-paste commands, and a ready-to-send reply. It checks **your own knowledge base first**.
2. **Makes you consistent.** Every fix can become a knowledge-base article in one click, so you solve each problem once.
3. **Gets you the credit ("I'm the guy").** The scoreboard tracks tickets resolved, resolution time, first-contact fix rate, user satisfaction (CSAT), hours saved by your docs, streaks, XP levels and badges. The **Impact report** turns those numbers into a weekly update for your manager.

## Run it

```bash
npm install
npm start            # → http://127.0.0.1:3000
```

Open **Settings** to add your name. Click **Load demo data** to see a filled-in scoreboard. Use **Erase everything** before you start logging real work.

## Turn on the AI (optional)

Everything except the AI features works without it. To turn it on:

```bash
ANTHROPIC_API_KEY=sk-ant-... npm start
```

The key comes from the Claude Console (platform.claude.com); usage is billed per token. If you use `ant auth login` instead, start with `HELPDESKIT_AI=on npm start`.
The app uses `claude-opus-5-5` by default. To use a different model, set `HELPDESKIT_MODEL`.

## Daily workflow

| When | Do |
|---|---|
| A user reports something | **Assistant → Triage**: paste it, follow the steps, send the drafted reply, then click **Save as ticket** |
| You fix it | **Tickets → Resolve ✓**: say how you fixed it, rate CSAT, mark first contact |
| It might happen again | Accept the **→ KB** prompt, and the AI writes the article |
| A KB article helps | Click **Used it 👍** (counts 20 min saved) |
| Friday | **Impact report → Copy**, then paste it into email/Teams/Slack |

## Data & privacy

- Everything is stored in `data/db.json` on your machine. Use **Settings → Download backup** to back it up.
- The server only listens on `127.0.0.1`. Set `HOST=0.0.0.0` only on a trusted network: the app has **no login**.
- With AI on, the ticket text you submit is sent to the Claude API. Don't paste passwords or personal data you're not allowed to share.
