# Moodle+ MCP server (Claude connector)

A small server that lets a Claude chat (claude.ai, the Claude apps) read your Moodle through a
**custom connector**: courses, what is new, deadlines, announcements, grades and files.

- **Read-only.** It cannot submit, post or change anything on Moodle.
- **No database, no disk.** It fetches Moodle when Claude asks (cached for 5 minutes) and forgets
  everything when it sleeps. "What's new" is computed from Moodle's own dates and from Moodle's
  `core_course_get_updates_since` API (the one the official Moodle app uses).
- **Sleeps when idle** on Fly.io (`auto_stop_machines`) and wakes up in 1–2 s when Claude calls it,
  so it only costs the few minutes it actually runs. No volume, no dedicated IPv4.
- **Protected by OAuth 2.1.** When you add the connector, claude.ai opens a page where you type
  your connector password once. OAuth state is stateless (signed values), so the server can sleep
  without logging you out. Changing the password revokes every token.
- **Your Moodle token never reaches Claude**: links returned to Claude are normal Moodle links
  (`…/pluginfile.php/…`) that need your browser login.

## Tools exposed to Claude

| Tool | What it returns |
|---|---|
| `moodle_overview` | Current courses, what's new in the last N days, deadlines in the next 7 days |
| `moodle_whats_new` | New folders/files, updated files, new or edited activities, announcements, grades, notifications since a date |
| `moodle_deadlines` | Assignments and quizzes to submit (overdue first) |
| `moodle_list_courses` | Courses with ids, progress, grade, counts |
| `moodle_course` | Content of one course: teacher's texts and links, activities, files (or a single section of it) |
| `moodle_announcements` | Teacher announcements with full text and links |
| `moodle_grades` | Grades and feedback |
| `moodle_search` | Search course names, activities, file names, teachers' texts, announcements |

Good to know:

- **What you did yourself is not news**: your submissions, quiz attempts and completed activities are left out of
  "what's new", and so are duplicate entries of the announcements forum.
- **Long answers are shortened** (a single course can hold 1000 files): the answer says what was left out and how to
  get it, for instance one section at a time.
- **Moodle down or slow**: the data fetched earlier (up to one day old) is used, with a warning.
- **Courses of past semesters** are listed separately, so that they don't drown the current ones.

## Configuration

| Variable | Where | Meaning |
|---|---|---|
| `MOODLE_TOKEN` | **Fly secret** | Your Moodle web-service token. Get it in the Moodle+ extension or app: *Settings → Claude connector → Copy Moodle token*. |
| `CONNECTOR_PASSWORD` | **Fly secret** | The password you type once in claude.ai (8+ characters). |
| `MOODLE_URL` | `fly.toml` | `https://moodle.jct.ac.il` |
| `TIMEZONE` | `fly.toml` | `Asia/Jerusalem` (used for readable dates) |
| `PUBLIC_URL` | optional | Defaults to `https://<app>.fly.dev` |
| `AUTH_SECRET` | optional secret | Signing key; by default derived from the two secrets above |
| `CACHE_SECONDS` | optional | Moodle cache, default 300 |

The token is stored **only** as a Fly.io secret (encrypted by Fly, injected as an environment
variable at boot). It is never in this repository, never on disk and never sent to Claude.

## Deploy on Fly.io (from your computer)

```sh
# 1. Install flyctl and sign in (Windows PowerShell: iwr https://fly.io/install.ps1 -useb | iex)
fly auth login

# 2. From the repository root, create the app (pick another name if it's taken, and update fly.toml)
fly apps create moodle-plus-david

# 3. Secrets — paste the token copied from the Moodle+ extension; choose a password
fly secrets set --stage MOODLE_TOKEN=<paste token> CONNECTOR_PASSWORD="<your password>"

# 4. Deploy a single machine that sleeps when idle
fly deploy --ha=false

# 5. Check
curl https://moodle-plus-david.fly.dev/healthz     # {"ok":true}
```

## Deploy from your phone (GitHub Actions)

No computer needed: the workflow **Deploy MCP server (Fly.io)** runs flyctl on GitHub. It runs
only when you start it by hand, never on push.

1. **Fly.io token** — on fly.io (signed in): *Dashboard → Personal organization → Tokens →
   Create organization token* (name it `github-deploy`). Copy it.
2. **Moodle token** — in the Moodle+ app: *Settings → Claude connector → Copy Moodle token*.
3. **GitHub secrets** — github.com/david-ceylon/Moodle-extension → *Settings → Secrets and
   variables → Actions → New repository secret*, three times:
   `FLY_API_TOKEN`, `MOODLE_TOKEN`, `CONNECTOR_PASSWORD` (8+ characters).
4. **Run** — *Actions → Deploy MCP server (Fly.io) → Run workflow* (app name `moodle-plus-david`
   by default). The run summary shows the connector URL.

The workflow creates the app if needed, stores the two secrets on Fly (through stdin, never
printed), then runs `fly deploy --ha=false --remote-only`. After the first successful run you can
delete `MOODLE_TOKEN` and `CONNECTOR_PASSWORD` from GitHub: Fly keeps its own copies, and later
runs keep them when the GitHub secrets are absent.

## Add the connector in Claude

1. claude.ai → **Settings → Connectors → Add custom connector**.
2. Name: `Moodle+` — URL: `https://moodle-plus-david.fly.dev/mcp` → **Add**.
3. Click **Connect**: a Moodle+ page opens → type your connector password → **Allow access**.
4. In a chat, enable Moodle+ in the tools menu and ask e.g. *"What's new on my Moodle this week?"*.

## Maintenance

- **Moodle token expired** (tools answer that Moodle refused the token): copy a fresh one from the
  extension and run `fly secrets set MOODLE_TOKEN=<new token>`.
- **Revoke Claude's access**: `fly secrets set CONNECTOR_PASSWORD="<new password>"`, then reconnect
  the connector in claude.ai with the new password.
- **Logs**: `fly logs`.

## Development

```sh
cd server && npm install && npm test   # OAuth flow + all tools against a fake Moodle
MOODLE_URL=… MOODLE_TOKEN=… CONNECTOR_PASSWORD=… PUBLIC_URL=http://localhost:8080 npm start
```
