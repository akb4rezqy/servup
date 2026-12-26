<p align="center">
  <img src="docs/images/logo.svg" alt="" width="80" height="80">
</p>

<h1 align="center">Servup</h1>

<p align="center">Look after your servers from one page, over plain SSH. Nothing to install on them.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache_2.0-0070f3" alt="License: Apache 2.0"></a>
  <img src="https://img.shields.io/badge/node-20%2B-417e38?logo=nodedotjs&logoColor=white" alt="Node.js 20 or newer">
  <img src="https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white" alt="Written in TypeScript">
  <a href="https://github.com/akb4rezqy/servup/releases/latest"><img src="https://img.shields.io/badge/Android-8%2B-34a853?logo=android&logoColor=white" alt="Android app for Android 8 or newer"></a>
</p>

![Six servers with their CPU, memory and disk use](docs/images/fleet.png)

## Features

- **Monitoring**: CPU, memory, disk, load and network for up to 30 days, plus [Telegram alerts](docs/monitoring.md)
- **Access**: Browser terminal, file manager, live logs
- **Apps**: [Deploy from git, a folder or Docker Compose](docs/apps.md), with rollback
- **Databases**: [Browse and query](docs/databases.md) MySQL, PostgreSQL, SQLite and MongoDB; read-only by default
- **System**: Docker, systemd, cron, Nginx, processes, ports, [disk cleanup](docs/disk.md)
- **AI Copilot**: [Ask about a server](docs/copilot.md) with Claude, OpenAI, Gemini or a local model
- **Sign-in**: Password with optional two-factor codes; [credentials encrypted at rest](docs/security.md)

<table>
  <tr>
    <td width="50%"><img src="docs/images/monitoring.png" alt="Monitoring charts for the last 24 hours"></td>
    <td width="50%"><img src="docs/images/copilot.png" alt="Copilot proposing a command that waits for approval"></td>
  </tr>
  <tr>
    <td><img src="docs/images/terminal.png" alt="Terminal in the browser"></td>
    <td><img src="docs/images/apps.png" alt="Apps with their status and last deploy"></td>
  </tr>
</table>

## Android app

[Download the APK](https://github.com/akb4rezqy/servup/releases/latest), then
sign in with your panel's `https://` address. Needs Android 8 or newer;
[source and build steps](android/README.md).

![The app's server list, monitoring charts and Copilot](docs/images/android.png)

## Try it

You need Node.js 20 or newer.

```sh
git clone https://github.com/akb4rezqy/servup.git
cd servup
npm install
npm run build
npm start
```

Open http://127.0.0.1:5011 and set the admin password.

## Run it on a server

Put the built copy in `/opt/servup`, owned by its own user:

```sh
sudo useradd --system --home-dir /opt/servup --shell /usr/sbin/nologin servup
sudo chown -R servup: /opt/servup
```

Create `/etc/systemd/system/servup.service`:

```ini
[Unit]
Description=Servup
After=network-online.target
Wants=network-online.target

[Service]
User=servup
WorkingDirectory=/opt/servup
ExecStart=/usr/bin/node server/dist/index.js
Environment=COOKIE_SECURE=1
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl enable --now servup
```

Servup only listens on `127.0.0.1`. Put HTTPS in front of it, for example with
Caddy:

```
panel.example.com {
  reverse_proxy 127.0.0.1:5011
}
```

Only on your home network? Use `http://192.168.1.10` (the server's own IP) in
place of the domain and remove `COOKIE_SECURE=1`. This is not encrypted, so
only do it on a network you trust.

> [!WARNING]
> Anyone who can sign in can open a terminal on every server you add. Use a
> strong password and turn on two-factor sign-in. Set the password before you
> make the panel public: the first visitor is asked to choose it.

Back up `data/fleetdeck.json` and `data/secret.key` together. One is useless
without the other.

## Configuration

<details>
<summary>Environment variables</summary>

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
| `UPLOAD_MAX_BYTES` | `104857600` | File manager upload size limit |

</details>

## More

[Copilot](docs/copilot.md) ·
[Apps](docs/apps.md) ·
[Databases](docs/databases.md) ·
[Monitoring and alerts](docs/monitoring.md) ·
[Disk cleanup](docs/disk.md) ·
[Security](docs/security.md) ·
[Limits](docs/limits.md)

## Development

`npm run dev` builds and starts the server. `npm test` covers sign-in, the
Copilot and disk cleanup; the other tabs have no automated tests yet. The
Android app is built and tested on GitHub Actions.

## License

[Apache 2.0](LICENSE). The bundled Geist fonts are under the SIL Open Font
License 1.1.
