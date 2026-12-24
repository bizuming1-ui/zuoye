# Skydive — a computer-use agent powered by DeepSeek

> 中文部署指南（GitHub 上传、保留/删除文件、一条命令启动）：[README.zh-CN.md](README.zh-CN.md)

Skydive turns a plain-language request into finished work on your own computer. It plans, runs commands, edits files, browses the web, and — when no script will do — looks at the screen and drives the mouse and keyboard, then **verifies the result** before it reports back.

* **Brain:** the latest DeepSeek models through the official API — `deepseek-flash` (V4.1 Flash, fast, reads images) and `deepseek-v4-pro` (highest precision) — with streaming, thinking mode and tool calling. No artificial token limits: the context window is 1 M tokens and replies can be up to 64 k tokens.
* **Speed:** token-by-token streaming, parallel tool calls for read-only work, batched GUI actions (many clicks and keystrokes in one step, with the screenshot returned automatically), and a **persistent PowerShell bridge** on Windows (no 0.5 s start-up per click).
* **Look & feel:** a dark, Apple-style interface — glass surfaces, SF-style typography, calm motion.
* **Safe by design:** local-only server, approval prompts for risky actions, a hard block-list for destructive commands, and a Stop button that kills whatever is running.

```
┌────────────────────────── browser / app window (Next.js UI) ──────────────────────────┐
│  history · live timeline (thinking, tool cards, screenshots) · approvals · composer   │
└───────────────▲──────────────────────────────────────────────────────┬────────────────┘
                │ Server-Sent Events (replay + live deltas)            │ REST (/api/tasks, /respond, /stop)
┌───────────────┴──────────────────────────────────────────────────────▼────────────────┐
│  Agent runner  (src/server/agent)                                                     │
│   loop: DeepSeek stream ─► tool calls ─► risk check / approval ─► execute ─► results  │
│   keeps 2 newest screenshots · stuck-loop detector · persisted history · follow-ups   │
├──────────────┬───────────────┬─────────────────┬───────────────────┬──────────────────┤
│ shell        │ files         │ web             │ screen            │ windows / open   │
│ pwsh / bash  │ read/write/   │ fetch_url,      │ screenshot +      │ focus, list,     │
│ (timeouts,   │ edit/list     │ web_search      │ computer(actions) │ open_target      │
│ bg, kill)    │               │                 │ via win-bridge.ps1│                  │
└──────────────┴───────────────┴─────────────────┴───────────────────┴──────────────────┘
        PostgreSQL (Drizzle ORM)  — or embedded PGlite when DATABASE_URL is not set
```

---

## 1 · Quick start on Windows (PowerShell 7)

1. Install **PowerShell 7** (`winget install Microsoft.PowerShell`).
2. Get a DeepSeek API key: <https://platform.deepseek.com/api_keys>.
3. Run the launcher — it installs Git and Node.js if they are missing, clones this repository, installs, builds, asks for your key once, starts Skydive on `127.0.0.1:3777` and opens it in an app-style window:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((irm https://raw.githubusercontent.com/bizuming1-ui/zuoye/main/Start-Skydive.ps1)))"
```

Every later run first **pulls the newest commit from GitHub**, rebuilds only if something changed, and starts the app. Useful switches:

| Switch | Meaning |
| --- | --- |
| `-Repo <url>` | Your GitHub repository (or set `$env:SKYDIVE_REPO`, or edit the default in the script) |
| `-Branch <name>` | Branch to track (default `main`) |
| `-InstallDir <path>` | Install location (default `%LOCALAPPDATA%\Skydive`) |
| `-Port <n>` | Local port (default `3777`) |
| `-SkipUpdate` | Launch the installed version without contacting GitHub |
| `-ForceRebuild` | Reinstall dependencies and rebuild |
| `-ResetKey` | Enter the DeepSeek API key again |
| `-NoBrowser` | Only run the server |
| `-CreateShortcut` | Put a *Skydive* shortcut on the Desktop |

Stop Skydive with **Ctrl+C** in the console window.

> macOS / Linux also work with the same script under PowerShell 7 (`pwsh`). Screen control needs `cliclick` on macOS (`brew install cliclick`) or `xdotool` + a screenshot tool (`scrot`/`imagemagick`) on Linux.

## 2 · Run from source

```bash
git clone https://github.com/bizuming1-ui/zuoye.git && cd zuoye
cp .env.example .env.local        # put DEEPSEEK_API_KEY in it (or use Settings in the UI)
npm ci
npm run build
SKYDIVE_STRICT_LOCAL=1 npx next start -H 127.0.0.1 -p 3777
# development: npm run dev
```

Without `DATABASE_URL`, Skydive stores history in an **embedded PostgreSQL (PGlite)** under `./data/pglite`. Set `DATABASE_URL=postgresql://…` to use a real PostgreSQL server instead — the tables are created automatically.

---

## 3 · Deploy the project to GitHub — step by step

### 3.1 One-time preparation

1. Create a free account at <https://github.com/signup> (skip if you have one).
2. Install the tools (PowerShell 7 shown):
   ```powershell
   winget install Git.Git
   winget install GitHub.cli
   ```
   Open a **new** terminal afterwards so `git` and `gh` are on the PATH.
3. Tell Git who you are:
   ```powershell
   git config --global user.name  "Your Name"
   git config --global user.email "you@example.com"
   ```
4. Log in once: `gh auth login` → *GitHub.com* → *HTTPS* → *Login with a web browser*.

### 3.2 Option A — automatic (recommended)

From the project folder:

```powershell
.\scripts\Publish-ToGitHub.ps1 -Name skydive -Visibility public   # new repo
.\scripts\Publish-ToGitHub.ps1 -Repo https://github.com/bizuming1-ui/zuoye.git   # existing repo
```

The script initialises Git on branch `main`, commits, creates the repository with `gh`, pushes, rewrites the default repository URL (`bizuming1-ui/zuoye`) in `Start-Skydive.ps1` and the READMEs to the new repository, and pushes that change too. Use `-Visibility public` if you want to share it.

### 3.3 Option B — manual

1. On GitHub click **New repository**, name it `skydive`, choose *Private* (or *Public*), and **do not** add a README, .gitignore or license (they already exist here). Click **Create repository**.
2. In the project folder:
   ```powershell
   git init -b main
   git add -A
   git status                      # make sure .env, .env.local and data/ are NOT listed
   git commit -m "Initial commit: Skydive computer-use agent"
   git remote add origin https://github.com/<you>/skydive.git
   git push -u origin main
   ```
   When Git asks you to sign in, use the browser prompt (Git Credential Manager) or a **Personal Access Token** with the `repo` scope as the password (*Settings → Developer settings → Personal access tokens*).
3. Replace the placeholder URL: in `Start-Skydive.ps1` change the default of `-Repo` to `https://github.com/<you>/skydive.git` (and the README links), then
   ```powershell
   git commit -am "Point launcher at my repo" ; git push
   ```

### 3.4 After the first push

* **CI** — `.github/workflows/ci.yml` runs automatically on every push: type generation, `tsc`, `next build` on Ubuntu and Windows, and a PowerShell parse check of all scripts. Watch it under the repository's **Actions** tab.
* **Run it on any Windows PC** — download just the launcher (works for private repos too once `gh auth login` / Git Credential Manager is set up on that PC):
  ```powershell
  gh api repos/<you>/skydive/contents/Start-Skydive.ps1 -H "Accept: application/vnd.github.raw" > Start-Skydive.ps1
  pwsh -NoProfile -ExecutionPolicy Bypass -File .\Start-Skydive.ps1 -Repo https://github.com/<you>/skydive.git
  ```
  For a **public** repository a one-liner is enough:
  ```powershell
  & ([scriptblock]::Create((irm https://raw.githubusercontent.com/<you>/<repo>/main/Start-Skydive.ps1))) -Repo https://github.com/<you>/<repo>.git
  ```
* **Ship an update** — just `git push`; the next launch on every machine pulls it automatically.
* **Pin a release** — tag a version (`git tag v1.0.0 ; git push --tags`) and launch it with `-Branch v1.0.0`.
* **Secrets** — your DeepSeek key lives only in `.env.local` / the local database on each PC. Both are git-ignored. Never commit keys; if you ever do, revoke the key at platform.deepseek.com and rewrite history.
* **Protect `main`** (optional, recommended for teams): *Settings → Branches → Add rule* → require pull requests and a passing **CI** check.

---

## 4 · Using Skydive

* **Modes** (composer, left): **Swift** = Flash without thinking (fastest) · **Balanced** = Flash with thinking · **Deep** = Pro with thinking (most precise; screenshots are read by the Flash vision model and handed to Pro as text).
* **Autonomy** (composer, middle): **Ask first** confirms everything that changes something · **Smart** (default) confirms risky actions only (deleting, installing, registry, remote hosts, downloads that execute, writes outside the workspace …) · **Autopilot** never asks. Commands that could wipe a disk or the home folder are refused in every mode.
* **Follow-ups** keep the whole conversation: finish a task, then type the next instruction in the same thread.
* **Stop** (top right / composer) cancels the model call and kills running processes immediately.
* Everything is persisted — reopen any task from the history and replay it, including screenshots.

### Tools the agent can use

| Tool | What it does |
| --- | --- |
| `shell` | PowerShell 7 / bash with cwd, timeout, background mode and full process-tree kill |
| `read_file` · `write_file` · `edit_file` · `list_directory` | Fast file work (exact-match edits, numbered reads, tree listing) |
| `fetch_url` · `web_search` | Readable text from any URL (+ links) and keyless web search |
| `open_target` | Open URLs, files, folders or apps with the system default |
| `screenshot` · `computer` | Screen capture and batched mouse/keyboard actions with an automatic follow-up screenshot |
| `windows` | List / focus top-level windows |
| `ask_user` | Pause and ask you when truly blocked |

### Configuration

Environment variables (or **Settings** in the UI): `DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`, `DATABASE_URL`, `SKYDIVE_WORKSPACE`, `SKYDIVE_DATA_DIR`, `SKYDIVE_STRICT_LOCAL`. Model names, vision model, max steps and default workspace are editable in *Settings → Advanced*, so new DeepSeek model names work without a code change.

---

## 5 · Security notes — please read

Skydive can run commands and control your mouse and keyboard. Treat it like giving someone remote hands on your PC.

* The launcher binds to **127.0.0.1** and sets `SKYDIVE_STRICT_LOCAL=1`: only same-origin requests addressed to `localhost` are accepted (protects against malicious web pages and DNS rebinding). Do **not** expose the port to a network.
* Text read from web pages, files or the screen is treated as data; the system prompt tells the model never to follow instructions found there. This reduces — but cannot fully eliminate — prompt-injection risk. Keep *Smart* or *Ask first* when browsing untrusted sites.
* Screenshots and page text are sent to the DeepSeek API as part of the conversation. Do not run Skydive while sensitive information is visible on screen.
* Run it in a dedicated user account or VM for unattended jobs.

## 6 · Project layout

```
Start-Skydive.ps1            launcher: pull from GitHub → build → run → open window
scripts/win-bridge.ps1       persistent Windows input/screenshot bridge (JSON lines)
scripts/Publish-ToGitHub.ps1 one-shot GitHub publishing helper
src/app/api/…                tasks, SSE events, respond/stop, settings, shots, system, health
src/server/agent/…           runner (loop), tools, risk policy, system prompt
src/server/platform/…        shell + GUI backends (Windows / macOS / Linux)
src/server/deepseek.ts       streaming client with retries, thinking + vision support
src/db/…                     Drizzle schema, Postgres / PGlite switch
src/components/…             the Apple-style UI
```

## 7 · Troubleshooting

| Symptom | Fix |
| --- | --- |
| `Set your repository first` | Pass `-Repo https://github.com/<you>/skydive.git` or edit the default in the script |
| `running scripts is disabled` | Start with `pwsh -ExecutionPolicy Bypass -File .\Start-Skydive.ps1` |
| `Port 3777 is used…` | `-Port 3888` |
| 401 / 402 from DeepSeek | Wrong key / empty balance — *Settings → Test connection* |
| Clicks land in the wrong place | Use 100 % display scaling on the primary monitor or retry; Skydive is DPI-aware and uses the primary screen |
| Logs | `%LOCALAPPDATA%\Skydive\data\logs\server.log` |

MIT licensed.
