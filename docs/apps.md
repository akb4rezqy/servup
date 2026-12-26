# Apps

[Back to the README](../README.md)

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
