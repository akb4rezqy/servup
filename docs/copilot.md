# AI Copilot

[Back to the README](../README.md)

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
