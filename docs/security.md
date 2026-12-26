# Data and security

[Back to the README](../README.md)

State lives in `DATA_DIR`:

- `fleetdeck.json` — admin password hash, two-factor settings, sessions, server records, saved
  database connections, app definitions with encrypted env values and
  deploy history, alert settings, AI connections and copilot chat
  history, audit log
- `secret.key` — the 32-byte master key, created on first start, mode `600`
- `metrics/` — one monitoring history file per server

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

## Two-factor sign-in

Settings, Two-factor sign-in adds a second step after the password: a 6-digit
code from any TOTP authenticator app. Turning it on signs out every other
browser and shows ten one-time recovery codes, stored only as hashes. A code
works once, and wrong codes are limited to 20 per 15 minutes across all
addresses.

If the phone and the recovery codes are both lost, turn it off from the
machine that runs Servup. Stop the service first, because it keeps its state
in memory:

```sh
sudo systemctl stop servup
sudo -u servup env DATA_DIR=/opt/servup/data node /opt/servup/server/dist/resetTwoFactor.js
sudo systemctl start servup
```

Files, cookies, and systemd units still carry the name the project started
with, `fleetdeck`.
