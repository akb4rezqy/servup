import type { Duplex } from "node:stream";
import { Client, type ClientChannel, type SFTPWrapper } from "ssh2";
import { hostKeyFingerprint } from "./security";
import type { AuthType, ServerRecord, Store } from "./store";

export interface SshTarget {
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  credential: string;
  // When set, the presented host key must match exactly (TOFU pinning).
  expectedFingerprint: string | null;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface ExecOptions {
  timeoutMs?: number;
  // Hard cap on captured stdout; the channel is killed past it so a runaway
  // command cannot balloon backend memory. Used by the SQLite CLI path,
  // whose whole result set arrives as one JSON document.
  maxStdoutBytes?: number;
}

const CONNECT_TIMEOUT_MS = 10000;
const EXEC_TIMEOUT_MS = 15000;

interface PoolEntry {
  client: Client | null;
  connecting: Promise<Client> | null;
}

export class FingerprintMismatchError extends Error {
  constructor(host: string, expected: string, presented: string) {
    super(
      `Host key fingerprint changed for ${host}: expected ${expected} but the server presented ${presented}. ` +
        "Connection refused. If the server was legitimately rebuilt, remove and re-add it to accept the new key.",
    );
    this.name = "FingerprintMismatchError";
  }
}

// One raw connection attempt. Resolves with the connected client and the
// fingerprint the server presented, whether or not it was pinned beforehand.
export function connectOnce(
  target: SshTarget,
): Promise<{ client: Client; fingerprint: string }> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let presentedFingerprint = "";
    let mismatch: FingerprintMismatchError | null = null;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      client.end();
      reject(mismatch ?? err);
    };

    client.on("ready", () => {
      if (settled) return;
      settled = true;
      resolve({ client, fingerprint: presentedFingerprint });
    });
    client.on("error", (err) => {
      fail(new Error(`SSH connection to ${target.host}:${target.port} failed: ${err.message}`));
    });

    client.connect({
      host: target.host,
      port: target.port,
      username: target.username,
      readyTimeout: CONNECT_TIMEOUT_MS,
      ...(target.authType === "password"
        ? { password: target.credential }
        : { privateKey: target.credential }),
      hostVerifier: (key: Buffer) => {
        presentedFingerprint = hostKeyFingerprint(key);
        if (
          target.expectedFingerprint &&
          target.expectedFingerprint !== presentedFingerprint
        ) {
          mismatch = new FingerprintMismatchError(
            target.host,
            target.expectedFingerprint,
            presentedFingerprint,
          );
          return false;
        }
        return true;
      },
    });
  });
}

export class SshPool {
  private readonly entries = new Map<string, PoolEntry>();

  constructor(
    private readonly store: Store,
    private readonly decrypt: (server: ServerRecord) => string,
  ) {}

  // Reuses the pooled connection for a stored server, reconnecting when the
  // previous one has dropped. The first successful connection pins the host
  // fingerprint; later connections must present the same key.
  async clientFor(server: ServerRecord): Promise<Client> {
    let entry = this.entries.get(server.id);
    if (!entry) {
      entry = { client: null, connecting: null };
      this.entries.set(server.id, entry);
    }
    if (entry.client) return entry.client;
    if (entry.connecting) return entry.connecting;

    const connecting = (async () => {
      const { client, fingerprint } = await connectOnce({
        host: server.host,
        port: server.port,
        username: server.username,
        authType: server.authType,
        credential: this.decrypt(server),
        expectedFingerprint: server.hostFingerprint,
      });
      if (!server.hostFingerprint) {
        this.store.recordFingerprint(server.id, fingerprint);
        server.hostFingerprint = fingerprint;
      }
      const drop = () => {
        if (entry.client === client) entry.client = null;
      };
      client.on("close", drop);
      client.on("error", drop);
      entry.client = client;
      return client;
    })();

    entry.connecting = connecting;
    try {
      return await connecting;
    } finally {
      if (entry.connecting === connecting) entry.connecting = null;
    }
  }

  close(serverId: string): void {
    const entry = this.entries.get(serverId);
    if (!entry) return;
    this.entries.delete(serverId);
    entry.client?.end();
  }

  async exec(
    server: ServerRecord,
    command: string,
    options?: ExecOptions,
  ): Promise<ExecResult> {
    return this.execWithInput(server, command, undefined, options);
  }

  // Cron rewrites go through stdin so the existing crontab never has to be
  // embedded in a shell string, where quoting could corrupt a command.
  async execInput(
    server: ServerRecord,
    command: string,
    input: string,
    options?: ExecOptions,
  ): Promise<ExecResult> {
    return this.execWithInput(server, command, input, options);
  }

  private async execWithInput(
    server: ServerRecord,
    command: string,
    input?: string,
    options?: ExecOptions,
  ): Promise<ExecResult> {
    const client = await this.clientFor(server);
    try {
      return await execOnClient(client, command, input, options);
    } catch (err) {
      // A pooled connection can die between the close event and this call.
      // Channel-open failure means the command never ran, so one retry on a
      // fresh connection is safe even for commands with side effects.
      if (!(err instanceof ChannelOpenError)) throw err;
      this.close(server.id);
      const fresh = await this.clientFor(server);
      return execOnClient(fresh, command, input, options);
    }
  }

  // Long-running commands such as log tailing need the raw channel. The
  // caller owns closing it; the pooled connection stays available.
  async stream(server: ServerRecord, command: string): Promise<ClientChannel> {
    const client = await this.clientFor(server);
    try {
      return await streamOnClient(client, command);
    } catch (err) {
      if (!(err instanceof ChannelOpenError)) throw err;
      this.close(server.id);
      const fresh = await this.clientFor(server);
      return streamOnClient(fresh, command);
    }
  }

  // Runs a command streaming output to onData and resolving with the exit
  // code. Handlers are attached inside the exec callback: ssh2 emits the
  // channel 'exit' event without buffering it, so attaching after an
  // await (as stream() callers must) loses the exit code of fast commands.
  async streamExec(
    server: ServerRecord,
    command: string,
    onData: (chunk: Buffer) => void,
    timeoutMs: number,
  ): Promise<{ exitCode: number }> {
    const client = await this.clientFor(server);
    try {
      return await streamExecOnClient(client, command, onData, timeoutMs);
    } catch (err) {
      if (!(err instanceof ChannelOpenError)) throw err;
      this.close(server.id);
      const fresh = await this.clientFor(server);
      return streamExecOnClient(fresh, command, onData, timeoutMs);
    }
  }

  // File operations go over SFTP so paths never pass through a shell.
  // The caller owns closing the session with sftp.end() when done.
  async sftp(server: ServerRecord): Promise<SFTPWrapper> {
    const client = await this.clientFor(server);
    try {
      return await sftpOnClient(client);
    } catch (err) {
      if (!(err instanceof ChannelOpenError)) throw err;
      this.close(server.id);
      const fresh = await this.clientFor(server);
      return sftpOnClient(fresh);
    }
  }

  // TCP forwarding through the SSH connection, used to reach a database
  // listening on the managed server without exposing its port. The caller
  // owns the returned stream; closing it ends only this channel.
  async forwardOut(
    server: ServerRecord,
    dstHost: string,
    dstPort: number,
  ): Promise<Duplex> {
    const client = await this.clientFor(server);
    try {
      return await forwardOutOnClient(client, dstHost, dstPort);
    } catch (err) {
      if (!(err instanceof ChannelOpenError)) throw err;
      this.close(server.id);
      const fresh = await this.clientFor(server);
      return forwardOutOnClient(fresh, dstHost, dstPort);
    }
  }

  async shell(
    server: ServerRecord,
    cols: number,
    rows: number,
  ): Promise<ClientChannel> {    const client = await this.clientFor(server);
    return new Promise((resolve, reject) => {
      client.shell(
        { term: "xterm-256color", cols, rows },
        (err, stream) => {
          if (err) {
            reject(new Error(`Could not open a shell on ${server.name}: ${err.message}`));
          } else {
            resolve(stream);
          }
        },
      );
    });
  }
}

class ChannelOpenError extends Error {}

function forwardOutOnClient(
  client: Client,
  dstHost: string,
  dstPort: number,
): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    // Source address/port are informational only; the database sees the
    // SSH server itself as the peer.
    client.forwardOut("127.0.0.1", 0, dstHost, dstPort, (err, stream) => {
      if (err) {
        reject(
          new Error(
            `Could not reach ${dstHost}:${dstPort} through the SSH connection: ${err.message}`,
          ),
        );
      } else {
        resolve(stream);
      }
    });
  });
}

function execOnClient(
  client: Client,
  command: string,
  input?: string,
  options?: ExecOptions,
): Promise<ExecResult> {
  const timeoutMs = options?.timeoutMs ?? EXEC_TIMEOUT_MS;
  const maxStdoutBytes = options?.maxStdoutBytes;
  return new Promise((resolve, reject) => {
    client.exec(command, (err, stream) => {
      if (err) {
        reject(new ChannelOpenError(`SSH exec failed: ${err.message}`));
        return;
      }
      let stdout = "";
      let stdoutBytes = 0;
      let stderr = "";
      let exitCode = 0;
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        stream.close();
        reject(new Error(`Command timed out after ${timeoutMs / 1000} seconds`));
      }, timeoutMs);

      stream.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (maxStdoutBytes !== undefined && stdoutBytes > maxStdoutBytes) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          stream.close();
          reject(
            new Error(
              `Command output exceeded the ${Math.round(maxStdoutBytes / (1024 * 1024))} MB limit and was stopped`,
            ),
          );
          return;
        }
        stdout += chunk.toString("utf8");
      });
      stream.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      stream.on("exit", (code: number | null) => {
        exitCode = code ?? 0;
      });
      stream.on("close", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ stdout, stderr, exitCode });
      });
      stream.on("error", (streamErr: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`SSH exec failed: ${streamErr.message}`));
      });
      if (input !== undefined) stream.end(input);
    });
  });
}

function streamOnClient(
  client: Client,
  command: string,
): Promise<ClientChannel> {
  return new Promise((resolve, reject) => {
    client.exec(command, (err, stream) => {
      if (err) {
        reject(new ChannelOpenError(`SSH exec failed: ${err.message}`));
      } else {
        resolve(stream);
      }
    });
  });
}

function streamExecOnClient(
  client: Client,
  command: string,
  onData: (chunk: Buffer) => void,
  timeoutMs: number,
): Promise<{ exitCode: number }> {
  return new Promise((resolve, reject) => {
    client.exec(command, (err, stream) => {
      if (err) {
        reject(new ChannelOpenError(`SSH exec failed: ${err.message}`));
        return;
      }
      let exitCode: number | null = null;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        stream.close();
        reject(
          new Error(
            `Command timed out after ${Math.round(timeoutMs / 1000)} seconds and was stopped`,
          ),
        );
      }, timeoutMs);
      stream.on("data", onData);
      stream.stderr.on("data", onData);
      stream.on("exit", (code: number | null) => {
        exitCode = code ?? 1;
      });
      stream.on("error", (streamErr: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`SSH exec failed: ${streamErr.message}`));
      });
      stream.on("close", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ exitCode: exitCode ?? 1 });
      });
    });
  });
}

function sftpOnClient(client: Client): Promise<SFTPWrapper> {
  return new Promise((resolve, reject) => {
    client.sftp((err, sftp) => {
      if (err) {
        reject(new ChannelOpenError(`SFTP session failed: ${err.message}`));
      } else {
        resolve(sftp);
      }
    });
  });
}
