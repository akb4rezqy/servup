# Servup

Servup is a small self-hosted dashboard for looking after a handful of
servers over SSH. Nothing is installed on the managed machines: Servup
connects with the credentials you give it, runs ordinary shell commands, and
shows what comes back.

It covers the day-to-day checks that usually mean opening several SSH
sessions: fleet load, memory and disk, monitoring history with charts, a
browser terminal, systemd units,
GNU screen sessions, Docker containers and images, cron jobs, Nginx sites,
a file manager, a database browser, an Apps tab that deploys and runs
web apps, processes, listening ports, and recent or live log lines.
It can also watch the fleet in the background and send Telegram alerts when
a server goes offline or crosses a CPU, memory, or disk threshold, and each
server has an AI copilot side panel that answers questions about that machine,
runs read-only diagnostic commands on its own, and proposes anything that
changes state for your approval.

## Design

The interface follows Vercel's Geist design language, adapted for a dashboard
rather than a marketing page: near-white canvas (`#fafafa`) and near-black ink
(`#171717`) in light mode, the inverse restraint (`#0a0a0a` canvas) in dark
mode, 1px hairline borders before any shadow, black primary buttons in light
mode and white in dark mode, 6px radius on controls and 12px on cards, and
blue (`#0070f3`) reserved for links, focus, and chart series. Status colors
stay semantic (green online, red offline/error, amber warning) so server state
reads at a glance. Dark is the default theme; the toggle in the top bar
switches and remembers the choice.

Type is Geist Sans for the interface and Geist Mono for code, terminal, and
small uppercase technical labels. Both are self-hosted variable fonts bundled
from Fontsource (`@fontsource-variable/geist` and
`@fontsource-variable/geist-mono`), so the panel renders correctly with no
internet access; the browser downloads only the latin subsets (about 52 kB
combined).

## Run it

Requirements: Node.js 20 or newer.

```sh
npm install
npm run build
npm start
```

The dashboard listens on `127.0.0.1:5011`. On first visit it asks you to set
the admin password. To set it without the setup screen, start with
`DASHBOARD_PASSWORD` in the environment; it is only used while no admin
password exists yet.

For development:

```sh
npm run dev
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `5011` | HTTP port |
| `DATA_DIR` | `./data` | Where state and the master key live |
| `DASHBOARD_PASSWORD` | unset | First-run admin password |
| `COOKIE_SECURE` | unset | Set to `1` when a TLS proxy fronts Servup |
| `ALERT_POLL_MS` | `60000` | How often each server is polled for alerts and monitoring samples |
| `ALERT_COOLDOWN_MS` | `1800000` | Reminder interval while a problem stays active |
| `TELEGRAM_API_BASE` | `https://api.telegram.org` | Telegram Bot API base URL |
| `ANTHROPIC_API_BASE` | `https://api.anthropic.com` | Claude API base URL |
| `OPENAI_API_BASE` | `https://api.openai.com/v1` | OpenAI API base URL |
| `GEMINI_API_BASE` | `https://generativelanguage.googleapis.com/v1beta/openai` | Gemini OpenAI-compatible base URL |
| `UPTIME_POLL_MS` | `60000` | How often each website is checked |
| `UPTIME_RETRY_MS` | `5000` | Wait before a failed website check is tried again |
| `UPLOAD_MAX_BYTES` | `104857600` | File manager upload size limit |

## Telegram alerts

Alerts are configured in Settings, in the Alerts section:

1. Create a bot by messaging [@BotFather](https://t.me/BotFather) on
   Telegram and sending `/newbot`. It replies with a bot token.
2. Send your new bot any message so it is allowed to reply to you. To alert
   a group instead, add the bot to the group.
3. Find the chat ID: message [@userinfobot](https://t.me/userinfobot) for
   your own ID, or add the bot to the group and check the group's ID there.
   Group chat IDs are negative numbers.
4. Paste the bot token and chat ID into Settings, pick which rules apply
   (server offline, CPU, memory, and disk thresholds), save, then use
   **Send test message** to confirm delivery.

Servup then checks every server once a minute. A message goes out when a
problem starts, a recovery message when it clears, and a reminder every
30 minutes while it stays active — not one message per check. The bot token
is stored encrypted with the same master key as SSH credentials and is never
shown again after saving; remove it in Settings to pause alerts.

## Website uptime

The Uptime page requests each website once a minute from the machine Servup
runs on. A failed request is tried again after a few seconds before the site
counts as down. Any answer below HTTP 400 is up, and so are 401 and 403: a
sign-in page or bot check still proves the site answers. The page shows the
last 24 hours, uptime over 24 hours, 7 days, and 30 days, response time,
recent outages, and the days left on the SSL certificate.

With Telegram alerts set up, a message goes out when a site goes down, when
it is back, as a reminder on the same interval as server alerts, and when a
certificate has 14, 7, 3, or 1 days left. Certificates that live for days
rather than months only use the stages shorter than a third of their life.

The checks cannot report that their own machine is off, because they stop
with it.

## Disk cleanup

The Disk tab of a server measures what can be deleted without losing data:
Docker build cache, untagged Docker images, old journal entries, rotated log
files, downloaded packages, packages nothing needs any more, and the npm and
pip caches of the SSH user. Nothing is deleted until you confirm an item, and
the dialog shows the exact command. The list is fixed in the backend; the
browser only sends which item to clean. Unused packages are removed only if
the list is still the one you saw. An SSH user other than root needs
passwordless sudo for the items outside its home directory.

Scan folders lists the largest folders for everything else. Servup does not
delete those.

## Monitoring history

The same background poll that drives alerts also records a metrics sample
per server every minute, whether or not Telegram alerts are configured.
Each server's Monitoring tab charts CPU, memory, and disk percentage, load
average, and network receive/send rates over the last 1 hour, 6 hours,
24 hours, 7 days, or 30 days, with min/average/max summaries, uptime
percentage, and the downtime periods in the selected range. Offline samples
break the chart line and downtime is shaded. The fleet cards carry a small
CPU sparkline for the last hour.

Samples are kept per server in `DATA_DIR/metrics/<server-id>.json` with
tiered retention so the files stay small: raw one-minute samples for
24 hours, 5-minute averages up to 7 days, hourly averages up to 30 days,
then dropped. Averaged points remember how much of their bucket was
offline, so uptime stays honest; downtime periods older than a day are
approximate to within their bucket. Deleting a server deletes its metrics
file. History only exists from when this version started polling — there
is no backfill. Disk percentage is the root filesystem, and network rates
come from the counters of the interface holding the default route (the
first sample after a restart or an outage has no rate).

## Databases

Each server has a Databases tab for MySQL/MariaDB, PostgreSQL, SQLite, and
MongoDB. Save a connection per database, then browse databases, tables or
collections, column structure, and rows (50 per page, sortable), or run a
query in the built-in editor.

How connections reach the database:

- **Host and port** (MySQL, PostgreSQL, MongoDB): Servup forwards through
  the server's SSH connection to the host and port as seen from that server,
  usually `127.0.0.1`. The database port does not need to be open to the
  outside, and nothing is installed on the managed machine. A database that
  only exists inside a Docker network is not reachable this way unless its
  port is published to the host.
- **SQLite**: give the absolute path of the database file on the server.
  Servup runs the `sqlite3` CLI there over SSH (needs sqlite3 3.33 or
  newer for JSON output); if the CLI or the file is missing, the tab says so.
- **MongoDB connection string**: used directly from Servup, for hosted
  databases such as Atlas that the managed server cannot reach itself.

Safety defaults, because this tab makes the panel a sensitive access point:

- Connections are **read-only by default**. The query editor then only runs
  reads (`SELECT`, `SHOW`, `DESCRIBE`, `EXPLAIN`, MongoDB `find`/`count`);
  writes, multi-statement input, and writes hidden in comments, string
  literals, or CTEs are refused before anything reaches the database.
  SQLite additionally opens the file with `-readonly`, and MySQL/PostgreSQL
  sessions are set read-only at the server where supported.
- Turning read-only off is per connection and shows a warning. Even then,
  `DROP`, `TRUNCATE`, and `DELETE`/`UPDATE` without a `WHERE` clause (or
  MongoDB `deleteMany`/`updateMany` with an empty filter) need explicit
  confirmation before they run.
- Queries are capped at 500 result rows and a 10 second timeout. One
  statement at a time.
- Passwords and connection strings are encrypted with the same master key
  as SSH credentials, are never shown again after saving, and never appear
  in API responses, error messages, or the audit log. Query audit entries
  record the statement type, row count, and duration — never the SQL text.
- Use a database user with limited rights instead of root where you can.
  Anyone who can log in to Servup can use every saved connection, so the
  read-only default and a limited database user are the real guardrails.

## Apps

Each server has an Apps tab: define an application once, then deploy,
start, stop, restart, watch its logs, and roll it back from the panel.
Three source types:

- **Git repository** — repo URL, branch, and a directory on the server.
  Deploy clones when the directory is empty, otherwise fetches, checks
  out the branch, and pulls fast-forward only. The commit before and
  after is recorded. Cloning uses the server's own git credentials, so
  private repositories need a deploy key or token already configured
  there; Servup never sees it.
- **Existing folder** — a directory that is already on the server.
- **Docker Compose** — path to a compose file. Deploy pulls images (a
  pull failure only warns, so locally built images still deploy), then
  `docker compose up -d`. Stop is `docker compose down` without `-v`, so
  volumes survive.

Git and folder apps run as a systemd unit Servup writes and owns,
`fleetdeck-app-<slug>.service`, with `Restart=on-failure`, the app
directory as working directory, and an env file (below). Root SSH users
get system units in `/etc/systemd/system`; regular users get user units
under `~/.config/systemd/user` and Servup attempts
`loginctl enable-linger` so the app also starts at boot. Servup only
ever creates, changes, or removes its own `fleetdeck-app-*` units.
Deleting an app stops and removes the unit (or brings the compose stack
down) and deletes the env file, but never deletes the app directory or
repository.

A deploy runs in stages — source, configure, build, restart, health —
streaming output live to the browser, and records history per app:
time, kind, success or the stage that failed, commits, duration, and
the tail of the output. One deploy per app at a time; a second deploy
or a start/stop/restart during a deploy is refused. The optional build
command runs in the app directory with the env file loaded and a
10 minute timeout. The health check polls `http://127.0.0.1:<port>` plus
the configured path until it answers with an HTTP status below 500
(4xx counts as up: the app answered). Rollback, for git apps, resets to
the previous successful deploy's commit with `git reset --hard` after an
explicit confirmation that local changes on the server will be lost,
then rebuilds and restarts.

Memory limits exist because the target is often a small box where one
hungry build can take every other service down with it. The build
memory limit (default 768 MB) is enforced with
`systemd-run --scope -p MemoryMax=...` when a scope probe succeeds; if
systemd scopes are unavailable the deploy output warns and the build
runs unlimited. The runtime limit (default 512 MB) becomes `MemoryMax`
in the unit. Clearing either field removes the limit, and the form
warns about it.

Environment variables are stored encrypted in Servup, written to the
server on save and on deploy as a mode `600` env file
(`/etc/fleetdeck/<slug>.env` for root, `~/.config/fleetdeck/<slug>.env`
otherwise), and passed to compose with `--env-file`. Values are never
shown again after saving: the form lists keys as "configured", a blank
value keeps the stored one, typing replaces it, removing the row
deletes it. Values never appear in API responses, deploy output, or
the audit log (which records key names only). If a port is configured
and no `PORT` variable is set, Servup injects `PORT=<port>` into
the env file. Values must be single-line.

A domain can be recorded per app. Servup does **not** change your
reverse proxy: the Domain button shows a ready-to-paste Caddy snippet
(`domain { reverse_proxy 127.0.0.1:<port> }`) and the equivalent
Cloudflare Tunnel public hostname to add by hand, once.

## AI Copilot

Each server detail page has a Copilot side panel: a chat with an AI model
about that server. Add one or more providers under Settings, AI connections,
then pick the model in the panel:

| Provider | Address | API key |
| --- | --- | --- |
| Claude | fixed (Anthropic API, through the official SDK) | required |
| OpenAI | fixed | required |
| Gemini | fixed (Google's OpenAI-compatible API) | required |
| Custom | any OpenAI-compatible `/v1` URL, for example `https://openrouter.ai/api/v1` or Ollama at `http://127.0.0.1:11434/v1` | as the provider requires |

API access is billed by each provider separately from chat subscriptions
such as Claude Pro or ChatGPT Plus. Use Load models to pick from the names
the provider lists, and Test connection to check the address, key, and
model before saving. API keys are encrypted with the same vault as SSH
credentials and are never shown again. Moving a custom connection to another
host clears its saved key unless a new one is entered, so one provider's key
is never sent to another.

The selected model is shared by all servers. Switching to another provider
in the middle of a conversation asks first, because the whole conversation
goes to the new provider with the next message. Servup never switches
provider on its own when one fails. An answer that is cut off (length limit,
error, Stop) never turns half a command into a proposal.

With each message, Servup sends the provider a small snapshot of the
server: name, OS and kernel, uptime, load, CPU, memory, and disk use, the
systemd services that have failed, and the top processes by CPU. SSH
credentials, tokens, and environment values are never included, and
secret-looking values in process command lines and approved command output
(`--token=...`, `password=...`, bearer tokens, key-shaped strings) are
redacted before anything is sent. Note that the rest of those command lines
and outputs does become part
of the conversation, so treat the provider as a place that data reaches;
with a local gateway or Ollama it stays on your own machines. Chat history
is stored per server (last 100 messages) and can be cleared from the panel.

The model can propose shell commands. Servup classifies each proposal
in the backend into one of three classes, and the approval mode under
Settings, Copilot command approval decides which classes run without a click:

- **Read-only runs automatically** (the default): diagnostics that change
  nothing — `df`, `free`, `ls`, `cat`/`head`/`tail`, `ps`, `ss`,
  `systemctl status` and friends, `journalctl`, `docker ps`/`logs`,
  `screen -ls`, `crontab -l`, `nginx -t`, `grep`, `find`
  without `-delete`/`-exec`, `git status`/`log`/`diff`, a localhost
  `curl` health check, and similar — run as soon as the model proposes
  them, shown as a compact "Read-only, ran automatically" card. Anything
  that changes state still waits for Approve and run.
- **Ask for every command**: the old behaviour; every proposal waits for
  your click, read-only checks included.
- **Everything except destructive runs automatically**: state-changing
  commands such as service restarts, package installs, and file edits
  also run without a click. The settings page warns about this in plain
  language; only destructive commands still ask.

Classification is conservative. Read-only is an allowlist, not a
blocklist: a command Servup does not recognise is never read-only,
and neither is one hiding work behind `sudo`, `xargs`, a subshell,
command substitution, an environment assignment, or a redirect to a
file. A chain (`&&`, `;`, `|`, `||`) is read-only only when every
segment is, so `ps aux | grep node | head` qualifies and
`df -h && systemctl restart nginx` does not. Reads that would hand the
provider a secret are not read-only either: `.env` files, private keys,
token/credential files, `~/.ssh`, `/etc/shadow`, a process `environ`,
`env`/`printenv` dumps, and the environment-dumping forms
`docker inspect`, `docker compose config`, `systemctl show`/`cat`, and
`kubectl get secret` all wait for a click. At most five commands run
automatically per answer, and the chat continues itself at most five
rounds to interpret automatic results before handing back to you.

Commands execute over the existing SSH connection with a 30 second
timeout and capped output, and the exit code and output are shown in the
chat and sent back to the model so it can interpret them. Rejecting a
proposal records the refusal and tells the model. Commands that match
destructive patterns (recursive deletes, `mkfs`, `dd` to a device,
shutdown/reboot, firewall flushes, `systemctl stop`/`disable`, `kill -9`,
recursive `chmod`/`chown`, truncating system files, and similar) need an
extra confirmation dialog in every mode; the check runs on the backend,
not just in the page. It is a pattern list, not a sandbox: a command
that runs does so as the server's SSH user with that user's full rights,
so read state-changing proposals before approving them, and think twice
before choosing the third mode.

Answers render as markdown (emphasis, inline and fenced code with a copy
button, headings, lists, links, and simple tables) through a small
built-in renderer; raw HTML in an answer is shown as text, never
executed. Proposal cards have their own copy button for the command. If
the provider errors, Retry re-asks without duplicating your message.

Answers are capped at 1500 tokens and provider requests time out after two
minutes; Stop ends a streaming answer and keeps the partial text. Settings
changes, messages (length only), proposals, approvals, rejections,
executions, and destructive detections are written to the audit log. The
API key appears in none of them.

## Data and security

State lives in `DATA_DIR`:

- `fleetdeck.json` — admin password hash, two-factor settings, sessions, server records, saved
  database connections, app definitions with encrypted env values and
  deploy history, alert settings, AI connections and copilot chat
  history, audit log
- `secret.key` — the 32-byte master key, created on first start, mode `600`
- `metrics/` — one monitoring history file per server
- `uptime.json` — website uptime history

SSH passwords, private keys, database passwords and connection strings,
app environment values, the Telegram bot token, the two-factor secret, and
the AI provider API key
are encrypted with AES-256-GCM before they reach the
JSON file. The admin password is hashed with scrypt and a random
salt. Session cookies are `httpOnly` with `SameSite=Lax`, and login attempts
are rate limited.

Host keys are pinned on first connection (trust on first use). If a server
later presents a different host key, Servup refuses to connect and says
so, instead of silently accepting it. If you rebuild a server and its host
key legitimately changes, edit the server entry and save it with the new
host or port, which clears the pin; removing and re-adding the server also
works.

Back up `fleetdeck.json` and `secret.key` together. Without the key, stored
SSH credentials cannot be decrypted.

Servup binds to `127.0.0.1` only. Put a reverse proxy or a tunnel with
TLS in front of it before reaching it from another machine, and set
`COOKIE_SECURE=1` in that setup. Whoever can log in to Servup can open a
terminal on every managed server, so treat the admin password accordingly.

### Two-factor sign-in

Settings, Two-factor sign-in adds a second step after the password: a 6-digit
code from any TOTP authenticator app. Turning it on signs out every other
browser and shows ten one-time recovery codes, stored only as hashes. A code
works once, and wrong codes are limited to 20 per 15 minutes across all
addresses.

If the phone and the recovery codes are both lost, turn it off from the
machine that runs Servup. Stop the service first, because it keeps its state
in memory:

```sh
systemctl stop fleetdeck
DATA_DIR=/root/fleetdeck/data node /root/fleetdeck/server/dist/resetTwoFactor.js
systemctl start fleetdeck
```

## Tests

```sh
npm run build
npm test
```

`npm run test:auth` covers sign-in, rate limits, two-factor sign-in, and the
WebSocket origin check against a temporary data directory. `npm run test:ai`
covers AI connections and the Copilot chat against mock providers.
`npm run test:disk` covers disk cleanup over SSH with stand-in commands, and
`npm run test:uptime` covers website checks and their Telegram messages.

The integration test (`tests/integration.mjs`, currently missing from this
copy) starts a dummy SSH server with canned command output,
an in-memory SFTP filesystem, and an emulated `sqlite3` CLI, a mock Telegram
Bot API, and a mock OpenAI-compatible provider with streaming chat
completions, boots Servup against a temporary data directory, and exercises
setup, login, server creation, fleet metrics, services, Docker, cron
add/delete, Nginx sites and reload, file
listing/upload/download/edit/mkdir/rename/delete, database connection
saving without secret leakage, SQLite browse and query editing with
read-only enforcement, multi-statement rejection, destructive confirmation,
statement classification edge cases, MySQL/PostgreSQL/MongoDB tunnel wiring
up to the protocol handshake against a non-database listener, alert
settings, threshold and offline alerts with recovery, monitoring history
recording with offline gaps, summaries, sparkline, retention downsampling,
metrics file cleanup on server deletion, app definitions without env
leakage, git deploy with clone/build/health and history, pull and
rollback, failed-build recording, concurrent-deploy refusal, systemd
start/stop/restart, compose deploy/logs/delete, folder deploy, copilot settings without key leakage, provider test success
and clean failure, streamed chat with server context and no credentials,
command proposal parsing, approve/reject, destructive confirmation,
approval modes (read-only auto-run, chains/redirects/sudo/unknown
commands held back, always-ask, auto-except-destructive),
provider error scrubbing, conversation clearing,
processes, ports,
static and live logs, and the terminal websocket. The MySQL, PostgreSQL,
and MongoDB drivers are not exercised against live databases in the test;
only their tunnel path and clean failure on a bad endpoint are. The copilot
is likewise tested against the mock provider, not a live OpenAI, OpenRouter,
gateway, or Ollama endpoint.

## Limits

- One admin account; no roles.
- Metrics assume a Linux target with `/proc`, `df`, `ps`, and `ss`.
- The systemd and journal views need `systemctl` and `journalctl` on the
  target. Screen sessions are listed when GNU screen is installed.
- Docker and Nginx tabs show a clear empty state when the tool is missing or
  the SSH user cannot reach it. Docker actions need daemon access; Nginx
  reload needs permission to reload the service.
- Cron editing only touches the SSH user's crontab. System entries from
  `/etc/crontab` and `/etc/cron.d` are read-only, and comments and
  environment lines in the user crontab are preserved on rewrite.
- Nginx site parsing is deliberately simple (`server_name`, `listen`, and
  `root`); the full config is always available read-only in the tab.
- Log views fetch the last 200 lines on demand. Live tail streams over a
  websocket, keeps the newest 1000 lines in the browser, and stops when the
  tab is closed.
- The file manager works over SFTP as the SSH user, so it can only touch
  what that user can. Uploads are capped at 100 MB by default and overwrite
  a same-named file. The built-in editor only opens text files up to
  512 KB; binary files are refused. Directory listings show at most 5000
  entries.
- Alert rules are global, not per server. Alert state is kept in memory, so
  restarting Servup re-sends one alert for each problem that is still
  active. Thresholds use the same metrics as the fleet view; disk usage is
  the root filesystem only.
- Monitoring history starts empty and fills from the first poll after this
  version starts; sample cadence follows `ALERT_POLL_MS`. Summary min/max
  over ranges older than a day are over averaged points, so short spikes
  flatten out. Network rates need a default route on the target and are
  empty on the first sample after a restart or outage.
- Apps: git and folder apps need systemd on the target; compose apps
  need Docker with the compose plugin. Deploy output is buffered in
  Servup's memory, so restarting Servup mid-deploy loses the
  stream and the history entry for that deploy, though the work on the
  target may have completed. A build that ignores SIGTERM can outlive
  its timeout when the `timeout` command is missing on the target.
  Health checks need `curl` on the target and are skipped with a
  warning without it. Env values are single-line, and an app's own
  build/start commands can of course print whatever they like,
  including their environment. Domain routing stays manual (snippet
  only); Servup never edits Caddy or Nginx configuration.
- The database browser opens a fresh connection per request; there is no
  connection pool to tune. Query results stop at 500 rows (a plain `SELECT`
  without its own `LIMIT` gets one appended), and a query that returns no
  rows shows no column headers for SQLite, whose CLI reports none. SQLite
  result columns with duplicate names collapse into one. MongoDB collection
  structure is sampled from the first document, and host/port MongoDB
  connections authenticate against the `admin` database; use a connection
  string when the user lives elsewhere.
- Copilot: one selected model for the whole panel, one conversation per
  server, no attachments or tool use beyond proposed commands. The
  destructive-command check is a pattern list; it cannot recognise every
  harmful command. The read-only classifier is an allowlist and errs
  toward asking, but it judges the command text, not what a program does
  with its arguments, so a read-only classification is a strong hint,
  not a proof. Custom providers must speak OpenAI-style streaming chat
  completions.
