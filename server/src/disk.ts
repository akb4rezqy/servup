import type { SshPool } from "./ssh";
import type { ServerRecord } from "./store";

// Disk cleanup. The panel offers a fixed list of things that can be deleted
// without losing data; the client picks an item by id and never sends a path
// or a command.

const MEASURE_TIMEOUT_MS = 60 * 1000;
const SCAN_TIMEOUT_MS = 80 * 1000;
const CLEAN_TIMEOUT_MS = 15 * 60 * 1000;
const JOURNAL_KEEP_BYTES = 100 * 1024 * 1024;

interface CleanupItem {
  id: string;
  label: string;
  description: string;
  // Shown to the admin and run as is, after PREAMBLE.
  command: string;
}

const OLD_LOGS =
  "find /var/log -xdev -type f \\( -name '*.gz' -o -name '*.[0-9]' \\) -not -path '/var/log/journal/*'";

const ITEMS: CleanupItem[] = [
  {
    id: "docker-build",
    label: "Docker build cache",
    description: "Layers kept to speed up builds. The next build of each image is slower.",
    command: "docker builder prune --all --force",
  },
  {
    id: "docker-images",
    label: "Untagged Docker images",
    description: "Left behind by rebuilds. Images with a name or in use by a container stay.",
    command: "docker image prune --force",
  },
  {
    id: "journal",
    label: "System journal",
    description: "Old journalctl entries. The newest 100 MB stay.",
    command: "journalctl --rotate --vacuum-size=100M",
  },
  {
    id: "logs",
    label: "Rotated log files",
    description: "Older copies in /var/log, such as syslog.1 and *.gz. Current logs stay.",
    command: `${OLD_LOGS} -delete`,
  },
  {
    id: "apt-cache",
    label: "Downloaded packages",
    description: "Installers apt keeps after installing. Installed software is not touched.",
    command: "apt-get clean",
  },
  {
    id: "apt-autoremove",
    label: "Unused packages",
    description: "Packages, including old kernels, that apt says nothing needs any more.",
    command: "apt-get -y autoremove",
  },
  {
    id: "npm-cache",
    label: "npm cache",
    description: "Downloaded packages of the SSH user. npm fetches them again when needed.",
    command: 'rm -rf -- "${HOME:?}/.npm/_cacache"',
  },
  {
    id: "pip-cache",
    label: "pip cache",
    description: "Downloaded packages of the SSH user. pip fetches them again when needed.",
    command: 'rm -rf -- "${HOME:?}/.cache/pip"',
  },
];

// Functions stand in for the commands that need root, so the text shown in
// the panel is the text that runs. `command` keeps them from calling
// themselves.
const PREAMBLE = `
export LC_ALL=C
as_root() { if [ "$(id -u)" = 0 ]; then command "$@"; else sudo -n "$@"; fi; }
journalctl() { as_root journalctl "$@"; }
find() { as_root find "$@"; }
docker() { if [ -n "$DOCKER_ROOT" ]; then as_root docker "$@"; else command docker "$@"; fi; }
DOCKER_ROOT=
if command -v docker >/dev/null 2>&1; then
  timeout 10 docker version >/dev/null 2>&1 || DOCKER_ROOT=1
fi
`;

export interface DiskItem {
  id: string;
  label: string;
  description: string;
  command: string;
  bytes: number;
  // Only for packages: exactly what would be removed.
  packages?: string[];
}

export interface DiskReport {
  filesystems: { mount: string; totalBytes: number; usedBytes: number; freeBytes: number }[];
  items: DiskItem[];
}

export interface DiskJob {
  itemId: string;
  label: string;
  state: "running" | "done" | "failed";
  startedAt: string;
  freedBytes: number | null;
  error: string | null;
}

export class DiskHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function quote(script: string): string {
  return `sh -c '${script.replace(/'/g, "'\\''")}'`;
}

// "8.476GB (100%)" from docker, "9127 kB" from apt, "526.5M" from journalctl.
export function parseSize(text: string, base: 1000 | 1024): number {
  const match = text.replace(/,/g, "").match(/([\d.]+)\s*([KMGT]?)i?B?/i);
  if (!match) return 0;
  const power = ["", "K", "M", "G", "T"].indexOf(match[2].toUpperCase());
  const value = Number(match[1]) * base ** power;
  return Number.isFinite(value) ? Math.round(value) : 0;
}

const MEASURE = `
df -Pk -x tmpfs -x devtmpfs -x overlay -x squashfs -x efivarfs 2>/dev/null | sed '1d;s/^/df /'
if command -v docker >/dev/null 2>&1 && docker version >/dev/null 2>&1; then
  echo "docker-build $(docker system df --format '{{.Type}}|{{.Reclaimable}}' 2>/dev/null | sed -n 's/^Build Cache|//p')"
  ids=$(docker images -f dangling=true -q 2>/dev/null | sort -u)
  echo "docker-images $([ -z "$ids" ] || docker image inspect -f '{{.Size}}' $ids 2>/dev/null | awk '{s+=$1}END{printf "%d",s}')"
fi
if command -v journalctl >/dev/null 2>&1; then
  echo "journal $(journalctl --disk-usage 2>/dev/null | sed -n 's/.*take up \\([^ ]*\\) .*/\\1/p')"
fi
echo "logs $(${OLD_LOGS} -printf '%s\\n' 2>/dev/null | awk '{s+=$1}END{printf "%d",s}')"
if command -v apt-get >/dev/null 2>&1; then
  echo "apt-cache $(find /var/cache/apt/archives -name '*.deb' -printf '%s\\n' 2>/dev/null | awk '{s+=$1}END{printf "%d",s}')"
  as_root apt-get --assume-no autoremove 2>/dev/null </dev/null | sed -n 's/^After this operation, \\(.*\\) disk space will be freed.*/apt-autoremove \\1/p'
  as_root apt-get -s autoremove 2>/dev/null | sed -n 's/^Remv \\([^ ]*\\).*/package \\1/p'
fi
for dir in npm-cache:.npm/_cacache pip-cache:.cache/pip; do
  [ -d "$HOME/\${dir#*:}" ] && echo "\${dir%%:*} $(du -sk "$HOME/\${dir#*:}" 2>/dev/null | cut -f1)K"
done
exit 0
`;

export function parseMeasurement(stdout: string): DiskReport {
  const filesystems: DiskReport["filesystems"] = [];
  const found = new Map<string, string>();
  const packages: string[] = [];
  for (const line of stdout.split("\n")) {
    const split = line.indexOf(" ");
    const key = split < 0 ? line : line.slice(0, split);
    const value = split < 0 ? "" : line.slice(split + 1).trim();
    if (key === "df") {
      const match = value.match(/\s(\d+)\s+(\d+)\s+(\d+)\s+\S+\s+(\/.*)$/);
      if (match) {
        filesystems.push({
          mount: match[4],
          totalBytes: Number(match[1]) * 1024,
          usedBytes: Number(match[2]) * 1024,
          freeBytes: Number(match[3]) * 1024,
        });
      }
    } else if (key === "package") {
      packages.push(value);
    } else if (key) {
      found.set(key, value);
    }
  }
  const items: DiskItem[] = [];
  for (const item of ITEMS) {
    if (item.id === "apt-autoremove") {
      if (packages.length === 0) continue;
      items.push({ ...item, bytes: parseSize(found.get(item.id) ?? "", 1000), packages });
      continue;
    }
    const value = found.get(item.id);
    if (value === undefined) continue;
    let bytes = parseSize(value, item.id === "docker-build" ? 1000 : 1024);
    if (item.id === "journal") bytes = Math.max(0, bytes - JOURNAL_KEEP_BYTES);
    items.push({ ...item, bytes });
  }
  items.sort((a, b) => b.bytes - a.bytes);
  return { filesystems, items };
}

// du lists every level, so a parent repeats its children. A folder that is
// mostly one subfolder says nothing the subfolder does not.
export function largestFolders(stdout: string, limit = 15): { path: string; bytes: number }[] {
  const folders = new Map<string, number>();
  for (const line of stdout.split("\n")) {
    const match = line.match(/^(\d+)\t(\/.+)$/);
    if (match) folders.set(match[2], Number(match[1]) * 1024);
  }
  const redundant = new Set<string>();
  for (const [folder, bytes] of folders) {
    const parent = folder.slice(0, folder.lastIndexOf("/"));
    const parentBytes = folders.get(parent);
    if (parentBytes !== undefined && bytes >= parentBytes * 0.8) redundant.add(parent);
  }
  return [...folders]
    .filter(([folder]) => !redundant.has(folder))
    .map(([path, bytes]) => ({ path, bytes }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, limit);
}

export class DiskCleaner {
  // Last job per server. In memory: after a restart the sizes tell the story.
  private readonly jobs = new Map<string, DiskJob>();

  constructor(
    private readonly pool: SshPool,
    private readonly audit: (action: string, detail: string) => void,
  ) {}

  job(serverId: string): DiskJob | null {
    return this.jobs.get(serverId) ?? null;
  }

  async measure(server: ServerRecord): Promise<DiskReport> {
    const result = await this.pool.exec(server, quote(PREAMBLE + MEASURE), {
      timeoutMs: MEASURE_TIMEOUT_MS,
      maxStdoutBytes: 1024 * 1024,
    });
    return parseMeasurement(result.stdout);
  }

  async largest(server: ServerRecord): Promise<{ path: string; bytes: number }[]> {
    const script = `${PREAMBLE}
command -v ionice >/dev/null 2>&1 && ionice -c3 -p $$ >/dev/null 2>&1
as_root timeout ${SCAN_TIMEOUT_MS / 1000 - 10} nice -n 19 du -xk --max-depth=4 / 2>/dev/null
[ $? -ne 124 ]`;
    const result = await this.pool.exec(server, quote(script), {
      timeoutMs: SCAN_TIMEOUT_MS,
      maxStdoutBytes: 32 * 1024 * 1024,
    });
    if (result.exitCode !== 0) {
      throw new DiskHttpError(504, "The disk is too large to scan within the time limit.");
    }
    return largestFolders(result.stdout);
  }

  // Returns once the job is accepted. Pruning gigabytes can outlast any
  // proxy's request limit, so the client polls job() for the outcome.
  async start(server: ServerRecord, itemId: string, confirmed: unknown): Promise<DiskJob> {
    const item = ITEMS.find((entry) => entry.id === itemId);
    if (!item) throw new DiskHttpError(404, "Unknown cleanup item");
    const current = this.jobs.get(server.id);
    if (current?.state === "running") {
      throw new DiskHttpError(409, `${current.label} is still being cleaned on this server`);
    }
    const job: DiskJob = {
      itemId,
      label: item.label,
      state: "running",
      startedAt: new Date().toISOString(),
      freedBytes: null,
      error: null,
    };
    this.jobs.set(server.id, job);
    if (item.id === "apt-autoremove") {
      // The list may have changed since the admin read it.
      try {
        const now = (await this.measure(server)).items.find((entry) => entry.id === itemId);
        const shown = Array.isArray(confirmed) ? confirmed : [];
        if ((now?.packages ?? []).join(" ") !== shown.join(" ")) {
          throw new DiskHttpError(409, "The package list has changed. Check it again first.");
        }
      } catch (err) {
        if (current) this.jobs.set(server.id, current);
        else this.jobs.delete(server.id);
        throw err;
      }
    }
    void this.run(server, item, job);
    return job;
  }

  private async run(server: ServerRecord, item: CleanupItem, job: DiskJob): Promise<void> {
    // needrestart must not restart services as a side effect of a cleanup.
    // Output goes to a file, so a dropped SSH connection cannot kill apt
    // half way with a broken pipe.
    const command = item.command.replace(
      /^apt-get /,
      "as_root env DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 apt-get -o DPkg::Lock::Timeout=60 ",
    );
    const script = `${PREAMBLE}
free() { df -Pk / | awk 'NR==2{print $4}'; }
trap '' HUP
out=$(mktemp) || exit 1
before=$(free)
{ ${command}
} >"$out" 2>&1 </dev/null
code=$?
echo "freed $(( $(free) - before ))"
tail -c 1000 "$out"
rm -f -- "$out"
exit $code`;
    try {
      const result = await this.pool.exec(server, quote(script), {
        timeoutMs: CLEAN_TIMEOUT_MS,
        maxStdoutBytes: 1024 * 1024,
      });
      const match = result.stdout.match(/^freed (-?\d+)\n?/);
      job.freedBytes = match ? Math.max(0, Number(match[1]) * 1024) : null;
      if (result.exitCode !== 0) {
        const detail = result.stdout.replace(/^freed .*\n?/, "").trim() || result.stderr.trim();
        throw new Error(detail.slice(-500) || `exit code ${result.exitCode}`);
      }
      job.state = "done";
      this.audit(
        "disk.clean",
        `${item.label} cleaned on ${server.name}, ${Math.round((job.freedBytes ?? 0) / 1e6)} MB freed`,
      );
    } catch (err) {
      job.error = err instanceof Error ? err.message : "Cleanup failed";
      job.state = "failed";
      this.audit("disk.clean_failed", `${item.label} cleanup failed on ${server.name}`);
    }
  }
}
