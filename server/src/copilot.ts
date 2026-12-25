import crypto from "node:crypto";
import type { Metrics, ProcessInfo, SystemdUnit } from "./parsers";
import { listClaudeModels, streamClaude, testClaude } from "./claude";
import type {
  AiProvider,
  ApprovalMode,
  CommandClass,
  CopilotMessage,
  CopilotProposal,
} from "./store";

// AI Copilot: chat with an AI provider about one managed server. Claude goes
// through the Anthropic SDK (see claude.ts), the rest speak the OpenAI API. The model never runs anything itself; it proposes shell commands
// in a fenced block, Fleetdeck classifies each proposal (read-only,
// state-changing, destructive), and the admin's approval mode decides
// which classes run automatically and which wait for a click.

export class CopilotHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly needsConfirm = false,
  ) {
    super(message);
  }
}

export interface ProviderConfig {
  provider: AiProvider;
  baseUrl: string;
  model: string;
  // Null for local endpoints that need no key (Ollama, some gateways).
  apiKey: string | null;
}

export interface ChatTurn {
  role: "system" | "user" | "assistant";
  content: string;
}

const MAX_ANSWER_TOKENS = 1500;
// Gemini counts its hidden thinking against the limit, like the reasoning
// models handled below, but accepts max_tokens.
const MAX_GEMINI_TOKENS = 8000;
const PROVIDER_TIMEOUT_MS = 120 * 1000;
const TEST_TIMEOUT_MS = 15 * 1000;
// History sent to the provider is capped by both count and size so a long
// conversation cannot quietly grow the bill or blow the context window.
const MAX_HISTORY_MESSAGES = 30;
const MAX_HISTORY_CHARS = 24000;
const MAX_COMMAND_OUTPUT_CHARS = 8000;

export const COMMAND_FENCE = "fleetdeck-command";

// Process command lines and command output can carry secrets the admin never
// meant to share (a bot started with --token=..., a config dump). Anything
// bound for the provider passes through here first.
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  // PEM blocks first: the base64 body matches no key=value shape.
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    "[redacted private key]",
  ],
  [/(https?:\/\/)[^/@\s]+@/g, "$1[redacted]@"],
  [/\bBearer\s+\S+/gi, "Bearer [redacted]"],
  [
    /(--(?:token|api[-_]?key|secret|password|passwd|auth)(?:=|\s+))(\S+)/gi,
    "$1[redacted]",
  ],
  // Env-style names carry the secret word anywhere, not just at the start:
  // PIXPAYZ_API_KEY=, JWT_ACCESS_SECRET=, MYSQL_ROOT_PASSWORD=, BOT_TOKEN=.
  // The old \b(token|...) missed every one of those, because "_" is a word
  // character, so there is no boundary before the secret word.
  [
    /(["']?[A-Za-z0-9_-]*(?:token|api[-_]?key|secret|password|passwd|credential|private[-_]?key|access[-_]?key|client[-_]?secret)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi,
    "$1[redacted]",
  ],
  [
    /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}|\d{8,10}:AA[A-Za-z0-9_-]{30,})\b/g,
    "[redacted]",
  ],
];

export function redactSecrets(text: string): string {
  let result = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

export function buildSystemPrompt(
  serverName: string,
  context: string,
  approvalMode: ApprovalMode = "auto-readonly",
): string {
  const approvalRules =
    approvalMode === "always-ask"
      ? [
          "- The admin sees each proposal as a card and must approve it before anything runs. Never claim a command has run; wait for its result in the conversation.",
        ]
      : approvalMode === "auto-except-destructive"
        ? [
            "- Read-only and state-changing commands run automatically as soon as you propose them; the admin does not click anything first. Their results come back in the conversation, so propose a command, then interpret its result on the next turn. Never claim a result you have not seen.",
            "- Because state-changing commands run without a click, explain what you are about to change and why in the text before the proposal, and only propose a change when it is clearly the right step.",
          ]
        : [
            "- Read-only diagnostic commands (status, logs, listing, metrics) run automatically as soon as you propose them; the admin does not click anything first. Their results come back in the conversation, so propose the check, then interpret its result on the next turn. Never claim a result you have not seen, and do not ask permission for read-only checks.",
            "- Combine related read-only checks into one proposal when that makes sense (for example `df -h && free -m && uptime`) instead of proposing them one card at a time.",
            "- Commands that change state still wait for the admin to approve them. Explain what will change and why in the text before proposing one.",
          ];
  return [
    "You are the operations copilot inside Fleetdeck, a dashboard that manages servers over SSH.",
    `You are helping the admin look after the server "${serverName}".`,
    "Answer in the language the admin writes in. Be concise and concrete.",
    "Base operational claims on the server context below and on command results in the conversation. If the data is not enough to answer, say so and propose a read-only diagnostic command instead of guessing.",
    "",
    "You cannot run commands yourself. When a shell command would help, propose it in exactly this format, one command per block:",
    "",
    "```" + COMMAND_FENCE,
    "reason: one short line explaining what the command does and why",
    "command: the exact shell command",
    "```",
    "",
    "Rules for proposals:",
    ...approvalRules,
    "- Prefer read-only diagnostics first (status, logs, listing) before anything that changes state.",
    "- Keep each command self-contained and non-interactive; no editors, pagers, or prompts. Add flags like --no-pager where needed.",
    "- Destructive commands (deleting files, stopping services, killing processes, rebooting) need an extra confirmation from the admin. Only propose them when they are clearly the right step, and say plainly what will be lost or interrupted.",
    "- Never ask for or print credentials, tokens, private keys, or env file contents.",
    "",
    "Current server context (collected by Fleetdeck just now):",
    context,
  ].join("\n");
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10));
  const value = bytes / 1024 ** index;
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export interface ServerContextInput {
  serverName: string;
  status: "online" | "offline";
  metrics: Metrics | null;
  overviewError: string | null;
  failedUnits: SystemdUnit[] | null;
  topProcesses: ProcessInfo[] | null;
}

// Deliberately excludes the SSH host, username, and anything credential
// shaped: the provider gets operational state, not access details.
export function buildServerContext(input: ServerContextInput): string {
  const lines: string[] = [`Server: ${input.serverName} (${input.status})`];
  const metrics = input.metrics;
  if (metrics) {
    const memoryPercent =
      metrics.memoryTotalBytes > 0
        ? Math.round((metrics.memoryUsedBytes / metrics.memoryTotalBytes) * 100)
        : 0;
    const diskPercent =
      metrics.diskTotalBytes > 0
        ? Math.round((metrics.diskUsedBytes / metrics.diskTotalBytes) * 100)
        : 0;
    lines.push(
      `Hostname: ${metrics.hostname}`,
      `OS: ${metrics.os}, kernel ${metrics.kernel}`,
      `Uptime: ${formatUptime(metrics.uptimeSeconds)}`,
      `Load average: ${metrics.load.map((value) => value.toFixed(2)).join(" / ")} (1/5/15 min), ${metrics.cpuCount} CPU cores`,
      `CPU: ${metrics.cpuPercent.toFixed(1)}%`,
      `Memory: ${formatBytes(metrics.memoryUsedBytes)} of ${formatBytes(metrics.memoryTotalBytes)} (${memoryPercent}%)`,
      `Disk /: ${formatBytes(metrics.diskUsedBytes)} of ${formatBytes(metrics.diskTotalBytes)} (${diskPercent}%)`,
    );
  } else if (input.overviewError) {
    lines.push(`Metrics unavailable: ${input.overviewError}`);
  }

  if (input.failedUnits === null) {
    lines.push("Failed systemd units: could not be collected");
  } else if (input.failedUnits.length === 0) {
    lines.push("Failed systemd units: none");
  } else {
    lines.push(
      `Failed systemd units (${input.failedUnits.length}): ` +
        input.failedUnits
          .slice(0, 10)
          .map((unit) => `${unit.unit} (${unit.description || unit.sub})`)
          .join("; "),
    );
  }

  if (input.topProcesses === null) {
    lines.push("Top processes: could not be collected");
  } else if (input.topProcesses.length > 0) {
    lines.push("Top processes by CPU:");
    for (const process of input.topProcesses.slice(0, 8)) {
      const rawCommand = redactSecrets(process.command);
      const command =
        rawCommand.length > 120 ? `${rawCommand.slice(0, 117)}...` : rawCommand;
      lines.push(
        `- pid ${process.pid} ${process.user} cpu ${process.cpuPercent.toFixed(1)}% mem ${process.memoryPercent.toFixed(1)}% ${command}`,
      );
    }
  }

  const context = lines.join("\n");
  return context.length > 3000 ? `${context.slice(0, 3000)}\n[context truncated]` : context;
}

// Converts stored history into provider turns. Command results and
// rejections become user-role notes so the model can interpret them on the
// next turn; the original assistant text (fences included) goes back as-is.
export function historyToTurns(messages: CopilotMessage[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      turns.push({ role: "user", content: message.text });
    } else if (message.role === "assistant") {
      if (message.text.trim()) turns.push({ role: "assistant", content: message.text });
    } else if (message.rejected) {
      turns.push({
        role: "user",
        content: `[The admin rejected the proposed command: ${message.command}. It was not run.]`,
      });
    } else {
      const redacted = redactSecrets(message.output);
      const output =
        redacted.length > MAX_COMMAND_OUTPUT_CHARS
          ? `${redacted.slice(0, MAX_COMMAND_OUTPUT_CHARS)}\n[output truncated]`
          : redacted;
      turns.push({
        role: "user",
        content:
          `[Result of the command${message.autoRan ? ", which ran automatically" : ""}]\n$ ${message.command}\n` +
          `Exit code: ${message.exitCode ?? "unknown"}\nOutput:\n${output || "(no output)"}`,
      });
    }
  }
  let kept = turns.slice(-MAX_HISTORY_MESSAGES);
  let total = kept.reduce((sum, turn) => sum + turn.content.length, 0);
  while (kept.length > 1 && total > MAX_HISTORY_CHARS) {
    total -= kept[0].content.length;
    kept = kept.slice(1);
  }
  return kept;
}

// --- Proposal parsing ---------------------------------------------------------

const FENCE_PATTERN = new RegExp(
  "```" + COMMAND_FENCE + "[ \\t]*\\r?\\n([\\s\\S]*?)(?:\\r?\\n```|$)",
  "g",
);

function parseProposalBody(body: string): { command: string; reason: string } | null {
  const lines = body.split("\n");
  let reason = "";
  const commandLines: string[] = [];
  let inCommand = false;
  for (const line of lines) {
    if (!inCommand) {
      const reasonMatch = line.match(/^\s*reason\s*:\s*(.*)$/i);
      if (reasonMatch) {
        reason = reasonMatch[1].trim();
        continue;
      }
      const commandMatch = line.match(/^\s*command\s*:\s?(.*)$/i);
      if (commandMatch) {
        inCommand = true;
        if (commandMatch[1].trim()) commandLines.push(commandMatch[1]);
        continue;
      }
      if (!line.trim()) continue;
      // No labels at all: the whole block is the command.
      inCommand = true;
      commandLines.push(line);
    } else {
      commandLines.push(line);
    }
  }
  const command = commandLines.join("\n").trim();
  if (!command) return null;
  return { command, reason };
}

export function parseProposals(text: string): CopilotProposal[] {
  const proposals: CopilotProposal[] = [];
  for (const match of text.matchAll(FENCE_PATTERN)) {
    const parsed = parseProposalBody(match[1]);
    if (!parsed) continue;
    proposals.push({
      id: crypto.randomUUID(),
      command: parsed.command,
      reason: parsed.reason,
      destructive: isDestructiveCommand(parsed.command),
      commandClass: classifyCommand(parsed.command),
      state: "pending",
    });
  }
  return proposals;
}

export type CopilotSegment =
  | { type: "text"; text: string }
  | { type: "proposal"; proposal: CopilotProposal };

// Splits a stored assistant message into renderable segments, pairing each
// fenced block with its stored proposal in order.
export function messageSegments(
  text: string,
  proposals: CopilotProposal[],
): CopilotSegment[] {
  const segments: CopilotSegment[] = [];
  let lastIndex = 0;
  let proposalIndex = 0;
  for (const match of text.matchAll(FENCE_PATTERN)) {
    const parsed = parseProposalBody(match[1]);
    if (!parsed) continue;
    const before = text.slice(lastIndex, match.index).trim();
    if (before) segments.push({ type: "text", text: before });
    const proposal = proposals[proposalIndex];
    proposalIndex += 1;
    if (proposal) segments.push({ type: "proposal", proposal });
    lastIndex = match.index + match[0].length;
  }
  const rest = text.slice(lastIndex).trim();
  if (rest) segments.push({ type: "text", text: rest });
  // A proposal whose block no longer parses (should not happen) still shows.
  for (; proposalIndex < proposals.length; proposalIndex += 1) {
    segments.push({ type: "proposal", proposal: proposals[proposalIndex] });
  }
  return segments;
}

// Incremental splitter for streaming: text outside command fences is emitted
// as it arrives; a fence is held back until it closes, then emitted as a
// proposal. Partial fence markers at the buffer tail are held too, so the
// raw markup never flashes in the UI.
export class ProposalStreamParser {
  private buffer = "";
  private inFence = false;
  readonly proposals: CopilotProposal[] = [];

  constructor(
    private readonly onText: (text: string) => void,
    private readonly onProposal: (proposal: CopilotProposal) => void,
  ) {}

  push(chunk: string): void {
    this.buffer += chunk;
    this.drain(false);
  }

  // complete is false when the answer was cut off (error, token limit, Stop).
  // Half a command must then never become one: it stays plain text.
  finish(complete: boolean): void {
    this.drain(true);
    if (this.buffer) {
      // A model that ended normally without closing the fence still meant the
      // command; if it does not parse it is plain text, so nothing is lost.
      if (this.inFence && complete) {
        const parsed = parseProposalBody(this.buffer);
        if (parsed) this.emitProposal(parsed);
        else this.onText(this.buffer);
      } else {
        this.onText(this.buffer);
      }
      this.buffer = "";
    }
  }

  private emitProposal(parsed: { command: string; reason: string }): void {
    const proposal: CopilotProposal = {
      id: crypto.randomUUID(),
      command: parsed.command,
      reason: parsed.reason,
      destructive: isDestructiveCommand(parsed.command),
      commandClass: classifyCommand(parsed.command),
      state: "pending",
    };
    this.proposals.push(proposal);
    this.onProposal(proposal);
  }

  private drain(final: boolean): void {
    for (;;) {
      if (!this.inFence) {
        const open = this.buffer.indexOf("```" + COMMAND_FENCE);
        if (open === -1) {
          // Hold back a tail that could still grow into a fence marker.
          const hold = final ? 0 : partialFenceTail(this.buffer);
          const emit = this.buffer.slice(0, this.buffer.length - hold);
          if (emit) this.onText(emit);
          this.buffer = this.buffer.slice(emit.length);
          return;
        }
        const before = this.buffer.slice(0, open);
        if (before) this.onText(before);
        const afterMarker = this.buffer.slice(open + 3 + COMMAND_FENCE.length);
        const newline = afterMarker.indexOf("\n");
        if (newline === -1 && !final) {
          // Fence line not complete yet; wait for the rest of it.
          this.buffer = this.buffer.slice(open);
          return;
        }
        this.buffer = newline === -1 ? "" : afterMarker.slice(newline + 1);
        this.inFence = true;
      } else {
        const close = this.buffer.indexOf("\n```");
        if (close === -1) {
          if (!final) return;
          return; // finish() flushes the remainder
        }
        const body = this.buffer.slice(0, close);
        const rest = this.buffer.slice(close + 4);
        const newline = rest.indexOf("\n");
        this.buffer = newline === -1 ? rest : rest.slice(newline + 1);
        this.inFence = false;
        const parsed = parseProposalBody(body);
        if (parsed) this.emitProposal(parsed);
        else if (body.trim()) this.onText(body);
      }
    }
  }
}

// Length of the longest buffer suffix that is a proper prefix of the fence
// opening marker, so a marker split across stream chunks is not leaked.
function partialFenceTail(buffer: string): number {
  const marker = "```" + COMMAND_FENCE;
  const max = Math.min(buffer.length, marker.length - 1);
  for (let length = max; length > 0; length -= 1) {
    if (buffer.endsWith(marker.slice(0, length))) return length;
  }
  return 0;
}

// --- Destructive command detection -------------------------------------------
// Heuristic, applied in the backend before execution: a match does not block
// the command, it forces one extra explicit confirmation. False positives
// cost a click; false negatives are why approval is required for everything.

const DESTRUCTIVE_PATTERNS: RegExp[] = [
  // Recursive or forced removal.
  /\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\b|--recursive\b|--force\b)/,
  /\bfind\b[^|;&]*\s-delete\b/,
  /\bshred\b/,
  // Filesystem and device destruction.
  /\bmkfs(?:\.[a-z0-9]+)?\b/,
  /\bwipefs\b/,
  /\bdd\b[^|;&]*\bof=\/dev\//,
  />\s*\/dev\/(?:sd|nvme|vd|hd|mmcblk)/,
  // Power state.
  /\b(?:shutdown|reboot|poweroff|halt)\b/,
  /\binit\s+[06]\b/,
  /\bsystemctl\s+(?:poweroff|reboot|halt|kexec)\b/,
  // Stopping or disabling services.
  /\bsystemctl\s+(?:stop|disable|mask|kill)\b/,
  /\bservice\s+\S+\s+stop\b/,
  // Hard kills.
  /\bkill\s+(?:-9\b|-KILL\b|-s\s+KILL\b)/,
  /\b(?:pkill|killall)\s+(?:-9\b|-KILL\b)/,
  // Firewall flushes can lock the admin out of the box.
  /\biptables\s+(?:-F\b|--flush\b)/,
  /\bnft\s+flush\b/,
  /\bufw\s+(?:disable|reset)\b/,
  // Recursive permission/ownership changes.
  /\b(?:chmod|chown)\s+(?:-[a-zA-Z]*R[a-zA-Z]*\b|--recursive\b)/,
  // Truncating files, especially system ones.
  /\btruncate\b/,
  /(?:^|[;&|]\s*):\s*>\s*\//,
  />\s*\/(?:etc|usr|boot|var\/lib|root)\//,
  // Account removal.
  /\b(?:userdel|groupdel)\b/,
  // Killing processes by name, including the screen sessions his bots run in.
  /\b(?:pkill|killall)\b/,
  /\bscreen\b[^|;&]*\s-X\s+(?:quit|kill)\b/,
  // Discarding work in a repo.
  /\bgit\s+reset\s+--hard\b/,
  /\bgit\s+clean\s+(?:-[a-zA-Z]*f|--force\b)/,
  // Removing containers, volumes, or everything Docker can prune.
  /\bdocker\s+(?:rm|rmi|volume\s+rm|network\s+rm|system\s+prune|container\s+prune|image\s+prune|volume\s+prune)\b/,
  // Wiping the crontab or the SSH access list.
  /\bcrontab\s+-r\b/,
  />\s*\S*\.ssh\/(?:authorized_keys|id_[a-z0-9]+)\b/,
  /\bfind\b[^|;&]*\s-exec\s+rm\b/,
];

export function isDestructiveCommand(command: string): boolean {
  // Check each shell segment so "echo ok; rm -rf /" is still caught, and a
  // leading sudo or env assignment does not hide the real command.
  const segments = command.split(/(?:&&|\|\||[;|\n])/);
  return segments.some((segment) => {
    const cleaned = segment
      .trim()
      .replace(/^(?:sudo\s+)+/, "")
      .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/, "");
    return DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(cleaned));
  });
}

// --- Command classification ---------------------------------------------------
// Three classes drive the approval modes: read-only commands change
// nothing, state-changing ones do, destructive ones match the patterns
// above. Read-only is an allowlist, deliberately conservative: anything
// the classifier does not recognise, and any shell construct that can hide
// a second command (subshells, command substitution, redirects to files,
// sudo, xargs, environment assignments that could set LD_PRELOAD), is not
// read-only. A chain (&&, ;, |, ||, newline) is read-only only when every
// segment is, so `ps aux | grep node | head` qualifies and
// `df -h && systemctl restart nginx` does not. False negatives cost the
// admin one Approve click; that is the safe direction to err in.

export function classifyCommand(command: string): CommandClass {
  if (isDestructiveCommand(command)) return "destructive";
  return isReadOnlyCommand(command) ? "readonly" : "state-changing";
}

// Whether the approval mode lets this class run without a click.
// Destructive commands never run automatically, in any mode.
export function runsAutomatically(
  commandClass: CommandClass,
  mode: ApprovalMode,
): boolean {
  if (commandClass === "destructive") return false;
  if (mode === "auto-readonly") return commandClass === "readonly";
  if (mode === "auto-except-destructive") return true;
  return false;
}

export function isReadOnlyCommand(command: string): boolean {
  const segments = splitShellSegments(command);
  if (!segments || segments.length === 0) return false;
  return segments.every((segment) => {
    const tokens = tokenizeSegment(segment);
    return tokens !== null && tokens.length > 0 && isReadOnlySegment(tokens);
  });
}

// Splits on top-level &&, ||, ;, |, and newlines. Returns null when the
// command uses a construct that can hide or redirect work: background &,
// subshells, command/process substitution, brace groups, heredocs, or a
// redirect anywhere except the harmless /dev/null and fd-duplication
// forms diagnostics commonly use (2>/dev/null, 2>&1).
function splitShellSegments(command: string): string[] | null {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  const text = command.replace(/\r\n/g, "\n");
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === "'") {
      current += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      current += ch;
      if (ch === "\\" && i + 1 < text.length) {
        current += text[i + 1];
        i += 1;
      } else if (ch === '"') {
        quote = null;
      } else if (ch === "`" || (ch === "$" && text[i + 1] === "(")) {
        return null; // substitution still runs inside double quotes
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= text.length) return null;
      current += ch + text[i + 1];
      i += 1;
      continue;
    }
    if (ch === "#" && (current === "" || /\s$/.test(current))) {
      // Comment to end of line; the newline still separates segments.
      while (i < text.length && text[i] !== "\n") i += 1;
      i -= 1;
      continue;
    }
    if (ch === "`" || ch === "(" || ch === ")" || ch === "{" || ch === "}") {
      return null;
    }
    if (ch === "$" && (text[i + 1] === "(" || text[i + 1] === "{")) return null;
    if (ch === "<" || ch === ">") {
      const rest = text.slice(i);
      const harmless = rest.match(
        /^(?:>>?\s*\/dev\/null|>&\d|2>&1|1>&2)(?=$|[\s;|&])/,
      );
      // The fd digit before > was already copied; drop it for 2>/dev/null.
      const fdDigit = /(?:^|\s)[12]$/.test(current);
      if (!harmless && !(fdDigit && /^>>?\s*\/dev\/null(?=$|[\s;|&])/.test(rest))) {
        return null;
      }
      if (harmless) i += harmless[0].length - 1;
      else i += rest.match(/^>>?\s*\/dev\/null/)![0].length - 1;
      current += " ";
      continue;
    }
    if (ch === "&") {
      if (text[i + 1] === "&") {
        segments.push(current);
        current = "";
        i += 1;
        continue;
      }
      return null; // backgrounding, or >& redirect
    }
    if (ch === "|") {
      if (text[i + 1] === "&") return null;
      segments.push(current);
      current = "";
      if (text[i + 1] === "|") i += 1;
      continue;
    }
    if (ch === ";" || ch === "\n") {
      segments.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (quote !== null) return null;
  segments.push(current);
  const cleaned = segments.map((segment) => segment.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned : null;
}

// Whitespace tokenizing with quote removal. Null on anything the splitter
// should already have rejected, as a second line of defence.
function tokenizeSegment(segment: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let hasCurrent = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\" && i + 1 < segment.length && '"\\$`'.includes(segment[i + 1])) {
        current += segment[i + 1];
        i += 1;
      } else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasCurrent = true;
      continue;
    }
    if (ch === "\\" && i + 1 < segment.length) {
      current += segment[i + 1];
      hasCurrent = true;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasCurrent) tokens.push(current);
      current = "";
      hasCurrent = false;
      continue;
    }
    current += ch;
    hasCurrent = true;
  }
  if (quote !== null) return null;
  if (hasCurrent) tokens.push(current);
  return tokens;
}

function shortFlags(tokens: string[]): string {
  // Combined short-flag letters, e.g. ["-la", "-h"] -> "lah". Stops at
  // "--" and ignores long flags and negative numbers.
  let letters = "";
  for (const token of tokens) {
    if (token === "--") break;
    if (/^-[A-Za-z]+$/.test(token)) letters += token.slice(1);
  }
  return letters;
}

function hasLongFlag(tokens: string[], ...names: string[]): boolean {
  return tokens.some((token) =>
    names.some((name) => token === name || token.startsWith(`${name}=`)),
  );
}

function positionalArgs(tokens: string[]): string[] {
  const args: string[] = [];
  let afterDashDash = false;
  for (const token of tokens) {
    if (!afterDashDash && token === "--") {
      afterDashDash = true;
      continue;
    }
    if (!afterDashDash && token.startsWith("-") && token !== "-") continue;
    args.push(token);
  }
  return args;
}

// Commands that only print state, with any arguments. Anything with a
// writing flag or a mutating subcommand is validated separately below.
const READ_ONLY_SIMPLE = new Set([
  "ls", "dir", "vdir", "df", "free", "uptime", "whoami", "pwd", "echo",
  "printf", "true", "false", ":", "stat", "file", "wc", "du", "cat", "tac",
  "zcat", "gzcat", "bzcat", "xzcat", "nl", "rev", "fold", "expand",
  "unexpand", "column", "comm", "cmp", "diff", "md5sum", "sha1sum",
  "sha224sum", "sha256sum", "sha384sum", "sha512sum", "cksum", "strings",
  "hexdump", "od", "readlink", "realpath", "basename", "dirname", "lsblk",
  "lscpu", "lsusb", "lspci", "lsmod", "lsns", "lsipc", "ipcs", "findmnt",
  "iostat", "vmstat", "mpstat", "sar", "w", "who", "users", "groups", "id",
  "last", "lastb", "lastlog", "getent", "which", "whereis",
  "type", "lsof", "ss", "netstat", "ping", "traceroute", "tracepath", "dig",
  "nslookup", "host", "jq", "base64", "base32", "seq", "expr", "test", "[",
  "uname", "nproc", "arch", "getconf", "locale", "sensors", "ps", "pstree",
  "pgrep", "pidof", "jobs", "locate", "getfacl", "lsattr",
  "namei", "zipinfo", "cut", "tr", "paste", "join", "pr", "head", "egrep",
  "fgrep", "grep", "sleep",
]);

function isLocalUrl(token: string): boolean {
  const match = token.match(
    /^(?:https?:\/\/)?(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(?:[/?#].*)?$/i,
  );
  return match !== null;
}

// Reading is not harmless when the file is a secret: the output goes to the
// AI provider, and redaction is pattern-matching, not a guarantee. These
// reads wait for an Approve click like a state change does.
function readsSensitivePath(args: string[]): boolean {
  return args.some((arg) => {
    const value = arg.replace(/^--?[A-Za-z][A-Za-z-]*=/, "");
    const base = value.split("/").pop() ?? "";
    if (/^\.env(\..+)?$/i.test(base)) return true;
    if (
      /^(id_(rsa|ed25519|ecdsa|dsa)(\.pub)?|.*\.(pem|key|p12|pfx|keystore)|shadow|gshadow|\.netrc|\.pgpass|credentials|authorized_keys|environ)$/i.test(
        base,
      )
    ) {
      return true;
    }
    if (/(^|\/)\.(ssh|aws|gnupg)(\/|$)/.test(value)) return true;
    // A named secret file (bot_token.txt, app-secret.json). Bare words are
    // left alone so `grep password /var/log/app.log` still auto-runs.
    const looksLikeFile = value.includes("/") || /\.[A-Za-z0-9]+$/.test(base);
    return (
      looksLikeFile &&
      /(token|secret|password|passwd|credential|api[-_]?key)/i.test(base)
    );
  });
}

function isReadOnlySegment(tokens: string[]): boolean {
  let [command, ...args] = tokens;
  // Environment assignments can smuggle LD_PRELOAD and friends.
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(command)) return false;
  if (command.includes("/")) {
    // Only the standard binary directories; ./script and /root/tool are
    // unknown code, whatever they are named.
    const match = command.match(/^\/(?:usr\/)?s?bin\/([A-Za-z0-9._-]+)$/);
    if (!match) return false;
    command = match[1];
  }

  // timeout wraps one inner command; classify that instead.
  if (command === "timeout") {
    let rest = args;
    while (rest.length > 0 && rest[0].startsWith("-")) {
      if (["-k", "--kill-after", "-s", "--signal"].includes(rest[0])) rest = rest.slice(2);
      else if (/^--(?:kill-after|signal)=/.test(rest[0]) || rest[0] === "--foreground" || rest[0] === "--preserve-status") rest = rest.slice(1);
      else return false;
    }
    if (rest.length < 2 || !/^\d+(?:\.\d+)?[smhd]?$/.test(rest[0])) return false;
    return isReadOnlySegment(rest.slice(1));
  }
  if (readsSensitivePath(args)) return false;
  if (command === "command") {
    return args.length >= 2 && (args[0] === "-v" || args[0] === "-V");
  }
  // env/printenv/export -p dump every variable the shell holds, secrets
  // included, straight to the provider. They wait for a click.
  if (command === "env" || command === "printenv" || command === "export") {
    return false;
  }
  if (command === "umask") return args.length === 0;
  if (command === "ulimit") return args.every((arg) => /^-[a-zA-Z]+$/.test(arg));

  if (READ_ONLY_SIMPLE.has(command)) {
    if (command === "sleep") {
      return args.length === 1 && /^\d+(?:\.\d+)?[smhd]?$/.test(args[0]);
    }
    return true;
  }

  const flags = shortFlags(args);
  const positional = positionalArgs(args);

  switch (command) {
    case "tail":
      // -f follows forever; the 30s timeout would kill it, but it reads
      // as a hang, so it waits for a click like everything else.
      return !flags.includes("f") && !hasLongFlag(args, "--follow");
    case "rg":
      return !hasLongFlag(args, "--pre", "--pre-glob");
    case "sort":
      return !flags.includes("o") && !hasLongFlag(args, "--output");
    case "uniq":
      // uniq input output truncates the output file.
      return positional.length <= 1;
    case "tree":
      return !flags.includes("o");
    case "xxd":
      return positional.length <= 1;
    case "iconv":
      return !flags.includes("o") && !hasLongFlag(args, "--output");
    case "xmllint":
      return !hasLongFlag(args, "--output", "--shell", "--postvalid", "--xinclude");
    case "date":
      // Bare date prints; a bare argument or -s sets the clock.
      return (
        !flags.includes("s") &&
        !hasLongFlag(args, "--set") &&
        positional.every((arg) => arg.startsWith("+"))
      );
    case "hostname":
      return positional.length === 0;
    case "mount":
      return args.every((arg) => arg === "-l" || arg === "--show-labels");
    case "blkid":
      return !flags.includes("w") && !flags.includes("g");
    case "dmesg":
      return (
        !/[CcDE]/.test(flags) &&
        !hasLongFlag(args, "--clear", "--read-clear", "--console-off", "--console-on", "--console-level")
      );
    case "journalctl":
      return (
        !flags.includes("f") &&
        !args.some((arg) =>
          /^--(?:follow|vacuum|rotate|flush|sync|relinquish-var|setup-keys|update-catalog)/.test(arg),
        )
      );
    case "top":
      return flags.includes("b");
    case "fuser":
      return !flags.includes("k") && !flags.includes("K");
    case "arp":
      return args.every((arg) => ["-n", "-a", "-e", "-v"].includes(arg));
    case "kill":
      // -0 only checks existence; -l/-L list signal names.
      return args.length > 0 && args.every((arg) => ["-0", "-l", "-L"].includes(arg) || /^\d+$/.test(arg)) && args.some((arg) => arg.startsWith("-"));
    case "find":
      return !args.some((arg) =>
        ["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls"].includes(arg),
      );
    case "awk":
    case "gawk":
    case "mawk": {
      if (flags.includes("i") || flags.includes("f")) return false;
      const program = args.join(" ");
      return !/\bsystem\s*\(|\bgetline\b/.test(program) && !program.includes(">");
    }
    case "sed": {
      if (flags.includes("i") || hasLongFlag(args, "--in-place")) return false;
      const program = args.filter((arg) => !arg.startsWith("-")).join(" ");
      // The e and w commands execute and write; s///e and s///w too.
      if (/(^|[;{}])\s*[ew](\s|$)/.test(program)) return false;
      if (/s(.)(?:(?!\1).)*\1(?:(?!\1).)*\1[a-zA-Z]*[ew]/.test(program)) return false;
      return true;
    }
    case "systemctl": {
      if (hasLongFlag(args, "--host", "--machine", "--root") || flags.includes("H") || flags.includes("M")) return false;
      const verb = positional[0];
      if (!verb) return true; // bare systemctl lists units
      return [
        "status", "is-active", "is-enabled", "is-failed",
        "list-units", "list-unit-files", "list-timers", "list-sockets",
        "list-jobs", "help",
      ].includes(verb);
    }
    case "service":
      return (
        (positional.length === 2 && positional[1] === "status") ||
        args.includes("--status-all")
      );
    case "docker":
    case "podman": {
      if (hasLongFlag(args, "--host", "--context") || flags.includes("H")) return false;
      const verb = positional[0];
      if (!verb) return false;
      if (["ps", "images", "version", "info", "top", "port", "diff", "history"].includes(verb)) return true;
      if (verb === "logs") return !flags.includes("f") && !hasLongFlag(args, "--follow");
      if (verb === "stats") return hasLongFlag(args, "--no-stream");
      const sub = positional[1];
      if (verb === "container") return ["ls", "ps", "top", "port", "diff"].includes(sub) || (sub === "logs" && !flags.includes("f")) || (sub === "stats" && hasLongFlag(args, "--no-stream"));
      if (verb === "image") return ["ls", "history"].includes(sub);
      if (verb === "volume" || verb === "network") return ["ls", "inspect"].includes(sub);
      if (verb === "system") return ["info", "df"].includes(sub);
      if (verb === "compose") return ["ps", "images"].includes(sub) || (sub === "logs" && !flags.includes("f"));
      return false;
    }
    case "kubectl": {
      const verb = positional[0];
      if (!verb) return false;
      if (positional.some((arg) => /^secrets?(\/|$)/.test(arg))) return false;
      if (["get", "describe", "top", "explain", "api-resources", "version", "cluster-info"].includes(verb)) return true;
      if (verb === "logs") return !flags.includes("f") && !hasLongFlag(args, "--follow");
      return false;
    }
    case "screen":
      return args.length > 0 && args.every((arg) => arg === "-ls" || arg === "-list");
    case "tmux":
      return ["ls", "list-sessions", "list-panes", "list-windows"].includes(positional[0] ?? "");
    case "crontab": {
      let sawList = false;
      for (let i = 0; i < args.length; i += 1) {
        if (args[i] === "-l") sawList = true;
        else if (args[i] === "-u") i += 1;
        else return false;
      }
      return sawList;
    }
    case "nginx": {
      // Bare nginx starts the server; only test/version flags read.
      let sawReadFlag = false;
      for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (["-t", "-T", "-v", "-V", "-h"].includes(arg)) sawReadFlag = true;
        else if (arg === "-c") i += 1;
        else if (arg.startsWith("-c")) continue;
        else return false;
      }
      return sawReadFlag;
    }
    case "apachectl":
    case "apache2ctl":
      return args.length > 0 && args.every((arg) => ["-S", "-t", "-v", "-V", "configtest", "fullstatus"].includes(arg));
    case "caddy":
      return ["version", "validate", "adapt"].includes(positional[0] ?? "");
    case "supervisorctl":
      return positional[0] === "status";
    case "ip": {
      // -b is batch mode and -n a network namespace; -br (brief) is fine.
      if (args.includes("-n") || args.includes("-b") || hasLongFlag(args, "--netns", "--batch")) return false;
      const object = positional[0];
      if (!object) return false;
      if (!["addr", "address", "a", "route", "r", "link", "l", "neigh", "neighbour", "n", "rule", "maddr", "mroute"].includes(object)) return false;
      const action = positional[1];
      if (!action || ["show", "list", "get", "ls"].includes(action)) return true;
      // ip addr eth0 / ip route 10.0.0.0/8 name a target to show; the
      // mutating verbs are what must not slip through as a "target".
      return !["add", "del", "delete", "set", "change", "replace", "flush", "append", "prepend"].includes(action);
    }
    case "bridge": {
      const object = positional[0];
      if (!["link", "addr", "vlan", "fdb", "mdb"].includes(object ?? "")) return false;
      const action = positional[1];
      return !action || ["show", "list", "get"].includes(action);
    }
    case "ifconfig":
      return positional.length <= 1 && !positional.some((arg) => ["up", "down"].includes(arg));
    case "route":
      return positional.length === 0;
    case "iptables":
    case "ip6tables": {
      if (/[AIDRF XPN EZ]/.test(flags.replace(/\s/g, ""))) return false;
      return flags.includes("L") || flags.includes("S") || flags.includes("C") ||
        hasLongFlag(args, "--list", "--list-rules", "--check");
    }
    case "nft":
      return positional[0] === "list";
    case "ufw":
      return positional[0] === "status";
    case "fail2ban-client":
      return positional[0] === "status";
    case "ipset":
      return positional[0] === "list";
    case "conntrack":
      return flags.includes("L") && !/[DI F]/.test(flags);
    case "ethtool":
      return !/[sAKGLXCr]/.test(flags);
    case "smartctl":
      return (flags.includes("a") || flags.includes("i") || flags.includes("H") ||
        hasLongFlag(args, "--all", "--info", "--health")) &&
        !flags.includes("t") && !hasLongFlag(args, "--test");
    case "hdparm":
      return args.length > 0 && args.every((arg) => /^-[IigtT]+$/.test(arg) || arg.startsWith("/dev/"));
    case "nmcli": {
      const object = positional[0];
      if (!object) return true;
      if (!["general", "device", "connection", "radio", "networking"].includes(object)) return false;
      const action = positional[1];
      if (!action) return true;
      if (["status", "show"].includes(action)) return true;
      // nmcli radio wifi (no on/off) only prints the state.
      return object === "radio" && ["wifi", "wwan", "all"].includes(action) && positional.length === 2;
    }
    case "resolvectl":
      return !positional[0] || ["status", "statistics"].includes(positional[0]);
    case "timedatectl":
      return !positional[0] || ["status", "show", "show-timesync"].includes(positional[0]);
    case "hostnamectl":
      return !positional[0] || positional[0] === "status";
    case "loginctl":
      return ["list-sessions", "list-users", "list-seats", "show-session", "show-user", "show-seat", "session-status", "user-status"].includes(positional[0] ?? "");
    case "machinectl":
      return ["list", "status", "show"].includes(positional[0] ?? "");
    case "coredumpctl":
      return ["list", "info"].includes(positional[0] ?? "");
    case "systemd-analyze":
      return ["blame", "critical-chain", "plot", "dot"].includes(positional[0] ?? "");
    case "git": {
      let rest = args;
      // Global options before the verb: -C <dir> reads another repo, fine;
      // -c can set a pager or fsmonitor that executes, so it is not.
      while (rest.length > 0 && rest[0].startsWith("-")) {
        if (rest[0] === "-C" || rest[0] === "--git-dir" || rest[0] === "--work-tree") rest = rest.slice(2);
        else if (/^--(?:git-dir|work-tree)=/.test(rest[0]) || rest[0] === "--no-pager") rest = rest.slice(1);
        else return false;
      }
      const verb = rest[0];
      const verbArgs = rest.slice(1);
      const verbPositional = positionalArgs(verbArgs);
      if (!verb) return false;
      if (["status", "rev-parse", "describe", "ls-files", "blame", "shortlog", "grep", "reflog", "show-ref", "ls-remote"].includes(verb)) return true;
      if (["log", "diff", "show"].includes(verb)) {
        return !hasLongFlag(verbArgs, "--output", "--ext-diff", "--textconv");
      }
      if (verb === "branch") {
        if (shortFlags(verbArgs).match(/[dDmMcC]/) ||
          hasLongFlag(verbArgs, "--delete", "--move", "--copy", "--edit-description", "--set-upstream-to", "--unset-upstream")) return false;
        return verbPositional.length === 0 || verbArgs.includes("-l") || verbArgs.includes("--list");
      }
      if (verb === "tag") {
        if (shortFlags(verbArgs).match(/[dafsm]/) || hasLongFlag(verbArgs, "--delete", "--annotate", "--force", "--sign", "--message")) return false;
        return verbPositional.length === 0 || verbArgs.includes("-l") || verbArgs.includes("--list");
      }
      if (verb === "remote") {
        return verbPositional.length === 0 || ["show", "get-url"].includes(verbPositional[0]);
      }
      if (verb === "stash") return ["list", "show"].includes(verbPositional[0] ?? "");
      if (verb === "config") {
        return hasLongFlag(verbArgs, "--list", "--get", "--get-all", "--get-regexp", "--get-urlmatch") || verbArgs.includes("-l");
      }
      return false;
    }
    case "apt":
      return ["list", "show", "search"].includes(positional[0] ?? "");
    case "apt-cache":
      return positional[0] !== "gencaches";
    case "dpkg":
      return (flags.includes("l") || flags.includes("s") || flags.includes("L") || flags.includes("S") || flags.includes("p") ||
        hasLongFlag(args, "--list", "--status", "--listfiles", "--search", "--print-avail", "--get-selections")) &&
        !/[irP]/.test(flags) && !hasLongFlag(args, "--install", "--remove", "--purge", "--configure", "--set-selections");
    case "rpm":
      return flags.includes("q") || hasLongFlag(args, "--query");
    case "pacman":
      return flags.includes("Q") && !/[SRU]/.test(flags);
    case "snap":
      return ["list", "info", "version", "services"].includes(positional[0] ?? "");
    case "npm":
      return ["--version", "-v", "list", "ls", "outdated", "view", "info"].includes(args[0] ?? "");
    case "pip":
    case "pip3":
      return ["list", "show", "freeze", "--version", "-V"].includes(args[0] ?? "");
    case "node":
    case "python":
    case "python3":
    case "php":
    case "ruby":
    case "perl":
    case "java":
    case "go":
    case "rustc":
    case "cargo":
      return args.length === 1 && ["-v", "--version", "-version", "version"].includes(args[0]);
    case "tar": {
      // Listing only: -t without -x/-c.
      const cluster = args.find((arg) => /^-[A-Za-z]+$/.test(arg) || /^[A-Za-z]+$/.test(arg));
      const letters = cluster ? cluster.replace(/^-/, "") : flags;
      return letters.includes("t") && !letters.includes("x") && !letters.includes("c");
    }
    case "unzip":
      return /[lvt]/.test(flags);
    case "7z":
    case "7za":
    case "unrar":
      return ["l", "t"].includes(positional[0] ?? "");
    case "gzip":
    case "gunzip":
    case "bzip2":
    case "bunzip2":
    case "xz":
    case "unxz":
      // Without -c/-l/-t these rewrite the file in place.
      return /[clt]/.test(flags) || hasLongFlag(args, "--stdout", "--list", "--test");
    case "openssl": {
      if (positional[0] === "version") return true;
      if (positional[0] === "x509") {
        return hasLongFlag(args, "--noout") || args.includes("-noout");
      }
      return false;
    }
    case "ssh-keygen":
      return flags.includes("l");
    case "nc":
      return flags.includes("z") && !flags.includes("l");
    case "curl": {
      if (args.includes("--help") || args.includes("--version")) return true;
      // Writing, uploading, or posting is not a health check.
      if (/[oOTdFK]/.test(flags)) return false;
      if (args.some((arg) => /^--(?:output|upload-file|data|form|config|cert|key|unix-socket)/.test(arg))) return false;
      const methodIndex = args.findIndex((arg) => arg === "-X" || arg === "--request");
      if (methodIndex !== -1 && !["GET", "HEAD"].includes((args[methodIndex + 1] ?? "").toUpperCase())) return false;
      const urls = positional.filter((arg) => arg.includes("://") || isLocalUrl(arg));
      return urls.length > 0 && urls.every(isLocalUrl);
    }
    case "wget": {
      const toStdout =
        args.some(
          (arg) => arg === "-O-" || arg === "-qO-" || arg === "--output-document=-",
        ) || args.some((arg, index) => arg === "-O" && args[index + 1] === "-");
      if (!toStdout) return false;
      if (args.some((arg) => /^--(?:post-data|post-file|body-data|body-file)/.test(arg))) return false;
      const urls = positional.filter((arg) => arg.includes("://") || isLocalUrl(arg));
      return urls.length > 0 && urls.every(isLocalUrl);
    }
    default:
      return false;
  }
}

// --- Provider client ----------------------------------------------------------

export function scrubSecret(text: string, apiKey: string | null): string {
  if (!apiKey) return text;
  return text.split(apiKey).join("[redacted]");
}

async function readProviderErrorDetail(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof body.error === "string") return body.error;
    if (body.error?.message) return body.error.message;
    if (body.message) return body.message;
  } catch {
    // Non-JSON error body; the status line is all we have.
  }
  return "";
}

// Gateways wrap the upstream error as a JSON string inside error.message,
// e.g. `[429]: {"error":{"message":"Free usage limit reached..."}}`, so the
// detail reaching the UI is raw nested JSON. Unwrap embedded JSON layers
// down to the innermost human message, and drop URLs carrying a query
// string (tracking links); a plain URL without one stays.
function cleanProviderDetail(rawDetail: string, depth = 0): string {
  const detail = rawDetail.trim();
  if (depth < 3) {
    const start = detail.indexOf("{");
    const end = detail.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        const parsed = JSON.parse(detail.slice(start, end + 1)) as {
          error?: { message?: string } | string;
          message?: string;
        };
        const inner =
          typeof parsed.error === "string"
            ? parsed.error
            : parsed.error?.message ?? parsed.message;
        if (typeof inner === "string" && inner.trim()) {
          return cleanProviderDetail(inner, depth + 1);
        }
      } catch {
        // Not embedded JSON after all; keep the original text.
      }
    }
  }
  const withoutTrackingUrls = detail.replace(/https?:\/\/[^\s)]+\?[^\s)]*/g, "");
  if (withoutTrackingUrls === detail) return detail;
  return withoutTrackingUrls
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:)])/g, "$1")
    .replace(/[:;,\s]+$/, "")
    .trim();
}

// Reasoning models (GPT-5, o-series) reject max_tokens outright and demand
// max_completion_tokens instead. That error is safe to retry: nothing ran.
function rejectsMaxTokens(status: number, detail: string): boolean {
  return status === 400 && /max_tokens/.test(detail) && /max_completion_tokens|not supported|unsupported/i.test(detail);
}

export function providerErrorFrom(
  status: number,
  rawDetail: string,
  apiKey: string | null,
): CopilotHttpError {
  const detail = scrubSecret(cleanProviderDetail(rawDetail), apiKey).slice(0, 300);
  const suffix = detail ? `: ${detail}` : "";
  if (status === 401 || status === 403) {
    return new CopilotHttpError(
      502,
      `The AI provider rejected the API key (HTTP ${status})${suffix}. Check the key in Settings.`,
    );
  }
  if (status === 404) {
    return new CopilotHttpError(
      502,
      `The AI provider returned 404${suffix}. Check the base URL and model name in Settings.`,
    );
  }
  if (status === 429) {
    return new CopilotHttpError(
      502,
      `The AI provider rate-limited the request (HTTP 429)${suffix}. Wait a moment and try again.`,
    );
  }
  return new CopilotHttpError(
    502,
    `The AI provider request failed (HTTP ${status})${suffix}`,
  );
}

async function providerError(
  response: Response,
  apiKey: string | null,
): Promise<CopilotHttpError> {
  return providerErrorFrom(response.status, await readProviderErrorDetail(response), apiKey);
}

function providerHeaders(config: ProviderConfig): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
  };
}

// Model ids from GET /models, normalized the way providers expect them
// back (some list "models/<id>"). Null when the provider has no /models
// endpoint at all; other failures throw the usual provider error.
async function fetchModelIds(config: ProviderConfig): Promise<string[] | null> {
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/models`, {
      headers: providerHeaders(config),
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "network error";
    throw new CopilotHttpError(
      502,
      `Could not reach the AI provider at ${config.baseUrl}: ${scrubSecret(detail, config.apiKey)}`,
    );
  }
  if (response.status === 404 || response.status === 405) return null;
  if (!response.ok) throw await providerError(response, config.apiKey);
  const body = (await response.json().catch(() => null)) as {
    data?: Array<{ id?: string }>;
  } | null;
  return (body?.data ?? [])
    .map((entry) => entry.id)
    .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    .map((id) => id.trim().replace(/^models\//, ""));
}

const MAX_LISTED_MODELS = 500;

export function answerTooLong(): CopilotHttpError {
  return new CopilotHttpError(
    502,
    "The answer hit the length limit and was cut off. Retry to continue it.",
  );
}

// The provider's model list for the Settings picker, so the admin picks a
// name the provider actually serves instead of guessing one.
export async function listProviderModels(config: ProviderConfig): Promise<string[]> {
  const ids =
    config.provider === "anthropic" ? await listClaudeModels(config) : await fetchModelIds(config);
  if (ids === null) {
    throw new CopilotHttpError(
      502,
      "The provider does not list its models, so type the model name manually.",
    );
  }
  const models = [...new Set(ids)].sort().slice(0, MAX_LISTED_MODELS);
  if (models.length === 0) {
    throw new CopilotHttpError(
      502,
      "The provider returned an empty model list, so type the model name manually.",
    );
  }
  return models;
}

// Lightweight reachability + auth check. Most OpenAI-compatible endpoints
// list models; a few gateways do not, so fall back to a one-token chat.
export async function testProvider(config: ProviderConfig): Promise<void> {
  if (config.provider === "anthropic") return testClaude(config);
  const ids = await fetchModelIds(config);
  if (ids !== null) {
    if (
      config.model &&
      ids.length > 0 &&
      !ids.includes(config.model.replace(/^models\//, ""))
    ) {
      throw new CopilotHttpError(
        502,
        `Connected, but the provider does not list a model named "${config.model}". Check the model name in Settings.`,
      );
    }
    return;
  }
  // No /models endpoint: prove auth and model with a minimal completion.
  const ping = (tokenField: Record<string, number>) =>
    fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: providerHeaders(config),
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: "user", content: "ping" }],
        ...tokenField,
      }),
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    });
  let chatResponse: Response;
  try {
    chatResponse = await ping({ max_tokens: 1 });
    if (!chatResponse.ok) {
      const detail = await readProviderErrorDetail(chatResponse);
      if (!rejectsMaxTokens(chatResponse.status, detail)) {
        throw providerErrorFrom(chatResponse.status, detail, config.apiKey);
      }
      chatResponse = await ping({ max_completion_tokens: 64 });
    }
  } catch (err) {
    if (err instanceof CopilotHttpError) throw err;
    const detail = err instanceof Error ? err.message : "network error";
    throw new CopilotHttpError(
      502,
      `Could not reach the AI provider at ${config.baseUrl}: ${scrubSecret(detail, config.apiKey)}`,
    );
  }
  if (!chatResponse.ok) throw await providerError(chatResponse, config.apiKey);
}

// Streams one chat completion, calling onDelta with each text fragment.
// Resolves with the full text. Aborting `signal` (user pressed Stop, or the
// browser went away) rejects with an AbortError; the caller decides what to
// keep of the partial answer.
export async function streamChatCompletion(
  config: ProviderConfig,
  turns: ChatTurn[],
  signal: AbortSignal,
  onDelta: (text: string) => void,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  const forwardAbort = () => controller.abort();
  if (signal.aborted) controller.abort();
  else signal.addEventListener("abort", forwardAbort, { once: true });

  try {
    if (config.provider === "anthropic") {
      try {
        return await streamClaude(config, turns, controller.signal, onDelta);
      } catch (err) {
        if (controller.signal.aborted && !signal.aborted) {
          throw new CopilotHttpError(
            502,
            `The AI provider did not finish within ${PROVIDER_TIMEOUT_MS / 1000} seconds.`,
          );
        }
        throw err;
      }
    }
    let response: Response;
    // Reasoning models spend part of the budget thinking before any visible
    // text, so the retry gets a larger cap than a plain answer needs.
    const attempt = (tokenField: Record<string, number>) =>
      fetch(`${config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: providerHeaders(config),
        body: JSON.stringify({
          model: config.model,
          messages: turns,
          stream: true,
          ...tokenField,
        }),
        signal: controller.signal,
      });
    try {
      response = await attempt({
        max_tokens: config.provider === "gemini" ? MAX_GEMINI_TOKENS : MAX_ANSWER_TOKENS,
      });
      if (!response.ok) {
        const detail = await readProviderErrorDetail(response);
        if (!rejectsMaxTokens(response.status, detail)) {
          throw providerErrorFrom(response.status, detail, config.apiKey);
        }
        response = await attempt({ max_completion_tokens: MAX_ANSWER_TOKENS * 3 });
        if (!response.ok) throw await providerError(response, config.apiKey);
      }
    } catch (err) {
      if (err instanceof CopilotHttpError) throw err;
      if (signal.aborted) throw err;
      if (controller.signal.aborted) {
        throw new CopilotHttpError(
          502,
          `The AI provider did not answer within ${PROVIDER_TIMEOUT_MS / 1000} seconds.`,
        );
      }
      const detail = err instanceof Error ? err.message : "network error";
      throw new CopilotHttpError(
        502,
        `Could not reach the AI provider at ${config.baseUrl}: ${scrubSecret(detail, config.apiKey)}`,
      );
    }
    if (!response.body) {
      throw new CopilotHttpError(502, "The AI provider returned an empty response.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let full = "";
    let finishReason: string | null = null;
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (signal.aborted) throw err;
        if (controller.signal.aborted) {
          throw new CopilotHttpError(
            502,
            `The AI provider stopped answering within ${PROVIDER_TIMEOUT_MS / 1000} seconds.`,
          );
        }
        throw new CopilotHttpError(502, "The connection to the AI provider dropped mid-answer.");
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        let parsed: {
          choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
          error?: { message?: string } | string;
        };
        try {
          parsed = JSON.parse(data);
        } catch {
          continue;
        }
        if (parsed.error) {
          const detail =
            typeof parsed.error === "string" ? parsed.error : parsed.error.message ?? "";
          throw new CopilotHttpError(
            502,
            `The AI provider reported an error: ${scrubSecret(cleanProviderDetail(detail), config.apiKey).slice(0, 300)}`,
          );
        }
        finishReason = parsed.choices?.[0]?.finish_reason ?? finishReason;
        const delta = parsed.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta) {
          full += delta;
          onDelta(delta);
        }
      }
    }
    if (finishReason === "length") throw answerTooLong();
    return full;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", forwardAbort);
  }
}

export function truncateCommandOutput(output: string): string {
  return output.length > MAX_COMMAND_OUTPUT_CHARS
    ? `${output.slice(0, MAX_COMMAND_OUTPUT_CHARS)}\n[output truncated]`
    : output;
}
