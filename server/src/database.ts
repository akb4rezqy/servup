import net from "node:net";
import type { SshPool } from "./ssh";
import type { DbConnectionRecord, DbEngine, ServerRecord } from "./store";

// Database browser backend. Connections are opened per request and closed
// right after: no pool of database sockets sits around between clicks, and
// the pure-JS drivers are imported lazily so a panel that never opens the
// Databases tab never loads them. MySQL/PostgreSQL/MongoDB host/port
// connections travel through the SSH connection (forwardOut) to the target;
// only a MongoDB connection string (e.g. Atlas) connects directly. SQLite
// has no driver at all: the sqlite3 CLI on the target does the work.

export class DbHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const QUERY_ROW_LIMIT = 500;
export const QUERY_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 10_000;
const SQLITE_MAX_STDOUT_BYTES = 8 * 1024 * 1024;

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean | null;
  key: string | null;
}

export interface TableInfo {
  name: string;
  type: string;
}

export interface RowsResult {
  columns: string[];
  rows: unknown[][];
  // MongoDB returns whole documents instead of a column grid.
  documents?: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
}

export interface QueryResult {
  columns: string[];
  rows: unknown[][];
  documents?: Record<string, unknown>[];
  rowCount: number;
  affectedRows: number | null;
  truncated: boolean;
}

export interface RowsOptions {
  page: number;
  pageSize: number;
  sortColumn: string | null;
  sortDir: "asc" | "desc";
  // MongoDB only: already-validated filter document.
  filter?: Record<string, unknown>;
}

export interface QueryInput {
  sql?: string;
  collection?: string;
  operation?: string;
  filter?: Record<string, unknown>;
  update?: Record<string, unknown>;
}

export interface DbSession {
  readonly engine: DbEngine;
  test(): Promise<void>;
  listDatabases(): Promise<string[]>;
  listTables(database: string): Promise<TableInfo[]>;
  listColumns(database: string, table: string): Promise<ColumnInfo[]>;
  tableRows(database: string, table: string, options: RowsOptions): Promise<RowsResult>;
  query(input: QueryInput): Promise<QueryResult>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Statement classification
//
// The read-only guard has to decide what a statement does before it reaches
// the database, so comments and string literals are scrubbed out first and
// the remaining keywords are inspected. This is deliberately conservative:
// anything not clearly a read counts as a write.

export interface StatementInfo {
  // Main keyword, e.g. SELECT, INSERT, DELETE, DROP, EXPLAIN, PRAGMA.
  type: string;
  readOnly: boolean;
  // DROP / TRUNCATE / DELETE or UPDATE without a top-level WHERE: these
  // need explicit confirmation even on a read-write connection.
  destructive: boolean;
  multiStatement: boolean;
}

// Replace literals, quoted identifiers, and comments with spaces so keyword
// scanning cannot be fooled by their contents. Engine differences matter:
// '#' starts a comment only in MySQL, backslash escapes only work there,
// dollar-quoted strings exist only in PostgreSQL, and MySQL conditional
// comments /*! ... */ actually execute, so their contents stay.
export function scrubSql(sql: string, engine: DbEngine): string {
  let out = "";
  let i = 0;
  const blank = (text: string) => text.replace(/[^\n]/g, " ");
  while (i < sql.length) {
    const rest = sql.slice(i);
    const ch = sql[i];

    if (rest.startsWith("/*!") && engine === "mysql") {
      const end = sql.indexOf("*/", i + 3);
      const inner = end === -1 ? sql.slice(i + 3) : sql.slice(i + 3, end);
      out += `   ${scrubSql(inner, engine)}  `;
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    if (rest.startsWith("/*")) {
      // PostgreSQL nests block comments; the others end at the first */.
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (engine === "postgres" && sql.startsWith("/*", j)) {
          depth += 1;
          j += 2;
        } else if (sql.startsWith("*/", j)) {
          depth -= 1;
          j += 2;
        } else {
          j += 1;
        }
      }
      out += blank(sql.slice(i, j));
      i = j;
      continue;
    }
    if (
      rest.startsWith("--") &&
      (engine !== "mysql" || i + 2 >= sql.length || /[\s\x00-\x1f]/.test(sql[i + 2]))
    ) {
      const end = sql.indexOf("\n", i);
      const stop = end === -1 ? sql.length : end;
      out += blank(sql.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch === "#" && engine === "mysql") {
      const end = sql.indexOf("\n", i);
      const stop = end === -1 ? sql.length : end;
      out += blank(sql.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      let j = i + 1;
      while (j < sql.length) {
        if (engine === "mysql" && sql[j] === "\\") {
          j += 2;
          continue;
        }
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) {
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        j += 1;
      }
      out += blank(sql.slice(i, j));
      i = j;
      continue;
    }
    if (ch === "[" && engine === "sqlite") {
      const end = sql.indexOf("]", i + 1);
      const stop = end === -1 ? sql.length : end + 1;
      out += blank(sql.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch === "$" && engine === "postgres") {
      const tag = rest.match(/^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/)?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        const stop = end === -1 ? sql.length : end + tag.length;
        out += blank(sql.slice(i, stop));
        i = stop;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

interface SqlToken {
  text: string;
  kind: "word" | "symbol";
  depth: number;
}

function tokenizeSql(scrubbed: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let depth = 0;
  const pattern = /[A-Za-z_][A-Za-z0-9_$]*|[();=@.]/g;
  for (const match of scrubbed.matchAll(pattern)) {
    const text = match[0];
    if (/^[A-Za-z_]/.test(text)) {
      tokens.push({ text: text.toUpperCase(), kind: "word", depth });
    } else if (text === "(") {
      tokens.push({ text, kind: "symbol", depth });
      depth += 1;
    } else if (text === ")") {
      depth = Math.max(0, depth - 1);
      tokens.push({ text, kind: "symbol", depth });
    } else {
      tokens.push({ text, kind: "symbol", depth });
    }
  }
  return tokens;
}

const WRITE_KEYWORDS = new Set(["INSERT", "UPDATE", "DELETE", "REPLACE"]);
const STATEMENT_KEYWORDS = new Set([
  "SELECT", "INSERT", "UPDATE", "DELETE", "REPLACE", "WITH", "VALUES",
  "TABLE", "CREATE", "DROP", "ALTER", "TRUNCATE", "GRANT", "REVOKE",
  "CALL", "COPY", "VACUUM", "REINDEX", "PRAGMA", "SHOW",
  "DESCRIBE", "DESC", "SET", "USE", "BEGIN", "COMMIT", "ROLLBACK",
]);

// PRAGMAs that only report state. Anything with '=' assigns, and anything
// not listed here is treated as a write on a read-only connection.
const READ_PRAGMAS = new Set([
  "TABLE_INFO", "TABLE_XINFO", "INDEX_LIST", "INDEX_INFO", "INDEX_XINFO",
  "FOREIGN_KEY_LIST", "DATABASE_LIST", "INTEGRITY_CHECK", "QUICK_CHECK",
  "USER_VERSION", "APPLICATION_ID", "ENCODING", "COLLATION_LIST",
  "FUNCTION_LIST", "MODULE_LIST", "PRAGMA_LIST", "COMPILE_OPTIONS",
  "SCHEMA_VERSION", "DATA_VERSION", "FREELIST_COUNT", "PAGE_COUNT",
  "PAGE_SIZE", "JOURNAL_MODE", "FOREIGN_KEYS", "SYNCHRONOUS",
  "CACHE_SIZE", "TEMP_STORE", "LOCKING_MODE", "AUTO_VACUUM",
]);

export function classifyStatement(sql: string, engine: DbEngine): StatementInfo {
  const tokens = tokenizeSql(scrubSql(sql, engine));
  const words = tokens.filter((t) => t.kind === "word");

  // More than one segment with actual keywords means several statements.
  let segments = 0;
  let segmentHasWord = false;
  for (const token of tokens) {
    if (token.kind === "symbol" && token.text === ";") {
      if (segmentHasWord) segments += 1;
      segmentHasWord = false;
    } else if (token.kind === "word") {
      segmentHasWord = true;
    }
  }
  if (segmentHasWord) segments += 1;
  const multiStatement = segments > 1;

  if (words.length === 0) {
    return { type: "EMPTY", readOnly: false, destructive: false, multiStatement };
  }

  const first = words[0].text;
  const hasTopLevelWhere = words.some((w) => w.text === "WHERE" && w.depth === 0);
  const write = (type: string, destructive = false): StatementInfo => ({
    type,
    readOnly: false,
    destructive,
    multiStatement,
  });
  const read = (type: string): StatementInfo => ({
    type,
    readOnly: true,
    destructive: false,
    multiStatement,
  });
  const destructiveFor = (keyword: string): boolean =>
    keyword === "DROP" ||
    keyword === "TRUNCATE" ||
    ((keyword === "DELETE" || keyword === "UPDATE") && !hasTopLevelWhere);

  switch (first) {
    case "SELECT":
    case "VALUES":
    case "TABLE": {
      const intoIndex = words.findIndex((w) => w.text === "INTO");
      if (intoIndex !== -1) {
        const after = words[intoIndex + 1]?.text;
        if (after === "OUTFILE" || after === "DUMPFILE") {
          return write("SELECT", true);
        }
        // In PostgreSQL SELECT ... INTO creates a table. In MySQL it
        // assigns variables, which is harmless.
        if (engine === "postgres") return write("SELECT");
      }
      return read("SELECT");
    }
    case "SHOW":
    case "DESCRIBE":
    case "DESC":
      return read(first);
    case "EXPLAIN": {
      const inner = words.slice(1).find((w) => STATEMENT_KEYWORDS.has(w.text));
      const analyze = words.some((w) => w.text === "ANALYZE");
      // Plain EXPLAIN only plans; EXPLAIN ANALYZE executes the statement.
      if (analyze && inner && inner.text !== "SELECT" && inner.text !== "WITH") {
        return write(inner.text, destructiveFor(inner.text));
      }
      if (analyze && inner?.text === "WITH") {
        const writeWord = words.find((w) => WRITE_KEYWORDS.has(w.text));
        if (writeWord) return write(writeWord.text, destructiveFor(writeWord.text));
      }
      return read("EXPLAIN");
    }
    case "WITH": {
      // A data-modifying CTE (PostgreSQL) hides INSERT/UPDATE/DELETE inside
      // the WITH clause, so any write keyword anywhere makes it a write.
      // The cost is a false positive on a bare column named e.g. "update";
      // quoting such a column avoids it.
      const writeWord = words.find((w) => WRITE_KEYWORDS.has(w.text));
      if (writeWord) return write(writeWord.text, destructiveFor(writeWord.text));
      if (words.some((w) => w.text === "SELECT" || w.text === "VALUES" || w.text === "TABLE")) {
        return read("SELECT");
      }
      return write("WITH");
    }
    case "PRAGMA": {
      // PRAGMA name / PRAGMA schema.name; the pragma name is the last word
      // before any parenthesis or '='.
      let name = words[1]?.text ?? "";
      const dotIndex = tokens.findIndex((t) => t.kind === "symbol" && t.text === ".");
      if (dotIndex !== -1) {
        const afterDot = tokens
          .slice(dotIndex + 1)
          .find((t) => t.kind === "word");
        if (afterDot) name = afterDot.text;
      }
      const assigns = tokens.some((t) => t.kind === "symbol" && t.text === "=");
      return !assigns && READ_PRAGMAS.has(name) ? read("PRAGMA") : write("PRAGMA");
    }
    case "DELETE":
    case "UPDATE":
      return write(first, destructiveFor(first));
    case "DROP":
    case "TRUNCATE":
      return write(first, true);
    default:
      // INSERT, CREATE, ALTER, GRANT, CALL, SET, VACUUM, and anything
      // unrecognized: not a plain read.
      return write(first);
  }
}

// For a plain SELECT without its own LIMIT, appending one keeps a careless
// "SELECT * FROM big_table" from hauling the whole table into the panel.
// Returns null when appending would change or break the statement.
export function limitSelectSql(sql: string, engine: DbEngine): string | null {
  const tokens = tokenizeSql(scrubSql(sql, engine));
  const words = tokens.filter((t) => t.kind === "word");
  if (words.length === 0) return null;
  if (words[0].text !== "SELECT" && words[0].text !== "WITH") return null;
  const topLevel = (word: string) =>
    words.some((w) => w.text === word && w.depth === 0);
  if (topLevel("LIMIT") || topLevel("OFFSET")) return null;
  // LIMIT must come before a locking clause, so appending after one breaks.
  if (topLevel("FOR") && (topLevel("UPDATE") || topLevel("SHARE"))) return null;
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  return `${trimmed}\nLIMIT ${QUERY_ROW_LIMIT + 1}`;
}

// ---------------------------------------------------------------------------
// Identifiers and MongoDB filter validation

const IDENTIFIER_PATTERN = /^[A-Za-z0-9_$][A-Za-z0-9_$ -]{0,127}$/;
const MONGO_NAME_PATTERN = /^[A-Za-z0-9_$][A-Za-z0-9_$.-]{0,127}$/;

export function validateIdentifier(value: unknown, label: string): string {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value)) {
    throw new DbHttpError(400, `${label} is not a valid identifier`);
  }
  return value;
}

export function validateMongoName(value: unknown, label: string): string {
  if (typeof value !== "string" || !MONGO_NAME_PATTERN.test(value)) {
    throw new DbHttpError(400, `${label} is not a valid name`);
  }
  return value;
}

export function quoteIdentifier(engine: DbEngine, identifier: string): string {
  if (engine === "mysql") return `\`${identifier.replace(/`/g, "``")}\``;
  return `"${identifier.replace(/"/g, '""')}"`;
}

// Splits a possibly schema-qualified PostgreSQL table reference and
// validates every part before it is quoted into SQL.
function parseTableRef(
  engine: DbEngine,
  table: string,
): { schema: string | null; table: string } {
  if (engine === "postgres" && table.includes(".")) {
    const parts = table.split(".");
    if (parts.length !== 2) {
      throw new DbHttpError(400, "Table must be a name or schema.name");
    }
    return {
      schema: validateIdentifier(parts[0], "Schema"),
      table: validateIdentifier(parts[1], "Table"),
    };
  }
  return { schema: null, table: validateIdentifier(table, "Table") };
}

function qualifiedTable(engine: DbEngine, database: string, table: string): string {
  const ref = parseTableRef(engine, table);
  if (engine === "mysql") {
    return `${quoteIdentifier(engine, validateIdentifier(database, "Database"))}.${quoteIdentifier(engine, ref.table)}`;
  }
  if (engine === "postgres" && ref.schema) {
    return `${quoteIdentifier(engine, ref.schema)}.${quoteIdentifier(engine, ref.table)}`;
  }
  return quoteIdentifier(engine, ref.table);
}

const DANGEROUS_MONGO_KEYS = new Set([
  "$where",
  "$function",
  "$accumulator",
  "__proto__",
  "constructor",
  "prototype",
]);

export function validateMongoDocument(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new DbHttpError(400, `${label} must be a JSON object`);
  }
  const check = (node: unknown, depth: number): void => {
    if (depth > 20) throw new DbHttpError(400, `${label} is nested too deeply`);
    if (Array.isArray(node)) {
      for (const item of node) check(item, depth + 1);
      return;
    }
    if (node && typeof node === "object") {
      for (const [key, child] of Object.entries(node)) {
        if (DANGEROUS_MONGO_KEYS.has(key)) {
          throw new DbHttpError(400, `${label} must not contain ${key}`);
        }
        check(child, depth + 1);
      }
    }
  };
  check(value, 0);
  return value as Record<string, unknown>;
}

export function classifyMongoOperation(
  operation: string,
  filter: Record<string, unknown>,
): { type: string; readOnly: boolean; destructive: boolean } {
  switch (operation) {
    case "find":
      return { type: "FIND", readOnly: true, destructive: false };
    case "count":
      return { type: "COUNT", readOnly: true, destructive: false };
    case "updateMany":
      return {
        type: "UPDATE",
        readOnly: false,
        destructive: Object.keys(filter).length === 0,
      };
    case "deleteMany":
      return {
        type: "DELETE",
        readOnly: false,
        destructive: Object.keys(filter).length === 0,
      };
    default:
      throw new DbHttpError(
        400,
        "Operation must be find, count, updateMany, or deleteMany",
      );
  }
}

// Driver errors can embed the connection string (MongoDB especially), so
// anything shown to the user or written to the audit log goes through here.
export function scrubDbError(err: unknown, secret: string | null): string {
  let message = err instanceof Error ? err.message : "Database operation failed";
  if (secret) message = message.split(secret).join("***");
  message = message.replace(/mongodb(\+srv)?:\/\/[^\s'"]+/g, "mongodb://***");
  return message.length > 600 ? `${message.slice(0, 600)}…` : message;
}

function normalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) {
    const hex = value.toString("hex");
    return `0x${hex.length > 512 ? `${hex.slice(0, 512)}…` : hex}`;
  }
  return value;
}

function normalizeRows(rows: unknown[][]): unknown[][] {
  return rows.map((row) => row.map(normalizeValue));
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

// ---------------------------------------------------------------------------
// SSH tunnel: a loopback listener whose sockets are piped through forwardOut
// channels. Uniform for all three drivers, including MongoDB, which cannot
// take a custom stream. The listener lives only for one request.

interface Tunnel {
  port: number;
  close: () => void;
}

async function openTunnel(
  pool: SshPool,
  server: ServerRecord,
  host: string,
  port: number,
): Promise<Tunnel> {
  const sockets = new Set<net.Socket>();
  const listener = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    pool
      .forwardOut(server, host, port)
      .then((channel) => {
        channel.on("error", () => socket.destroy());
        socket.pipe(channel);
        channel.pipe(socket);
      })
      .catch(() => socket.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const address = listener.address();
  if (!address || typeof address === "string") {
    listener.close();
    throw new DbHttpError(502, "Could not open a local tunnel port");
  }
  return {
    port: address.port,
    close: () => {
      for (const socket of sockets) socket.destroy();
      listener.close();
    },
  };
}

export interface DbSessionDeps {
  pool: SshPool;
  server: ServerRecord;
  connection: DbConnectionRecord;
  // Decrypted password or MongoDB connection string; null when none stored.
  secret: string | null;
  // Database chosen in the UI; overrides the connection's initial database.
  database?: string | null;
}

export async function openDbSession(deps: DbSessionDeps): Promise<DbSession> {
  switch (deps.connection.engine) {
    case "mysql":
      return openMysqlSession(deps);
    case "postgres":
      return openPostgresSession(deps);
    case "sqlite":
      return openSqliteSession(deps);
    case "mongodb":
      return openMongoSession(deps);
  }
}

function wrapDriverError<T>(secret: string | null, run: () => Promise<T>): Promise<T> {
  return run().catch((err) => {
    if (err instanceof DbHttpError) throw err;
    throw new DbHttpError(502, scrubDbError(err, secret));
  });
}

// ---------------------------------------------------------------------------
// MySQL / MariaDB

async function openMysqlSession(deps: DbSessionDeps): Promise<DbSession> {
  const { connection, secret } = deps;
  const mysql = (await import("mysql2/promise")).default;
  const tunnel = await openTunnel(
    deps.pool,
    deps.server,
    connection.host ?? "127.0.0.1",
    connection.port ?? 3306,
  );
  let conn: Awaited<ReturnType<typeof mysql.createConnection>>;
  try {
    conn = await mysql.createConnection({
      host: "127.0.0.1",
      port: tunnel.port,
      user: connection.username ?? undefined,
      password: secret ?? undefined,
      connectTimeout: CONNECT_TIMEOUT_MS,
      multipleStatements: false,
    });
  } catch (err) {
    tunnel.close();
    throw new DbHttpError(502, scrubDbError(err, secret));
  }

  const selectedDatabase = deps.database ?? connection.database;
  try {
    if (connection.readOnly) {
      // Defense in depth behind the statement classifier; ignore failure
      // on servers that do not support it.
      await conn.query("SET SESSION TRANSACTION READ ONLY").catch(() => undefined);
    }
    if (selectedDatabase) {
      await conn.query(
        `USE ${quoteIdentifier("mysql", validateIdentifier(selectedDatabase, "Database"))}`,
      );
    }
  } catch (err) {
    await conn.end().catch(() => undefined);
    tunnel.close();
    throw new DbHttpError(502, scrubDbError(err, secret));
  }

  async function runQuery(
    sql: string,
    params: unknown[] = [],
  ): Promise<{ rows: unknown[][]; columns: string[]; affectedRows: number | null }> {
    return wrapDriverError(secret, async () => {
      const [result, fields] = (await conn.query(
        { sql, timeout: QUERY_TIMEOUT_MS, rowsAsArray: true },
        params as never[],
      )) as unknown as [
        unknown,
        { name: string }[] | undefined,
      ];
      if (Array.isArray(result)) {
        return {
          rows: normalizeRows(result as unknown[][]),
          columns: (fields ?? []).map((f) => f.name),
          affectedRows: null,
        };
      }
      const packet = result as { affectedRows?: number };
      return {
        rows: [],
        columns: [],
        affectedRows: typeof packet.affectedRows === "number" ? packet.affectedRows : null,
      };
    });
  }

  async function columnsOf(database: string, table: string): Promise<ColumnInfo[]> {
    const ref = parseTableRef("mysql", table);
    const { rows } = await runQuery(
      "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, EXTRA " +
        "FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? " +
        "ORDER BY ORDINAL_POSITION",
      [validateIdentifier(database, "Database"), ref.table],
    );
    return rows.map((row) => ({
      name: String(row[0]),
      type: String(row[1]),
      nullable: row[2] === "YES",
      key: [row[3], row[4]].filter(Boolean).join(" ") || null,
    }));
  }

  return {
    engine: "mysql",
    async test() {
      await runQuery("SELECT 1");
    },
    async listDatabases() {
      const { rows } = await runQuery("SHOW DATABASES");
      return rows.map((row) => String(row[0]));
    },
    async listTables(database) {
      const { rows } = await runQuery(
        "SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES " +
          "WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
        [validateIdentifier(database, "Database")],
      );
      return rows.map((row) => ({
        name: String(row[0]),
        type: String(row[1]).toLowerCase().includes("view") ? "view" : "table",
      }));
    },
    listColumns: columnsOf,
    async tableRows(database, table, options) {
      const columns = await columnsOf(database, table);
      const qualified = qualifiedTable("mysql", database, table);
      const count = await runQuery(`SELECT COUNT(*) FROM ${qualified}`);
      const total = Number(count.rows[0]?.[0] ?? 0);
      let order = "";
      if (options.sortColumn) {
        if (!columns.some((c) => c.name === options.sortColumn)) {
          throw new DbHttpError(400, `Unknown sort column: ${options.sortColumn}`);
        }
        order = ` ORDER BY ${quoteIdentifier("mysql", options.sortColumn)} ${options.sortDir === "desc" ? "DESC" : "ASC"}`;
      }
      const offset = (options.page - 1) * options.pageSize;
      const { rows } = await runQuery(
        `SELECT * FROM ${qualified}${order} LIMIT ${options.pageSize} OFFSET ${offset}`,
      );
      return {
        columns: columns.map((c) => c.name),
        rows,
        total,
        page: options.page,
        pageSize: options.pageSize,
      };
    },
    async query(input) {
      const sql = input.sql ?? "";
      const limited = limitSelectSql(sql, "mysql");
      const { rows, columns, affectedRows } = await runQuery(limited ?? sql);
      return {
        columns,
        rows: rows.slice(0, QUERY_ROW_LIMIT),
        rowCount: Math.min(rows.length, QUERY_ROW_LIMIT),
        affectedRows,
        truncated: rows.length > QUERY_ROW_LIMIT,
      };
    },
    async close() {
      await conn.end().catch(() => undefined);
      tunnel.close();
    },
  };
}

// ---------------------------------------------------------------------------
// PostgreSQL

async function openPostgresSession(deps: DbSessionDeps): Promise<DbSession> {
  const { connection, secret } = deps;
  const { Client } = await import("pg");
  const tunnel = await openTunnel(
    deps.pool,
    deps.server,
    connection.host ?? "127.0.0.1",
    connection.port ?? 5432,
  );
  const database = deps.database ?? connection.database ?? "postgres";
  const client = new Client({
    host: "127.0.0.1",
    port: tunnel.port,
    user: connection.username ?? undefined,
    password: secret ?? undefined,
    database: validateIdentifier(database, "Database"),
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: QUERY_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
  });
  try {
    await client.connect();
    if (connection.readOnly) {
      await client
        .query("SET default_transaction_read_only = on")
        .catch(() => undefined);
    }
  } catch (err) {
    await client.end().catch(() => undefined);
    tunnel.close();
    throw new DbHttpError(502, scrubDbError(err, secret));
  }

  async function runQuery(
    sql: string,
    params: unknown[] = [],
  ): Promise<{ rows: unknown[][]; columns: string[]; affectedRows: number | null }> {
    return wrapDriverError(secret, async () => {
      const result = await client.query({
        text: sql,
        values: params as never[],
        rowMode: "array",
      });
      const isRead =
        result.command === "SELECT" ||
        result.command === "EXPLAIN" ||
        result.command === "SHOW";
      return {
        rows: normalizeRows(result.rows as unknown[][]),
        columns: result.fields.map((f) => f.name),
        affectedRows: isRead ? null : result.rowCount,
      };
    });
  }

  async function columnsOf(_database: string, table: string): Promise<ColumnInfo[]> {
    const ref = parseTableRef("postgres", table);
    const schema = ref.schema ?? "public";
    const { rows } = await runQuery(
      "SELECT column_name, data_type, udt_name, is_nullable " +
        "FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 " +
        "ORDER BY ordinal_position",
      [schema, ref.table],
    );
    const pk = await runQuery(
      "SELECT a.attname FROM pg_index i " +
        "JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) " +
        "WHERE i.indrelid = $1::regclass AND i.indisprimary",
      [`${quoteIdentifier("postgres", schema)}.${quoteIdentifier("postgres", ref.table)}`],
    ).catch(() => ({ rows: [] as unknown[][] }));
    const pkColumns = new Set(pk.rows.map((row) => String(row[0])));
    return rows.map((row) => ({
      name: String(row[0]),
      type: row[1] === "USER-DEFINED" ? String(row[2]) : String(row[1]),
      nullable: row[3] === "YES",
      key: pkColumns.has(String(row[0])) ? "PK" : null,
    }));
  }

  return {
    engine: "postgres",
    async test() {
      await runQuery("SELECT 1");
    },
    async listDatabases() {
      const { rows } = await runQuery(
        "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname",
      );
      return rows.map((row) => String(row[0]));
    },
    async listTables() {
      const { rows } = await runQuery(
        "SELECT table_schema, table_name, table_type FROM information_schema.tables " +
          "WHERE table_schema NOT IN ('pg_catalog', 'information_schema') " +
          "ORDER BY table_schema, table_name",
      );
      return rows.map((row) => ({
        name: `${row[0]}.${row[1]}`,
        type: String(row[2]).toLowerCase().includes("view") ? "view" : "table",
      }));
    },
    listColumns: columnsOf,
    async tableRows(databaseName, table, options) {
      const columns = await columnsOf(databaseName, table);
      const qualified = qualifiedTable("postgres", databaseName, table);
      const count = await runQuery(`SELECT COUNT(*) FROM ${qualified}`);
      const total = Number(count.rows[0]?.[0] ?? 0);
      let order = "";
      if (options.sortColumn) {
        if (!columns.some((c) => c.name === options.sortColumn)) {
          throw new DbHttpError(400, `Unknown sort column: ${options.sortColumn}`);
        }
        order = ` ORDER BY ${quoteIdentifier("postgres", options.sortColumn)} ${options.sortDir === "desc" ? "DESC" : "ASC"}`;
      }
      const offset = (options.page - 1) * options.pageSize;
      const { rows } = await runQuery(
        `SELECT * FROM ${qualified}${order} LIMIT ${options.pageSize} OFFSET ${offset}`,
      );
      return {
        columns: columns.map((c) => c.name),
        rows,
        total,
        page: options.page,
        pageSize: options.pageSize,
      };
    },
    async query(input) {
      const sql = input.sql ?? "";
      const limited = limitSelectSql(sql, "postgres");
      const { rows, columns, affectedRows } = await runQuery(limited ?? sql);
      return {
        columns,
        rows: rows.slice(0, QUERY_ROW_LIMIT),
        rowCount: Math.min(rows.length, QUERY_ROW_LIMIT),
        affectedRows,
        truncated: rows.length > QUERY_ROW_LIMIT,
      };
    },
    async close() {
      await client.end().catch(() => undefined);
      tunnel.close();
    },
  };
}

// ---------------------------------------------------------------------------
// SQLite via the sqlite3 CLI on the target

function parseJsonArrays(text: string): Record<string, unknown>[][] {
  // sqlite3 -json prints one JSON array per result-producing statement.
  const arrays: Record<string, unknown>[][] = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf("[", i);
    if (start === -1) break;
    let depth = 0;
    let inString = false;
    let j = start;
    for (; j < text.length; j += 1) {
      const ch = text[j];
      if (inString) {
        if (ch === "\\") j += 1;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === "[" || ch === "{") {
        depth += 1;
      } else if (ch === "]" || ch === "}") {
        depth -= 1;
        if (depth === 0) {
          j += 1;
          break;
        }
      }
    }
    try {
      const parsed = JSON.parse(text.slice(start, j)) as unknown;
      if (Array.isArray(parsed)) arrays.push(parsed as Record<string, unknown>[]);
    } catch {
      // Not a JSON array; skip it rather than failing the whole result.
    }
    i = j;
  }
  return arrays;
}

async function openSqliteSession(deps: DbSessionDeps): Promise<DbSession> {
  const { connection } = deps;
  const sqlitePath = connection.sqlitePath ?? "";
  if (!sqlitePath.startsWith("/") || /[\0-\x1f\x7f]/.test(sqlitePath)) {
    throw new DbHttpError(400, "SQLite path must be an absolute file path");
  }

  async function runSql(
    sql: string,
    readOnly: boolean,
  ): Promise<Record<string, unknown>[][]> {
    const flags = `-batch -bail -json${readOnly ? " -readonly" : ""} -cmd '.timeout 5000'`;
    const invocation = `sqlite3 ${flags} -- ${shellQuote(sqlitePath)} ${shellQuote(sql)}`;
    // Distinct exit codes let the panel say "CLI missing" or "file missing"
    // instead of relaying a bare shell error. timeout(1) enforces the query
    // budget where available; the SSH exec cap is the backstop.
    const script = [
      "if ! command -v sqlite3 >/dev/null 2>&1; then echo 'sqlite3 CLI is not installed on this server' >&2; exit 127; fi",
      `if [ ! -f ${shellQuote(sqlitePath)} ]; then echo 'SQLite file not found on this server' >&2; exit 126; fi`,
      `if command -v timeout >/dev/null 2>&1; then timeout ${QUERY_TIMEOUT_MS / 1000} ${invocation}; else ${invocation}; fi`,
    ].join("\n");
    let result;
    try {
      result = await deps.pool.exec(deps.server, script, {
        timeoutMs: QUERY_TIMEOUT_MS + 5000,
        maxStdoutBytes: SQLITE_MAX_STDOUT_BYTES,
      });
    } catch (err) {
      throw new DbHttpError(502, scrubDbError(err, null));
    }
    if (result.exitCode === 124) {
      throw new DbHttpError(502, `Query timed out after ${QUERY_TIMEOUT_MS / 1000} seconds`);
    }
    if (result.exitCode !== 0) {
      const detail =
        result.stderr.trim().split("\n").filter(Boolean).pop() ??
        `sqlite3 exited with code ${result.exitCode}`;
      throw new DbHttpError(502, detail);
    }
    return parseJsonArrays(result.stdout);
  }

  async function columnsOf(_database: string, table: string): Promise<ColumnInfo[]> {
    const ref = parseTableRef("sqlite", table);
    const arrays = await runSql(
      `PRAGMA table_xinfo('${ref.table.replace(/'/g, "''")}');`,
      true,
    );
    const rows = arrays[0] ?? [];
    return rows
      .filter((row) => Number(row.hidden ?? 0) !== 1)
      .map((row) => ({
        name: String(row.name),
        type: String(row.type || "—"),
        nullable: Number(row.notnull ?? 0) === 0 && Number(row.pk ?? 0) === 0,
        key: Number(row.pk ?? 0) > 0 ? "PK" : null,
      }));
  }

  return {
    engine: "sqlite",
    async test() {
      // Touching sqlite_master forces SQLite to read the file header, so a
      // non-database file fails here instead of on first browse.
      await runSql("SELECT count(*) AS c FROM sqlite_master;", true);
    },
    async listDatabases() {
      return [sqlitePath.split("/").pop() || "main"];
    },
    async listTables() {
      const arrays = await runSql(
        "SELECT name, type FROM sqlite_master " +
          "WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name;",
        true,
      );
      return (arrays[0] ?? []).map((row) => ({
        name: String(row.name),
        type: String(row.type),
      }));
    },
    listColumns: columnsOf,
    async tableRows(_database, table, options) {
      const columns = await columnsOf(_database, table);
      const qualified = qualifiedTable("sqlite", _database, table);
      let order = "";
      if (options.sortColumn) {
        if (!columns.some((c) => c.name === options.sortColumn)) {
          throw new DbHttpError(400, `Unknown sort column: ${options.sortColumn}`);
        }
        order = ` ORDER BY ${quoteIdentifier("sqlite", options.sortColumn)} ${options.sortDir === "desc" ? "DESC" : "ASC"}`;
      }
      const offset = (options.page - 1) * options.pageSize;
      const arrays = await runSql(
        `SELECT COUNT(*) AS c FROM ${qualified}; ` +
          `SELECT * FROM ${qualified}${order} LIMIT ${options.pageSize} OFFSET ${offset};`,
        true,
      );
      const total = Number(arrays[0]?.[0]?.c ?? 0);
      const objects = arrays[1] ?? [];
      const columnNames = columns.map((c) => c.name);
      return {
        columns: columnNames,
        rows: objects.map((obj) =>
          columnNames.map((name) => normalizeValue(obj[name] ?? null)),
        ),
        total,
        page: options.page,
        pageSize: options.pageSize,
      };
    },
    async query(input) {
      const sql = input.sql ?? "";
      const info = classifyStatement(sql, "sqlite");
      if (info.readOnly) {
        const limited = limitSelectSql(sql, "sqlite");
        const arrays = await runSql(limited ?? sql, true);
        const objects = arrays[0] ?? [];
        const columns = objects.length > 0 ? Object.keys(objects[0]) : [];
        return {
          columns,
          rows: objects
            .slice(0, QUERY_ROW_LIMIT)
            .map((obj) => columns.map((name) => normalizeValue(obj[name] ?? null))),
          rowCount: Math.min(objects.length, QUERY_ROW_LIMIT),
          affectedRows: null,
          truncated: objects.length > QUERY_ROW_LIMIT,
        };
      }
      // changes() in the same invocation reports affected rows for writes;
      // the marker column name keeps it apart from user output.
      const trimmed = sql.trim().replace(/;+\s*$/, "");
      const arrays = await runSql(
        `${trimmed}; SELECT changes() AS __fleetdeck_changes;`,
        false,
      );
      const meta = arrays[arrays.length - 1]?.[0];
      const affected =
        meta && "__fleetdeck_changes" in meta
          ? Number(meta.__fleetdeck_changes)
          : null;
      return {
        columns: [],
        rows: [],
        rowCount: 0,
        affectedRows: affected,
        truncated: false,
      };
    },
    async close() {
      // No persistent connection: each operation is its own CLI run.
    },
  };
}

// ---------------------------------------------------------------------------
// MongoDB

function mongoDocumentToJson(doc: Record<string, unknown>): Record<string, unknown> {
  // BSON types (ObjectId, Date, Long, Decimal128) serialize through toJSON;
  // a round trip gives the plain JSON the UI renders.
  return JSON.parse(JSON.stringify(doc)) as Record<string, unknown>;
}

function bsonTypeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (value instanceof Date) return "date";
  const ctor = (value as { constructor?: { name?: string } })?.constructor?.name;
  if (ctor && ctor !== "Object") return ctor;
  return typeof value;
}

async function openMongoSession(deps: DbSessionDeps): Promise<DbSession> {
  const { connection, secret } = deps;
  const { MongoClient } = await import("mongodb");
  let tunnel: Tunnel | null = null;
  let uri: string;
  if (connection.connectionString) {
    if (!secret) {
      throw new DbHttpError(400, "This connection has no connection string stored");
    }
    uri = secret;
  } else {
    tunnel = await openTunnel(
      deps.pool,
      deps.server,
      connection.host ?? "127.0.0.1",
      connection.port ?? 27017,
    );
    const auth =
      connection.username && secret
        ? `${encodeURIComponent(connection.username)}:${encodeURIComponent(secret)}@`
        : connection.username
          ? `${encodeURIComponent(connection.username)}@`
          : "";
    const dbPart = connection.database
      ? `/${encodeURIComponent(connection.database)}`
      : "";
    uri =
      `mongodb://${auth}127.0.0.1:${tunnel.port}${dbPart}` +
      `?directConnection=true&authSource=admin`;
  }

  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: CONNECT_TIMEOUT_MS,
    connectTimeoutMS: CONNECT_TIMEOUT_MS,
    maxPoolSize: 2,
    minPoolSize: 0,
  });
  try {
    await client.connect();
  } catch (err) {
    await client.close().catch(() => undefined);
    tunnel?.close();
    throw new DbHttpError(502, scrubDbError(err, secret));
  }

  const defaultDatabase = deps.database ?? connection.database;
  function dbFor(database?: string) {
    const name = database ?? defaultDatabase;
    if (!name) {
      throw new DbHttpError(
        400,
        "No database selected; set an initial database on the connection or pick one while browsing",
      );
    }
    return client.db(validateMongoName(name, "Database"));
  }

  return {
    engine: "mongodb",
    async test() {
      await wrapDriverError(secret, async () => {
        await client.db(defaultDatabase ?? "admin").command({ ping: 1 });
      });
    },
    async listDatabases() {
      try {
        const result = await client.db("admin").admin().listDatabases();
        return result.databases.map((db) => db.name).sort();
      } catch (err) {
        // A restricted user may not list databases; the configured one is
        // still browsable.
        if (defaultDatabase) return [defaultDatabase];
        throw new DbHttpError(502, scrubDbError(err, secret));
      }
    },
    async listTables(database) {
      return wrapDriverError(secret, async () => {
        const collections = await dbFor(database).listCollections().toArray();
        return collections
          .map((c) => ({ name: c.name, type: c.type ?? "collection" }))
          .sort((a, b) => a.name.localeCompare(b.name));
      });
    },
    async listColumns(database, table) {
      return wrapDriverError(secret, async () => {
        const collection = dbFor(database).collection(
          validateMongoName(table, "Collection"),
        );
        const sample = await collection.findOne({});
        if (!sample) return [];
        return Object.entries(sample).map(([name, value]) => ({
          name,
          type: bsonTypeName(value),
          nullable: null,
          key: name === "_id" ? "PK" : null,
        }));
      });
    },
    async tableRows(database, table, options) {
      return wrapDriverError(secret, async () => {
        const collection = dbFor(database).collection(
          validateMongoName(table, "Collection"),
        );
        const filter = options.filter ?? {};
        const total = await collection.countDocuments(filter);
        const docs = await collection
          .find(filter)
          .skip((options.page - 1) * options.pageSize)
          .limit(options.pageSize)
          .toArray();
        return {
          columns: [],
          rows: [],
          documents: docs.map((doc) =>
            mongoDocumentToJson(doc as Record<string, unknown>),
          ),
          total,
          page: options.page,
          pageSize: options.pageSize,
        };
      });
    },
    async query(input) {
      return wrapDriverError(secret, async () => {
        const collection = dbFor(deps.database ?? undefined).collection(
          validateMongoName(input.collection, "Collection"),
        );
        const filter = input.filter ?? {};
        switch (input.operation) {
          case "find": {
            const docs = await collection
              .find(filter)
              .limit(QUERY_ROW_LIMIT + 1)
              .toArray();
            return {
              columns: [],
              rows: [],
              documents: docs
                .slice(0, QUERY_ROW_LIMIT)
                .map((doc) => mongoDocumentToJson(doc as Record<string, unknown>)),
              rowCount: Math.min(docs.length, QUERY_ROW_LIMIT),
              affectedRows: null,
              truncated: docs.length > QUERY_ROW_LIMIT,
            };
          }
          case "count": {
            const count = await collection.countDocuments(filter);
            return {
              columns: ["count"],
              rows: [[count]],
              rowCount: 1,
              affectedRows: null,
              truncated: false,
            };
          }
          case "updateMany": {
            const update = input.update ?? {};
            if (Object.keys(update).length === 0) {
              throw new DbHttpError(400, "Update document is required for updateMany");
            }
            const result = await collection.updateMany(filter, update);
            return {
              columns: [],
              rows: [],
              rowCount: 0,
              affectedRows: result.modifiedCount,
              truncated: false,
            };
          }
          case "deleteMany": {
            const result = await collection.deleteMany(filter);
            return {
              columns: [],
              rows: [],
              rowCount: 0,
              affectedRows: result.deletedCount,
              truncated: false,
            };
          }
          default:
            throw new DbHttpError(
              400,
              "Operation must be find, count, updateMany, or deleteMany",
            );
        }
      });
    },
    async close() {
      await client.close().catch(() => undefined);
      tunnel?.close();
    },
  };
}
