package io.github.akb4rezqy.servup

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlin.math.ceil

private val engines = listOf("mysql" to "MySQL / MariaDB", "postgres" to "PostgreSQL", "sqlite" to "SQLite", "mongodb" to "MongoDB")
private val ports = mapOf("mysql" to 3306, "postgres" to 5432, "mongodb" to 27017)
private val pretty = Json { prettyPrint = true }

private fun endpoint(connection: DbConnection): String = when {
    connection.engine == "sqlite" -> connection.sqlitePath ?: ""
    connection.connectionString -> "Connection string (direct)"
    else -> (connection.username?.ifEmpty { null }?.let { "$it@" } ?: "") + "${connection.host ?: "127.0.0.1"}:${connection.port ?: ""}" + (connection.database?.ifEmpty { null }?.let { "/$it" } ?: "")
}

private fun DbConnection.draft() = DbDraft(name, engine, host ?: "", port ?: ports[engine] ?: 0, username ?: "", database ?: "", sqlitePath ?: "", connectionString, "", readOnly, id)

@Composable
fun DatabasesScreen(id: String) {
    val app = LocalApp.current
    val actions = rememberActions()
    val loader = rememberLoader("databases:$id") { app.api.get<DbConnections>("servers", id, "databases") }
    Page("Databases", serverName(id), actions = { IconButton({ app.open(Screen.DbForm(id, null)) }) { Icon(Icons.Outlined.Add, "Add connection") } }) {
        LoadedList(loader) { list ->
            if (list.connections.isEmpty()) item { Empty("No database connections yet", "Add a MySQL, PostgreSQL, SQLite, or MongoDB connection to browse tables and run queries. Connections go through this server's SSH, so the database port stays closed to the outside.") }
            items(list.connections, key = { it.id }) { connection ->
                Panel({ app.open(Screen.DbBrowser(id, connection)) }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f), Arrangement.spacedBy(4.dp)) {
                            Heading(connection.name)
                            Muted(engines.firstOrNull { it.first == connection.engine }?.second ?: connection.engine)
                            MonoText(endpoint(connection))
                            Badge(if (connection.readOnly) "Read-only" else "Read-write", if (connection.readOnly) Tone.Ok else Tone.Warn)
                        }
                        Menu("Actions for ${connection.name}", listOf(
                            MenuItem("Test", enabled = actions.busy == null) {
                                actions.run(connection.id) {
                                    val result = app.api.post<DbDraft, TestResult>("servers", id, "databases", "test", body = connection.draft())
                                    app.notify("${connection.name} OK in ${result.latencyMs} ms.")
                                }
                            },
                            MenuItem("Edit") { app.open(Screen.DbForm(id, connection)) },
                            MenuItem("Delete", danger = true, enabled = actions.busy == null) {
                                app.confirm = Confirm("Delete connection ${connection.name}?", "The saved connection and its stored credential are removed from Servup. The database itself is not touched.", "Delete connection") {
                                    actions.run(connection.id, "${connection.name} deleted.") {
                                        app.api.delete<Ok>("servers", id, "databases", connection.id)
                                        loader.load()
                                    }
                                }
                            },
                        ))
                    }
                }
            }
        }
    }
}

@Composable
fun DbFormScreen(id: String, saved: DbConnection?) {
    val app = LocalApp.current
    val actions = rememberActions()
    var name by remember { mutableStateOf(saved?.name ?: "") }
    var engine by remember { mutableStateOf(saved?.engine ?: "mysql") }
    var host by remember { mutableStateOf(saved?.host ?: "127.0.0.1") }
    var port by remember { mutableStateOf((saved?.port ?: ports[engine] ?: "").toString()) }
    var username by remember { mutableStateOf(saved?.username ?: "") }
    var database by remember { mutableStateOf(saved?.database ?: "") }
    var sqlite by remember { mutableStateOf(saved?.sqlitePath ?: "") }
    var direct by remember { mutableStateOf(saved?.connectionString ?: false) }
    var secret by remember { mutableStateOf("") }
    var readOnly by remember { mutableStateOf(saved?.readOnly ?: true) }
    var error by remember { mutableStateOf<String?>(null) }

    fun act(key: String, block: suspend (DbDraft) -> Unit) {
        val number = port.trim().toIntOrNull()
        val networked = engine != "sqlite" && !direct
        error = when {
            name.isBlank() -> "Name is required."
            networked && host.isBlank() -> "Host is required."
            networked && (number == null || number !in 1..65535) -> "Port must be a number between 1 and 65535."
            networked && engine != "mongodb" && username.isBlank() -> "Username is required."
            engine == "sqlite" && !sqlite.trim().startsWith("/") -> "SQLite path must be an absolute path on the server."
            direct && secret.isEmpty() && saved?.connectionString != true -> "Connection string is required."
            else -> null
        }
        if (error != null) return
        val draft = DbDraft(name.trim(), engine, host.trim(), number ?: ports[engine] ?: 0, username.trim(), database.trim(), sqlite.trim(), direct, secret, readOnly, saved?.id)
        actions.run(key) {
            try {
                block(draft)
            } catch (e: ApiException) {
                error = e.readable()
            }
        }
    }

    Page(if (saved == null) "Add connection" else "Edit ${saved.name}") {
        Form("Save connection", actions.busy == "save", error, {
            act("save") { draft ->
                if (saved == null) app.api.post<DbDraft, Ok>("servers", id, "databases", body = draft)
                else app.api.put<DbDraft, Ok>("servers", id, "databases", saved.id, body = draft)
                app.back()
                app.notify("${draft.name} saved.")
            }
        }) {
            Field("Name", name, { name = it })
            Section("Engine")
            Choice(engines, engine) {
                engine = it
                ports[it]?.let { value -> port = value.toString() }
                if (it != "mongodb") direct = false
            }
            if (engine == "mongodb") Toggle("Use a connection string", "Connects directly from the panel, not through SSH.", direct) { direct = it }
            if (engine == "sqlite") {
                Field("Database file", sqlite, { sqlite = it }, placeholder = "/root/app/data.db", mono = true)
            } else if (direct) {
                Field("Connection string", secret, { secret = it }, hint = if (saved?.hasSecret == true) "Leave empty to keep the stored one." else null, secret = true)
            } else {
                Field("Host", host, { host = it }, hint = "As seen from the server.", mono = true)
                Field("Port", port, { port = it }, number = true)
                Field("Username", username, { username = it }, mono = true)
                Field("Password", secret, { secret = it }, hint = if (saved?.hasSecret == true) "Leave empty to keep the stored one." else null, secret = true)
                Field("Database", database, { database = it }, hint = "Optional", mono = true)
            }
            Toggle("Read-only", "Only reads run; anything that changes data is refused.", readOnly) { readOnly = it }
            OutlinedButton({
                act("test") { draft ->
                    val result = app.api.post<DbDraft, TestResult>("servers", id, "databases", "test", body = draft)
                    app.notify("Connection OK in ${result.latencyMs} ms.")
                }
            }, enabled = actions.busy == null) { Text(if (actions.busy == "test") "Testing…" else "Test connection") }
        }
    }
}

@Composable
fun DbBrowserScreen(id: String, connection: DbConnection) {
    val app = LocalApp.current
    val schemas = rememberLoader("schemas:$id:${connection.id}") { app.api.get<DbSchemas>("servers", id, "databases", connection.id, "schemas") }
    var chosen by rememberSaveable { mutableStateOf<String?>(null) }
    val database = chosen ?: schemas.data?.current ?: connection.database?.ifEmpty { null } ?: schemas.data?.databases?.firstOrNull()
    Page(connection.name, serverName(id), actions = {
        TextButton({ app.open(Screen.DbQuery(id, connection, database)) }) { Text("Query") }
    }) {
        if (schemas.data == null) {
            LoadedList(schemas) { }
        } else {
            val tables = rememberLoader("tables:$id:${connection.id}:$database") {
                app.api.get<DbTables>("servers", id, "databases", connection.id, "tables", query = mapOf("database" to database))
            }
            LoadedList(tables, header = {
                val names = schemas.data?.databases ?: emptyList()
                if (names.size > 1) Dropdown(database ?: "Choose a database", names.map { it to it }) { chosen = it }
            }) { list ->
                if (list.tables.isEmpty()) item { Empty("No tables", "This database has no tables yet.") }
                items(list.tables, key = { it.name }) { table ->
                    Panel({ app.open(Screen.DbTableView(id, connection, database, table.name)) }) {
                        Text(table.name)
                        if (table.type.isNotEmpty()) Muted(table.type)
                    }
                }
            }
        }
    }
}

@Composable
fun DbTableScreen(id: String, connection: DbConnection, database: String?, table: String) {
    val app = LocalApp.current
    val mongo = connection.engine == "mongodb"
    var structure by rememberSaveable { mutableStateOf(false) }
    var page by rememberSaveable { mutableIntStateOf(1) }
    var sort by rememberSaveable { mutableStateOf<String?>(null) }
    var descending by rememberSaveable { mutableStateOf(false) }
    var filter by rememberSaveable { mutableStateOf("") }
    var applied by rememberSaveable { mutableStateOf("") }
    val base = "$id:${connection.id}:$database:$table"
    Page(table, database ?: connection.name) {
        val header: @Composable () -> Unit = { Choice(listOf("rows" to "Rows", "structure" to "Structure"), if (structure) "structure" else "rows") { structure = it == "structure" } }
        if (structure) {
            val loader = rememberLoader("columns:$base") {
                app.api.get<DbColumns>("servers", id, "databases", connection.id, "columns", query = mapOf("table" to table, "database" to database))
            }
            LoadedList(loader, header) { list ->
                items(list.columns) { column ->
                    Panel {
                        Heading(column.name)
                        MonoText(listOfNotNull(column.type, column.key?.ifEmpty { null }, column.nullable?.let { if (it) "nullable" else "not null" }).joinToString(" · "))
                    }
                }
            }
        } else {
            val loader = rememberLoader("rows:$base:$page:$sort:$descending:$applied") {
                app.api.get<DbRows>("servers", id, "databases", connection.id, "rows", query = mapOf(
                    "table" to table, "page" to page.toString(), "pageSize" to "50", "database" to database,
                    "sort" to sort, "dir" to sort?.let { if (descending) "desc" else "asc" }, "filter" to applied.ifEmpty { null },
                ))
            }
            LoadedList(loader, header = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    header()
                    if (mongo) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Field("Filter (JSON)", filter, { filter = it }, placeholder = "{\"status\": \"paid\"}", mono = true, modifier = Modifier.weight(1f))
                        OutlinedButton({ applied = filter.trim(); page = 1 }) { Text("Apply") }
                    }
                }
            }) { rows ->
                val pages = maxOf(1, ceil(rows.total / rows.pageSize).toInt())
                item { Muted("${rows.total.toLong()} rows · page ${rows.page} of $pages" + if (rows.documents == null) " · tap a column to sort, a row to read it" else "") }
                val documents = rows.documents
                if (documents != null) items(documents) { DocumentCard(it) }
                else item {
                    Grid(rows.columns, rows.rows, sort, descending) {
                        if (sort == it) descending = !descending else {
                            sort = it
                            descending = false
                        }
                        page = 1
                    }
                }
                item {
                    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
                        OutlinedButton({ page-- }, enabled = page > 1 && !loader.loading) { Text("Previous") }
                        OutlinedButton({ page++ }, enabled = page < pages && !loader.loading) { Text("Next") }
                    }
                }
            }
        }
    }
}

private fun cell(value: JsonElement): String = when (value) {
    is JsonNull -> "NULL"
    is JsonPrimitive -> value.content
    else -> value.toString()
}

@Composable
private fun Grid(columns: List<String>, rows: List<List<JsonElement>>, sort: String? = null, descending: Boolean = false, onSort: ((String) -> Unit)? = null) {
    var opened by remember { mutableStateOf<List<JsonElement>?>(null) }
    val width = 140.dp
    if (columns.isEmpty()) return
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainerLow, MaterialTheme.shapes.small).horizontalScroll(rememberScrollState())) {
        Row {
            columns.forEach { column ->
                val mark = if (sort == column) (if (descending) " ↓" else " ↑") else ""
                Text(
                    column + mark,
                    Modifier.width(width).then(if (onSort != null) Modifier.clickable { onSort(column) } else Modifier).padding(10.dp),
                    style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, maxLines = 1,
                )
            }
        }
        rows.forEach { row ->
            HorizontalDivider(Modifier.width(width * columns.size))
            Row(Modifier.clickable { opened = row }) {
                row.forEach { MonoText(cell(it), Modifier.width(width).padding(10.dp), maxLines = 1, color = if (it is JsonNull) LocalTones.current.faint else MaterialTheme.colorScheme.onSurface) }
            }
        }
    }
    opened?.let { row ->
        AlertDialog(
            onDismissRequest = { opened = null },
            title = { Text("Row") },
            text = {
                SelectionContainer(Modifier.heightIn(max = 440.dp).verticalScroll(rememberScrollState())) {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        columns.zip(row).forEach { (column, value) ->
                            Column {
                                Muted(column)
                                MonoText(cell(value), color = MaterialTheme.colorScheme.onSurface)
                            }
                        }
                    }
                }
            },
            confirmButton = { TextButton({ opened = null }) { Text("Close") } },
        )
    }
}

@Composable
private fun DocumentCard(document: JsonObject) {
    val text = remember(document) { pretty.encodeToString(JsonObject.serializer(), document) }
    Panel { SelectionContainer { MonoText(text, color = MaterialTheme.colorScheme.onSurface) } }
}

@Composable
fun DbQueryScreen(id: String, connection: DbConnection, database: String?) {
    val app = LocalApp.current
    val actions = rememberActions()
    val mongo = connection.engine == "mongodb"
    var sql by rememberSaveable { mutableStateOf("") }
    var collection by rememberSaveable { mutableStateOf("") }
    var operation by rememberSaveable { mutableStateOf("find") }
    var filter by rememberSaveable { mutableStateOf("{}") }
    var update by rememberSaveable { mutableStateOf("{\"\$set\": {}}") }
    var error by remember { mutableStateOf<String?>(null) }
    var result by remember { mutableStateOf<DbQueryResult?>(null) }

    fun parse(text: String): JsonObject? = runCatching { json.parseToJsonElement(text) as JsonObject }.getOrNull()

    fun execute(input: JsonObject) {
        actions.run("query") {
            error = null
            result = null
            try {
                result = app.api.post<JsonObject, DbQueryResult>("servers", id, "databases", connection.id, "query", body = input)
            } catch (e: ApiException) {
                if (e.needsConfirm) {
                    app.confirm = Confirm("Run this destructive statement?", e.readable() + "\n\n" + if (mongo) "$operation on $collection" else sql.trim(), "Run it") {
                        execute(JsonObject(input + ("confirm" to JsonPrimitive(true))))
                    }
                } else {
                    error = e.readable()
                }
            }
        }
    }

    fun submit() {
        val parsedFilter = parse(filter.ifBlank { "{}" })
        val parsedUpdate = parse(update)
        error = when {
            !mongo -> if (sql.isBlank()) "Enter a statement." else null
            collection.isBlank() -> "Enter a collection."
            parsedFilter == null -> "The filter is not a valid JSON object."
            operation == "updateMany" && parsedUpdate == null -> "The update is not a valid JSON object."
            else -> null
        }
        if (error != null) return
        execute(buildJsonObject {
            if (database != null) put("database", JsonPrimitive(database))
            if (mongo) {
                put("collection", JsonPrimitive(collection.trim()))
                put("operation", JsonPrimitive(operation))
                put("filter", parsedFilter!!)
                if (operation == "updateMany") put("update", parsedUpdate!!)
            } else {
                put("sql", JsonPrimitive(sql))
            }
        })
    }

    Page("Query", database ?: connection.name) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(12.dp)) {
            if (connection.readOnly) Muted("This connection is read-only; only reads run here.")
            if (mongo) {
                Field("Collection", collection, { collection = it }, mono = true)
                Choice(listOf("find", "count", "updateMany", "deleteMany").map { it to it }, operation) { operation = it }
                Field("Filter (JSON)", filter, { filter = it }, mono = true, lines = 3)
                if (operation == "updateMany") Field("Update (JSON)", update, { update = it }, mono = true, lines = 3)
            } else {
                Field("SQL", sql, { sql = it }, hint = "One statement, at most 500 rows, 10 second timeout", placeholder = "SELECT * FROM users ORDER BY id DESC", mono = true, lines = 5)
            }
            Button(::submit, enabled = actions.busy == null) { Text(if (actions.busy != null) "Running…" else "Run query") }
            error?.let { Notice(it, Tone.Bad) }
            result?.let { answer ->
                val count = answer.affectedRows?.let { "${it.toLong()} rows affected" } ?: "${answer.rowCount} rows"
                Muted("${answer.statementType} · $count${if (answer.truncated) " (truncated at 500)" else ""} · ${answer.durationMs.toLong()} ms")
                val documents = answer.documents
                if (documents != null) documents.forEach { DocumentCard(it) } else Grid(answer.columns, answer.rows)
            }
        }
    }
}
