import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api, ApiError } from '../api';
import { FormPage, useDirtySnapshot, useFormPageGuard } from '../components/formpage';
import { PlusIcon, RefreshIcon } from '../components/icons';
import { KebabMenu } from '../components/menu';
import { DbConnectionsSkeleton, ListSkeleton, TableSkeleton } from '../components/skeleton';
import { ConfirmDialog, EmptyState, ErrorState } from '../components/ui';
import { errorMessage } from '../format';
import type {
  DbColumn,
  DbConnection,
  DbConnectionDraft,
  DbEngine,
  DbQueryInput,
  DbQueryResult,
  DbRows,
  DbTable,
} from '../types';

const ENGINE_LABELS: Record<DbEngine, string> = {
  mysql: 'MySQL / MariaDB',
  postgres: 'PostgreSQL',
  sqlite: 'SQLite',
  mongodb: 'MongoDB',
};

const ENGINE_DEFAULT_PORTS: Record<string, number> = {
  mysql: 3306,
  postgres: 5432,
  mongodb: 27017,
};

function endpointSummary(connection: DbConnection): string {
  if (connection.engine === 'sqlite') return connection.sqlitePath ?? '';
  if (connection.connectionString) return 'Connection string (direct)';
  const auth = connection.username ? `${connection.username}@` : '';
  const db = connection.database ? `/${connection.database}` : '';
  return `${auth}${connection.host ?? '127.0.0.1'}:${connection.port ?? ''}${db}`;
}

export function Databases({ serverId }: { serverId: string }) {
  const [connections, setConnections] = useState<DbConnection[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [formTarget, setFormTarget] = useState<{ connection: DbConnection | null } | null>(
    null,
  );
  const [deleteTarget, setDeleteTarget] = useState<DbConnection | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.dbConnections(serverId);
      setConnections(result.connections);
      setLoadError(null);
      setSelectedId((current) =>
        current && result.connections.some((c) => c.id === current)
          ? current
          : (result.connections[0]?.id ?? null),
      );
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleTest(connection: DbConnection) {
    setTestingId(connection.id);
    setNotice(null);
    try {
      const result = await api.testDbConnection(serverId, {
        id: connection.id,
        name: connection.name,
        engine: connection.engine,
        host: connection.host ?? '',
        port: connection.port ?? ENGINE_DEFAULT_PORTS[connection.engine] ?? 0,
        username: connection.username ?? '',
        database: connection.database ?? '',
        sqlitePath: connection.sqlitePath ?? '',
        connectionString: connection.connectionString,
        secret: '',
        readOnly: connection.readOnly,
      });
      setNotice({
        ok: true,
        text: `Connection "${connection.name}" OK in ${result.latencyMs} ms.`,
      });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setTestingId(null);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await api.deleteDbConnection(serverId, deleteTarget.id);
      setNotice({ ok: true, text: `Deleted connection "${deleteTarget.name}".` });
      setDeleteTarget(null);
      await load();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setDeleteBusy(false);
    }
  }

  if (connections === null && !loadError) {
    return <DbConnectionsSkeleton />;
  }
  if (loadError && connections === null) {
    return <ErrorState message={loadError} onRetry={() => void load()} />;
  }
  if (!connections) return null;

  const selected = connections.find((c) => c.id === selectedId) ?? null;

  if (formTarget) {
    return (
      <DbConnectionForm
        serverId={serverId}
        connection={formTarget.connection}
        onClose={() => setFormTarget(null)}
        onSaved={() => {
          setFormTarget(null);
          void load();
        }}
      />
    );
  }

  return (
    <div className="view-enter">
      <div className="toolbar">
        <p className="toolbar-summary">
          {connections.length} saved connection{connections.length === 1 ? '' : 's'}
        </p>
        <div className="toolbar-actions">
          <button type="button" className="btn" onClick={() => void load()}>
            <RefreshIcon />
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setFormTarget({ connection: null })}
          >
            <PlusIcon />
            Add connection
          </button>
        </div>
      </div>

      {notice ? (
        <p className={notice.ok ? 'notice notice-ok' : 'notice notice-error'} role="status">
          {notice.text}
        </p>
      ) : null}
      {loadError ? (
        <p className="notice notice-error" role="alert">
          Refresh failed: {loadError}
        </p>
      ) : null}

      {connections.length === 0 ? (
        <EmptyState title="No database connections yet">
          <p>
            Add a MySQL, PostgreSQL, SQLite, or MongoDB connection to browse tables
            and run queries. Host and port connections go through this server's SSH
            connection, so the database port stays closed to the outside.
          </p>
        </EmptyState>
      ) : (
        <div className="db-connection-list">
          {connections.map((connection) => (
            <div
              key={connection.id}
              className={`db-connection${connection.id === selectedId ? ' db-connection-active' : ''}`}
            >
              <div className="db-connection-main">
                <span className="db-connection-name">{connection.name}</span>
                <span className="cell-sub">
                  {ENGINE_LABELS[connection.engine]} ·{' '}
                  <span className="mono">{endpointSummary(connection)}</span>
                </span>
              </div>
              <span
                className={`badge ${connection.readOnly ? 'badge-online' : 'badge-offline'}`}
              >
                {connection.readOnly ? 'Read-only' : 'Read-write'}
              </span>
              <div className="row-actions">
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => setSelectedId(connection.id)}
                  disabled={connection.id === selectedId}
                >
                  Open
                </button>
                <KebabMenu
                  label={`Actions for connection ${connection.name}`}
                  items={[
                    {
                      label: testingId === connection.id ? 'Testing…' : 'Test',
                      disabled: testingId !== null,
                      onSelect: () => void handleTest(connection),
                    },
                    {
                      label: 'Edit',
                      onSelect: () => setFormTarget({ connection }),
                    },
                    {
                      label: 'Delete',
                      danger: true,
                      onSelect: () => setDeleteTarget(connection),
                    },
                  ]}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {selected ? (
        <DbBrowser key={selected.id} serverId={serverId} connection={selected} />
      ) : null}

      {deleteTarget ? (
        <ConfirmDialog
          title={`Delete connection "${deleteTarget.name}"?`}
          body="The saved connection and its stored credential are removed from Servup. The database itself is not touched."
          confirmLabel="Delete connection"
          busy={deleteBusy}
          onConfirm={() => void handleDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Connection form

interface DbConnectionFormProps {
  serverId: string;
  connection: DbConnection | null;
  onClose: () => void;
  onSaved: () => void;
}

function DbConnectionForm({ serverId, connection, onClose, onSaved }: DbConnectionFormProps) {
  const editing = connection !== null;
  const [name, setName] = useState(connection?.name ?? '');
  const [engine, setEngine] = useState<DbEngine>(connection?.engine ?? 'mysql');
  const [host, setHost] = useState(connection?.host ?? '127.0.0.1');
  const [port, setPort] = useState(
    String(connection?.port ?? ENGINE_DEFAULT_PORTS[connection?.engine ?? 'mysql']),
  );
  const [username, setUsername] = useState(connection?.username ?? '');
  const [database, setDatabase] = useState(connection?.database ?? '');
  const [sqlitePath, setSqlitePath] = useState(connection?.sqlitePath ?? '');
  const [connectionString, setConnectionString] = useState(
    connection?.connectionString ?? false,
  );
  const [secret, setSecret] = useState('');
  const [readOnly, setReadOnly] = useState(connection?.readOnly ?? true);
  const [error, setError] = useState<string | null>(null);
  const [testNote, setTestNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  function changeEngine(next: DbEngine) {
    setEngine(next);
    if (ENGINE_DEFAULT_PORTS[next]) setPort(String(ENGINE_DEFAULT_PORTS[next]));
    if (next !== 'mongodb') setConnectionString(false);
  }

  function readDraft(): DbConnectionDraft | null {
    const fail = (message: string): null => {
      setError(message);
      return null;
    };
    if (!name.trim()) return fail('Name is required.');
    const portNumber = Number(port);
    if (engine !== 'sqlite' && !connectionString) {
      if (!host.trim()) return fail('Host is required.');
      if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
        return fail('Port must be a number between 1 and 65535.');
      }
      if (engine !== 'mongodb' && !username.trim()) return fail('Username is required.');
    }
    if (engine === 'sqlite' && !sqlitePath.trim().startsWith('/')) {
      return fail('SQLite path must be an absolute path on the server.');
    }
    if (connectionString && !secret && !(editing && connection.connectionString)) {
      return fail('Connection string is required.');
    }
    setError(null);
    return {
      name: name.trim(),
      engine,
      host: host.trim(),
      port: portNumber || ENGINE_DEFAULT_PORTS[engine] || 0,
      username: username.trim(),
      database: database.trim(),
      sqlitePath: sqlitePath.trim(),
      connectionString,
      secret,
      readOnly,
    };
  }

  async function handleTest() {
    const draft = readDraft();
    if (!draft) return;
    setTesting(true);
    setTestNote(null);
    try {
      const result = await api.testDbConnection(serverId, {
        ...(editing ? { id: connection.id } : {}),
        ...draft,
      });
      setTestNote({ ok: true, text: `Connection OK in ${result.latencyMs} ms.` });
    } catch (err) {
      setTestNote({ ok: false, text: errorMessage(err) });
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const draft = readDraft();
    if (!draft) return;
    setSaving(true);
    try {
      if (editing) {
        await api.updateDbConnection(serverId, connection.id, draft);
      } else {
        await api.createDbConnection(serverId, draft);
      }
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  const busy = saving || testing;
  const hostMode = engine !== 'sqlite' && !connectionString;
  const dirty = useDirtySnapshot(
    JSON.stringify({
      name,
      engine,
      host,
      port,
      username,
      database,
      sqlitePath,
      connectionString,
      secret,
      readOnly,
    }),
  );
  const guard = useFormPageGuard({ dirty, busy, onClose });

  return (
    <FormPage
      title={editing ? 'Edit database connection' : 'Add database connection'}
      backLabel="Back to databases"
      onBack={guard.requestClose}
    >
        <form onSubmit={handleSubmit} noValidate>
          <div className="form-page-card">
          <label className="field">
            <span>Name</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="app-db"
              autoComplete="off"
              autoFocus
            />
          </label>
          <label className="field">
            <span>Engine</span>
            <select
              value={engine}
              onChange={(event) => changeEngine(event.target.value as DbEngine)}
            >
              {(Object.keys(ENGINE_LABELS) as DbEngine[]).map((value) => (
                <option key={value} value={value}>
                  {ENGINE_LABELS[value]}
                </option>
              ))}
            </select>
          </label>

          {engine === 'sqlite' ? (
            <label className="field">
              <span>Database file path</span>
              <input
                value={sqlitePath}
                onChange={(event) => setSqlitePath(event.target.value)}
                placeholder="/root/app/app.db"
                autoComplete="off"
                spellCheck={false}
              />
              <small className="field-hint">
                Absolute path on the server. Reading it needs the sqlite3 CLI
                installed there; Servup runs it over SSH.
              </small>
            </label>
          ) : null}

          {engine === 'mongodb' ? (
            <fieldset className="field">
              <legend>Connect via</legend>
              <div className="radio-row">
                <label className="radio-option">
                  <input
                    type="radio"
                    name="mongoMode"
                    checked={!connectionString}
                    onChange={() => setConnectionString(false)}
                  />
                  Host and port through SSH
                </label>
                <label className="radio-option">
                  <input
                    type="radio"
                    name="mongoMode"
                    checked={connectionString}
                    onChange={() => setConnectionString(true)}
                  />
                  Connection string (direct)
                </label>
              </div>
            </fieldset>
          ) : null}

          {connectionString ? (
            <label className="field">
              <span>Connection string</span>
              <input
                type="password"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
                placeholder="mongodb+srv://user:password@cluster.example.net"
                autoComplete="new-password"
                spellCheck={false}
              />
              <small className="field-hint">
                {editing && connection.connectionString
                  ? 'Leave empty to keep the stored connection string. '
                  : ''}
                Used directly from Servup, for example MongoDB Atlas. It is
                stored encrypted and never shown again.
              </small>
            </label>
          ) : null}

          {hostMode ? (
            <>
              <div className="field-row">
                <label className="field field-grow">
                  <span>Host on the server</span>
                  <input
                    value={host}
                    onChange={(event) => setHost(event.target.value)}
                    placeholder="127.0.0.1"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <label className="field field-port">
                  <span>Port</span>
                  <input
                    value={port}
                    onChange={(event) => setPort(event.target.value)}
                    inputMode="numeric"
                    autoComplete="off"
                  />
                </label>
              </div>
              <div className="field-row">
                <label className="field field-grow">
                  <span>Username{engine === 'mongodb' ? ' (optional)' : ''}</span>
                  <input
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <label className="field field-grow">
                  <span>Password</span>
                  <input
                    type="password"
                    value={secret}
                    onChange={(event) => setSecret(event.target.value)}
                    autoComplete="new-password"
                  />
                </label>
              </div>
              <small className="field-hint db-form-hint">
                Reached through this server's SSH connection, so the database
                port does not need to be open to the outside.
                {editing ? ' Leave the password empty to keep the stored one.' : ''}
                {' '}Prefer a database user with limited rights over root.
              </small>
            </>
          ) : null}

          {engine !== 'sqlite' ? (
            <label className="field">
              <span>Initial database (optional)</span>
              <input
                value={database}
                onChange={(event) => setDatabase(event.target.value)}
                placeholder={engine === 'postgres' ? 'postgres' : 'app'}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          ) : null}

          <div className="field">
            <label className="alert-rule-toggle">
              <input
                type="checkbox"
                checked={readOnly}
                onChange={(event) => setReadOnly(event.target.checked)}
              />
              Read-only connection
            </label>
            {readOnly ? (
              <small className="field-hint">
                The query editor only allows reads (SELECT, SHOW, EXPLAIN, find,
                count). Recommended.
              </small>
            ) : (
              <p className="db-warning-text" role="alert">
                Writes are allowed from the query editor on this connection.
                Destructive statements still ask for confirmation, but anything
                else runs immediately.
              </p>
            )}
          </div>

          {testNote ? (
            <p
              className={testNote.ok ? 'form-note form-note-ok' : 'form-note form-note-error'}
              role="status"
            >
              {testNote.text}
            </p>
          ) : null}
          {error ? (
            <p className="form-note form-note-error" role="alert">
              {error}
            </p>
          ) : null}
          </div>

          <div className="form-page-actions form-page-actions-split">
            <button type="button" className="btn" onClick={handleTest} disabled={busy}>
              {testing ? 'Testing…' : 'Test connection'}
            </button>
            <div className="form-page-actions-right">
              <button type="button" className="btn" onClick={guard.requestClose} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {saving ? 'Saving…' : editing ? 'Save changes' : 'Add connection'}
              </button>
            </div>
          </div>
        </form>
      {guard.discardDialog}
    </FormPage>
  );
}

// ---------------------------------------------------------------------------
// Browse + query for one selected connection

function DbBrowser({
  serverId,
  connection,
}: {
  serverId: string;
  connection: DbConnection;
}) {
  const isMongo = connection.engine === 'mongodb';
  const [databases, setDatabases] = useState<string[] | null>(null);
  const [database, setDatabase] = useState<string | null>(connection.database);
  const [tables, setTables] = useState<DbTable[] | null>(null);
  const [table, setTable] = useState<string | null>(null);
  const [columns, setColumns] = useState<DbColumn[] | null>(null);
  const [rows, setRows] = useState<DbRows | null>(null);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ column: string; dir: 'asc' | 'desc' } | null>(null);
  const [mongoFilter, setMongoFilter] = useState('');
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [browseBusy, setBrowseBusy] = useState(false);

  const [sql, setSql] = useState('');
  const [operation, setOperation] = useState('find');
  const [queryCollection, setQueryCollection] = useState('');
  const [queryFilter, setQueryFilter] = useState('{}');
  const [queryUpdate, setQueryUpdate] = useState('{\n  "$set": {}\n}');
  const [queryResult, setQueryResult] = useState<DbQueryResult | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [queryBusy, setQueryBusy] = useState(false);
  const [confirmInput, setConfirmInput] = useState<DbQueryInput | null>(null);
  const [confirmText, setConfirmText] = useState('');

  const loadTables = useCallback(
    async (db: string | null) => {
      setBrowseBusy(true);
      try {
        const result = await api.dbTables(serverId, connection.id, db);
        setTables(result.tables);
        setBrowseError(null);
      } catch (err) {
        setTables(null);
        setBrowseError(errorMessage(err));
      } finally {
        setBrowseBusy(false);
      }
    },
    [serverId, connection.id],
  );

  const loadRows = useCallback(
    async (
      db: string | null,
      tableName: string,
      nextPage: number,
      nextSort: { column: string; dir: 'asc' | 'desc' } | null,
      filterText: string,
    ) => {
      setBrowseBusy(true);
      try {
        const [columnsResult, rowsResult] = await Promise.all([
          api.dbColumns(serverId, connection.id, db, tableName),
          api.dbRows(serverId, connection.id, {
            database: db,
            table: tableName,
            page: nextPage,
            sort: nextSort?.column ?? null,
            dir: nextSort?.dir ?? 'asc',
            filter: filterText || undefined,
          }),
        ]);
        setColumns(columnsResult.columns);
        setRows(rowsResult);
        setBrowseError(null);
      } catch (err) {
        setBrowseError(errorMessage(err));
      } finally {
        setBrowseBusy(false);
      }
    },
    [serverId, connection.id],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result = await api.dbSchemas(serverId, connection.id);
        if (cancelled) return;
        setDatabases(result.databases);
        const current = result.current;
        setDatabase(current);
        await loadTables(current);
      } catch (err) {
        if (!cancelled) setBrowseError(errorMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [serverId, connection.id, loadTables]);

  function handleDatabaseChange(next: string) {
    setDatabase(next || null);
    setTable(null);
    setColumns(null);
    setRows(null);
    setPage(1);
    setSort(null);
    void loadTables(next || null);
  }

  function handleTableSelect(name: string) {
    setTable(name);
    setPage(1);
    setSort(null);
    if (isMongo) setQueryCollection(name);
    void loadRows(database, name, 1, null, mongoFilter);
  }

  function handleSort(column: string) {
    if (!table) return;
    const next =
      sort?.column === column
        ? { column, dir: sort.dir === 'asc' ? ('desc' as const) : ('asc' as const) }
        : { column, dir: 'asc' as const };
    setSort(next);
    void loadRows(database, table, page, next, mongoFilter);
  }

  function handlePage(nextPage: number) {
    if (!table) return;
    setPage(nextPage);
    void loadRows(database, table, nextPage, sort, mongoFilter);
  }

  function applyMongoFilter() {
    if (!table) return;
    if (mongoFilter.trim()) {
      try {
        JSON.parse(mongoFilter);
      } catch {
        setBrowseError('Filter must be valid JSON, for example {"status": "paid"}');
        return;
      }
    }
    setPage(1);
    void loadRows(database, table, 1, sort, mongoFilter);
  }

  async function runQuery(input: DbQueryInput) {
    setQueryBusy(true);
    setQueryError(null);
    try {
      const result = await api.dbQuery(serverId, connection.id, input);
      setQueryResult(result);
      setConfirmInput(null);
      // A write may have changed what the browse pane shows.
      if (result.affectedRows !== null) {
        void loadTables(database);
        if (table) void loadRows(database, table, page, sort, mongoFilter);
      }
    } catch (err) {
      if (err instanceof ApiError && err.needsConfirm) {
        setConfirmText(err.message);
        setConfirmInput(input);
      } else {
        setQueryResult(null);
        setQueryError(errorMessage(err));
      }
    } finally {
      setQueryBusy(false);
    }
  }

  function handleRunQuery() {
    if (isMongo) {
      let filter: Record<string, unknown>;
      let update: Record<string, unknown> | undefined;
      try {
        filter = JSON.parse(queryFilter || '{}') as Record<string, unknown>;
        if (operation === 'updateMany') {
          update = JSON.parse(queryUpdate || '{}') as Record<string, unknown>;
        }
      } catch {
        setQueryError('Filter and update must be valid JSON objects.');
        return;
      }
      void runQuery({
        database: database ?? undefined,
        collection: queryCollection.trim(),
        operation,
        filter,
        update,
      });
      return;
    }
    void runQuery({ database: database ?? undefined, sql });
  }

  const totalPages = rows ? Math.max(1, Math.ceil(rows.total / rows.pageSize)) : 1;

  return (
    <section className="db-browser" aria-label={`Database browser for ${connection.name}`}>
      <div className="toolbar">
        <p className="toolbar-summary">
          {connection.name} · {ENGINE_LABELS[connection.engine]}
          {connection.readOnly ? ' · read-only' : ' · read-write'}
        </p>
        {databases && databases.length > 1 ? (
          <div className="toolbar-actions">
            <label className="db-database-picker">
              <span>Database</span>
              <select
                value={database ?? ''}
                onChange={(event) => handleDatabaseChange(event.target.value)}
              >
                {databases.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
      </div>

      {browseError ? (
        <p className="notice notice-error" role="alert">
          {browseError}
        </p>
      ) : null}

      <div className="db-layout">
        <div className="db-table-list" aria-label={isMongo ? 'Collections' : 'Tables'}>
          <h3 className="section-title">{isMongo ? 'Collections' : 'Tables'}</h3>
          {tables === null ? (
            browseBusy ? (
              <ListSkeleton label="Loading tables…" rows={6} />
            ) : (
              <EmptyState title="Could not load" />
            )
          ) : tables.length === 0 ? (
            <EmptyState title={isMongo ? 'No collections' : 'No tables'} />
          ) : (
            <ul>
              {tables.map((entry) => (
                <li key={entry.name}>
                  <button
                    type="button"
                    className={`db-table-item${entry.name === table ? ' db-table-item-active' : ''}`}
                    onClick={() => handleTableSelect(entry.name)}
                  >
                    <span className="mono">{entry.name}</span>
                    {entry.type !== 'table' && entry.type !== 'collection' ? (
                      <span className="cell-sub">{entry.type}</span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="db-table-detail">
          {!table ? (
            <EmptyState
              title={isMongo ? 'Pick a collection' : 'Pick a table'}
            >
              <p>Structure and rows show up here.</p>
            </EmptyState>
          ) : (
            <>
              <h3 className="section-title mono">{table}</h3>
              {columns && columns.length > 0 ? (
                <div className="table-scroll db-columns-scroll">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Column</th>
                        <th>Type</th>
                        <th>Nullable</th>
                        <th>Key</th>
                      </tr>
                    </thead>
                    <tbody>
                      {columns.map((column) => (
                        <tr key={column.name}>
                          <td className="mono cell-title">{column.name}</td>
                          <td className="mono" data-label="Type">
                            {column.type}
                          </td>
                          <td data-label="Nullable">
                            {column.nullable === null ? '—' : column.nullable ? 'yes' : 'no'}
                          </td>
                          <td className="mono" data-label="Key">
                            {column.key ?? '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}

              {isMongo ? (
                <div className="db-filter-row">
                  <label className="field field-grow">
                    <span>Filter (JSON)</span>
                    <input
                      value={mongoFilter}
                      onChange={(event) => setMongoFilter(event.target.value)}
                      placeholder='{"status": "paid"}'
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                  <button type="button" className="btn" onClick={applyMongoFilter}>
                    Apply
                  </button>
                </div>
              ) : null}

              {rows ? (
                <>
                  <p className="toolbar-summary db-rows-summary">
                    {rows.total} row{rows.total === 1 ? '' : 's'} · page {rows.page} of{' '}
                    {totalPages}
                    {browseBusy ? ' · loading…' : ''}
                  </p>
                  {rows.documents ? (
                    <DocumentList documents={rows.documents} />
                  ) : (
                    <ResultGrid
                      columns={rows.columns}
                      rows={rows.rows}
                      sort={sort}
                      onSort={handleSort}
                    />
                  )}
                  <div className="db-pagination">
                    <button
                      type="button"
                      className="btn btn-small"
                      disabled={page <= 1 || browseBusy}
                      onClick={() => handlePage(page - 1)}
                    >
                      Previous
                    </button>
                    <span>
                      Page {page} of {totalPages}
                    </span>
                    <button
                      type="button"
                      className="btn btn-small"
                      disabled={page >= totalPages || browseBusy}
                      onClick={() => handlePage(page + 1)}
                    >
                      Next
                    </button>
                  </div>
                </>
              ) : browseBusy ? (
                <TableSkeleton label="Loading rows…" columns={[70, 60, 80, 55]} rows={6} toolbarActions={0} />
              ) : null}
            </>
          )}
        </div>
      </div>

      <section className="db-query" aria-label="Query editor">
        <h3 className="section-title">Query</h3>
        {connection.readOnly ? (
          <p className="settings-hint">
            This connection is read-only; only reads run here.
          </p>
        ) : null}
        {isMongo ? (
          <>
            <div className="field-row">
              <label className="field field-grow">
                <span>Collection</span>
                <input
                  value={queryCollection}
                  onChange={(event) => setQueryCollection(event.target.value)}
                  placeholder="orders"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="field">
                <span>Operation</span>
                <select
                  value={operation}
                  onChange={(event) => setOperation(event.target.value)}
                >
                  <option value="find">find</option>
                  <option value="count">count</option>
                  <option value="updateMany">updateMany</option>
                  <option value="deleteMany">deleteMany</option>
                </select>
              </label>
            </div>
            <label className="field">
              <span>Filter (JSON)</span>
              <textarea
                value={queryFilter}
                onChange={(event) => setQueryFilter(event.target.value)}
                rows={3}
                spellCheck={false}
              />
            </label>
            {operation === 'updateMany' ? (
              <label className="field">
                <span>Update (JSON)</span>
                <textarea
                  value={queryUpdate}
                  onChange={(event) => setQueryUpdate(event.target.value)}
                  rows={3}
                  spellCheck={false}
                />
              </label>
            ) : null}
          </>
        ) : (
          <label className="field">
            <span>
              SQL{database ? ` · database ${database}` : ''} · one statement, max
              500 rows, 10 second timeout
            </span>
            <textarea
              className="db-query-textarea"
              value={sql}
              onChange={(event) => setSql(event.target.value)}
              rows={6}
              placeholder="SELECT * FROM users ORDER BY id DESC"
              spellCheck={false}
            />
          </label>
        )}
        <div className="toolbar-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={queryBusy}
            onClick={handleRunQuery}
          >
            {queryBusy ? 'Running…' : 'Run query'}
          </button>
        </div>

        {queryError ? (
          <p className="notice notice-error db-query-notice" role="alert">
            {queryError}
          </p>
        ) : null}
        {queryResult ? (
          <div className="db-query-result">
            <p className="toolbar-summary">
              {queryResult.statementType} ·{' '}
              {queryResult.affectedRows !== null
                ? `${queryResult.affectedRows} row${queryResult.affectedRows === 1 ? '' : 's'} affected`
                : `${queryResult.rowCount} row${queryResult.rowCount === 1 ? '' : 's'}`}
              {queryResult.truncated ? ' (truncated at 500)' : ''} ·{' '}
              {queryResult.durationMs} ms
            </p>
            {queryResult.documents ? (
              <DocumentList documents={queryResult.documents} />
            ) : queryResult.columns.length > 0 ? (
              <ResultGrid columns={queryResult.columns} rows={queryResult.rows} />
            ) : null}
          </div>
        ) : null}
      </section>

      {confirmInput ? (
        <ConfirmDialog
          title="Run this destructive statement?"
          body={confirmText}
          confirmLabel="Run it"
          busy={queryBusy}
          onConfirm={() => void runQuery({ ...confirmInput, confirm: true })}
          onCancel={() => setConfirmInput(null)}
        />
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Result rendering

function cellText(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function ResultGrid({
  columns,
  rows,
  sort,
  onSort,
}: {
  columns: string[];
  rows: unknown[][];
  sort?: { column: string; dir: 'asc' | 'desc' } | null;
  onSort?: (column: string) => void;
}) {
  const [fullValue, setFullValue] = useState<{ column: string; text: string } | null>(
    null,
  );
  if (columns.length === 0) return <EmptyState title="No columns returned" />;
  return (
    <>
      <div className="table-scroll table-scroll-x">
        <table className="table">
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column}>
                  {onSort ? (
                    <button
                      type="button"
                      className="db-sort-button"
                      onClick={() => onSort(column)}
                      title={`Sort by ${column}`}
                    >
                      {column}
                      {sort?.column === column ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
                    </button>
                  ) : (
                    column
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {columns.map((column, colIndex) => {
                  const value = row[colIndex];
                  const text = cellText(value);
                  const truncated = text.length > 120;
                  return (
                    <td key={column} className="db-cell mono">
                      {value === null || value === undefined ? (
                        <span className="cell-null">NULL</span>
                      ) : truncated ? (
                        <button
                          type="button"
                          className="db-cell-button"
                          title="Show full value"
                          onClick={() => setFullValue({ column, text })}
                        >
                          {text.slice(0, 120)}…
                        </button>
                      ) : (
                        text
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length === 0 ? <EmptyState title="No rows" /> : null}
      {fullValue ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setFullValue(null)}
        >
          <div
            className="modal modal-editor"
            role="dialog"
            aria-modal="true"
            aria-label={`Full value of ${fullValue.column}`}
            onClick={(event) => event.stopPropagation()}
          >
            <h2 className="editor-title mono">{fullValue.column}</h2>
            <pre className="log-output db-full-value">{fullValue.text}</pre>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setFullValue(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function DocumentList({ documents }: { documents: Record<string, unknown>[] }) {
  if (documents.length === 0) return <EmptyState title="No documents" />;
  return (
    <div>
      {documents.map((doc, index) => (
        <pre key={index} className="log-output db-doc">
          {JSON.stringify(doc, null, 2)}
        </pre>
      ))}
    </div>
  );
}
