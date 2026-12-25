import crypto from "node:crypto";

export interface Metrics {
  hostname: string;
  os: string;
  kernel: string;
  uptimeSeconds: number;
  load: [number, number, number];
  cpuCount: number;
  cpuPercent: number;
  memoryTotalBytes: number;
  memoryUsedBytes: number;
  diskTotalBytes: number;
  diskUsedBytes: number;
  // Counters of the interface holding the default route; null when the
  // target has no default route or /proc/net/dev is unreadable.
  networkInterface: string | null;
  networkRxBytes: number | null;
  networkTxBytes: number | null;
}

export interface SystemdUnit {
  unit: string;
  load: string;
  active: string;
  sub: string;
  description: string;
}

export interface ScreenSession {
  pid: number;
  name: string;
  session: string;
  state: string;
}

export interface ProcessInfo {
  pid: number;
  user: string;
  cpuPercent: number;
  memoryPercent: number;
  command: string;
}

export interface PortInfo {
  protocol: string;
  state: string;
  address: string;
  port: number;
  process: string | null;
}

function numberOr(value: string | undefined, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function numberOrNull(value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseMetrics(text: string): Metrics {
  const values = new Map<string, string>();
  for (const line of text.split("\n")) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    values.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  return {
    hostname: values.get("hostname") || "unknown",
    os: values.get("os") || "unknown",
    kernel: values.get("kernel") || "unknown",
    uptimeSeconds: Math.round(numberOr(values.get("uptimeSeconds"))),
    load: [
      numberOr(values.get("load1")),
      numberOr(values.get("load5")),
      numberOr(values.get("load15")),
    ],
    cpuCount: Math.round(numberOr(values.get("cpuCount"))),
    cpuPercent: numberOr(values.get("cpuPercent")),
    memoryTotalBytes: Math.round(numberOr(values.get("memoryTotalBytes"))),
    memoryUsedBytes: Math.round(numberOr(values.get("memoryUsedBytes"))),
    diskTotalBytes: Math.round(numberOr(values.get("diskTotalBytes"))),
    diskUsedBytes: Math.round(numberOr(values.get("diskUsedBytes"))),
    networkInterface: values.get("networkInterface") || null,
    networkRxBytes: numberOrNull(values.get("networkRxBytes")),
    networkTxBytes: numberOrNull(values.get("networkTxBytes")),
  };
}

export function parseSystemdUnits(text: string): SystemdUnit[] {
  const units: SystemdUnit[] = [];
  for (const rawLine of text.split("\n")) {
    // Failed units are prefixed with a bullet marker by systemctl.
    const line = rawLine.replace(/^\s*●\s*/, "").trim();
    if (!line) continue;
    const match = line.match(/^(\S+\.service)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+(.*))?$/);
    if (!match) continue;
    units.push({
      unit: match[1],
      load: match[2],
      active: match[3],
      sub: match[4],
      description: (match[5] ?? "").trim(),
    });
  }
  return units;
}

export function parseScreenSessions(text: string): ScreenSession[] {
  const sessions: ScreenSession[] = [];
  for (const line of text.split("\n")) {
    const match = line.match(
      /^\s*(\d+)\.(\S+)\s+\([^)]*\)\s+\((Attached|Detached)\)/i,
    );
    if (!match) continue;
    const pid = Number(match[1]);
    const name = match[2];
    sessions.push({
      pid,
      name,
      session: `${pid}.${name}`,
      state: match[3],
    });
  }
  return sessions;
}

export function parseProcesses(text: string): ProcessInfo[] {
  const processes: ProcessInfo[] = [];
  for (const line of text.split("\n")) {
    const match = line
      .trim()
      .match(/^(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(.+)$/);
    if (!match) continue;
    processes.push({
      pid: Number(match[1]),
      user: match[2],
      cpuPercent: numberOr(match[3]),
      memoryPercent: numberOr(match[4]),
      command: match[5].trim(),
    });
    if (processes.length >= 50) break;
  }
  return processes;
}

export function parsePorts(text: string): PortInfo[] {
  const ports: PortInfo[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("Netid")) continue;
    const fields = line.split(/\s+/);
    if (fields.length < 5) continue;
    const [protocol, state, , , local] = fields;
    const lastColon = local.lastIndexOf(":");
    if (lastColon === -1) continue;
    const address = local.slice(0, lastColon);
    const port = Number(local.slice(lastColon + 1));
    if (!Number.isInteger(port)) continue;
    // ss only shows the owning process with enough privilege; it is often absent.
    const processMatch = line.match(/users:\(\("([^"]+)"/);
    ports.push({
      protocol,
      state,
      address,
      port,
      process: processMatch ? processMatch[1] : null,
    });
  }
  return ports;
}

export interface DockerContainer {
  id: string;
  name: string;
  image: string;
  status: string;
  state: string;
  runningFor: string;
  ports: string;
}

export interface DockerImage {
  id: string;
  repository: string;
  tag: string;
  size: string;
  createdSince: string;
}

function parseJsonLines(text: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        rows.push(parsed as Record<string, unknown>);
      }
    } catch {
      // A warning line from the Docker CLI should not hide every container.
    }
  }
  return rows;
}

function stringField(row: Record<string, unknown>, field: string): string {
  const value = row[field];
  return typeof value === "string" ? value : "";
}

export function parseDockerContainers(text: string): DockerContainer[] {
  return parseJsonLines(text)
    .map((row) => ({
      id: stringField(row, "ID"),
      name: stringField(row, "Names").replace(/^\//, ""),
      image: stringField(row, "Image"),
      status: stringField(row, "Status"),
      state: stringField(row, "State"),
      runningFor: stringField(row, "RunningFor"),
      ports: stringField(row, "Ports"),
    }))
    .filter((container) => container.id || container.name);
}

export function parseDockerImages(text: string): DockerImage[] {
  return parseJsonLines(text)
    .map((row) => ({
      id: stringField(row, "ID"),
      repository: stringField(row, "Repository"),
      tag: stringField(row, "Tag"),
      size: stringField(row, "Size"),
      createdSince: stringField(row, "CreatedSince"),
    }))
    .filter((image) => image.id || image.repository);
}

export interface CronEntry {
  id: string;
  schedule: string;
  command: string;
  user: string | null;
  source: string;
  editable: boolean;
  lineIndex: number;
  raw: string;
}

const CRON_ALIASES = new Set([
  "@reboot",
  "@yearly",
  "@annually",
  "@monthly",
  "@weekly",
  "@daily",
  "@midnight",
  "@hourly",
]);

const CRON_FIELD_RANGES: Array<[number, number, Record<string, number>?]> = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12, {
    JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
    JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
  }],
  [0, 7, { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 }],
];

function cronAtomValue(
  atom: string,
  range: [number, number, Record<string, number>?],
): number | null {
  const named = range[2]?.[atom.toUpperCase()];
  if (named !== undefined) return named;
  if (!/^\d+$/.test(atom)) return null;
  const value = Number(atom);
  return value >= range[0] && value <= range[1] ? value : null;
}

function isValidCronField(
  field: string,
  range: [number, number, Record<string, number>?],
): boolean {
  if (!field || field.length > 64) return false;
  return field.split(",").every((part) => {
    if (!part) return false;
    const [base, step, ...extra] = part.split("/");
    if (extra.length > 0) return false;
    if (step !== undefined && (!/^\d+$/.test(step) || Number(step) < 1)) return false;
    if (base === "*") return true;
    const bounds = base.split("-");
    if (bounds.length === 1) return cronAtomValue(bounds[0], range) !== null;
    if (bounds.length !== 2) return false;
    const start = cronAtomValue(bounds[0], range);
    const end = cronAtomValue(bounds[1], range);
    return start !== null && end !== null && start <= end;
  });
}

export function isValidCronSchedule(schedule: string): boolean {
  const trimmed = schedule.trim();
  if (CRON_ALIASES.has(trimmed.toLowerCase())) return true;
  const fields = trimmed.split(/\s+/);
  return (
    fields.length === 5 &&
    fields.every((field, index) => isValidCronField(field, CRON_FIELD_RANGES[index]))
  );
}

interface ParsedCronLine {
  schedule: string;
  user: string | null;
  command: string;
}

function parseCronLine(raw: string, system: boolean): ParsedCronLine | null {
  const line = raw.trim();
  if (!line || line.startsWith("#")) return null;
  // Environment assignments are configuration, not scheduled jobs. They stay
  // untouched in the file when the user crontab is rewritten.
  if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line)) return null;

  const alias = line.match(/^(@[A-Za-z]+)\s+(.+)$/);
  if (alias && CRON_ALIASES.has(alias[1].toLowerCase())) {
    const rest = alias[2].trim();
    if (!system) return { schedule: alias[1].toLowerCase(), user: null, command: rest };
    const systemMatch = rest.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s+(.+)$/);
    return systemMatch
      ? { schedule: alias[1].toLowerCase(), user: systemMatch[1], command: systemMatch[2].trim() }
      : null;
  }

  const fields = line.split(/\s+/);
  const needed = system ? 7 : 6;
  if (fields.length < needed) return null;
  const scheduleFields = fields.slice(0, 5);
  if (!isValidCronSchedule(scheduleFields.join(" "))) return null;
  if (system) {
    const user = fields[5];
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(user)) return null;
    return {
      schedule: scheduleFields.join(" "),
      user,
      command: fields.slice(6).join(" "),
    };
  }
  return {
    schedule: scheduleFields.join(" "),
    user: null,
    command: fields.slice(5).join(" "),
  };
}

export function parseCronEntries(
  text: string,
  source: string,
  options: { system: boolean; editable: boolean; idPrefix: string },
): CronEntry[] {
  const entries: CronEntry[] = [];
  const lines = text.split("\n");
  lines.forEach((raw, lineIndex) => {
    const parsed = parseCronLine(raw, options.system);
    if (!parsed || !parsed.command) return;
    entries.push({
      // The index plus a hash lets deletion verify it is removing the exact
      // physical line the user saw, even when two jobs have identical text.
      id: `${options.idPrefix}:${lineIndex}:${crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16)}`,
      schedule: parsed.schedule,
      command: parsed.command,
      user: parsed.user,
      source,
      editable: options.editable,
      lineIndex,
      raw,
    });
  });
  return entries;
}

export interface NginxSite {
  id: string;
  name: string;
  path: string;
  serverNames: string[];
  listen: string[];
  root: string | null;
  error: string | null;
}

function stripNginxComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if ((char === '"' || char === "'") && line[i - 1] !== "\\") {
      quote = quote === char ? null : quote ?? char;
    } else if (char === "#" && !quote) {
      return line.slice(0, i);
    }
  }
  return line;
}

export function parseNginxSite(path: string, text: string): NginxSite {
  const serverNames: string[] = [];
  const listen: string[] = [];
  let root: string | null = null;
  const uncommented = text.split("\n").map(stripNginxComment).join("\n");

  for (const match of uncommented.matchAll(/\bserver_name\s+([^;]+);/g)) {
    for (const name of match[1].trim().split(/\s+/)) {
      if (name && !serverNames.includes(name)) serverNames.push(name);
    }
  }
  for (const match of uncommented.matchAll(/\blisten\s+([^;]+);/g)) {
    const value = match[1].trim().replace(/\s+/g, " ");
    if (value && !listen.includes(value)) listen.push(value);
  }
  const rootMatch = uncommented.match(/\broot\s+([^;]+);/);
  if (rootMatch) root = rootMatch[1].trim().replace(/^["']|["']$/g, "");

  const name = path.split("/").filter(Boolean).pop() ?? path;
  return {
    id: path,
    name,
    path,
    serverNames,
    listen,
    root,
    error: null,
  };
}
