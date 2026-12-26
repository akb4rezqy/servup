# Limits

[Back to the README](../README.md)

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
