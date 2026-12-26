# Databases

[Back to the README](../README.md)

Each server has a Databases tab for MySQL/MariaDB, PostgreSQL, SQLite, and
MongoDB. Save a connection per database, then browse databases, tables or
collections, column structure, and rows (50 per page, sortable), or run a
query in the built-in editor.

How connections reach the database:

- **Host and port** (MySQL, PostgreSQL, MongoDB): Servup forwards through
  the server's SSH connection to the host and port as seen from that server,
  usually `127.0.0.1`. The database port does not need to be open to the
  outside, and nothing is installed on the managed machine. A database that
  only exists inside a Docker network is not reachable this way unless its
  port is published to the host.
- **SQLite**: give the absolute path of the database file on the server.
  Servup runs the `sqlite3` CLI there over SSH (needs sqlite3 3.33 or
  newer for JSON output); if the CLI or the file is missing, the tab says so.
- **MongoDB connection string**: used directly from Servup, for hosted
  databases such as Atlas that the managed server cannot reach itself.

Safety defaults, because this tab makes the panel a sensitive access point:

- Connections are **read-only by default**. The query editor then only runs
  reads (`SELECT`, `SHOW`, `DESCRIBE`, `EXPLAIN`, MongoDB `find`/`count`);
  writes, multi-statement input, and writes hidden in comments, string
  literals, or CTEs are refused before anything reaches the database.
  SQLite additionally opens the file with `-readonly`, and MySQL/PostgreSQL
  sessions are set read-only at the server where supported.
- Turning read-only off is per connection and shows a warning. Even then,
  `DROP`, `TRUNCATE`, and `DELETE`/`UPDATE` without a `WHERE` clause (or
  MongoDB `deleteMany`/`updateMany` with an empty filter) need explicit
  confirmation before they run.
- Queries are capped at 500 result rows and a 10 second timeout. One
  statement at a time.
- Passwords and connection strings are encrypted with the same master key
  as SSH credentials, are never shown again after saving, and never appear
  in API responses, error messages, or the audit log. Query audit entries
  record the statement type, row count, and duration — never the SQL text.
- Use a database user with limited rights instead of root where you can.
  Anyone who can log in to Servup can use every saved connection, so the
  read-only default and a limited database user are the real guardrails.
