package io.github.akb4rezqy.servup

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.InsertDriveFile
import androidx.compose.material.icons.outlined.CreateNewFolder
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.UploadFile
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import java.io.IOException

private class Transfer(val label: String, val done: Long, val total: Long)

private fun describe(context: Context, uri: Uri): Pair<String, Long> {
    context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { row ->
        if (row.moveToFirst()) return (row.getString(0) ?: "upload") to (if (row.isNull(1)) -1L else row.getLong(1))
    }
    return (uri.lastPathSegment ?: "upload") to -1L
}

@Composable
fun FilesScreen(id: String) {
    val app = LocalApp.current
    val context = LocalContext.current
    val actions = rememberActions()
    // Null is the login user's home; the panel answers with the real path.
    var path by rememberSaveable { mutableStateOf<String?>(null) }
    var trail by rememberSaveable { mutableStateOf(listOf<String?>()) }
    val loader = rememberLoader("files:$id:$path") { app.api.get<FileListing>("servers", id, "files", query = mapOf("path" to path)) }
    var transfer by remember { mutableStateOf<Transfer?>(null) }
    var naming by remember { mutableStateOf<FileEntry?>(null) }
    var creating by remember { mutableStateOf(false) }
    var saving by rememberSaveable { mutableStateOf<String?>(null) }

    fun go(next: String?) {
        trail = trail + listOf(path)
        path = next
    }

    fun back() {
        if (trail.isEmpty()) app.back() else {
            path = trail.last()
            trail = trail.dropLast(1)
        }
    }
    BackHandler(enabled = trail.isNotEmpty(), onBack = ::back)

    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val folder = loader.data?.path
        if (uri != null && folder != null) {
            val (name, size) = describe(context, uri)
            val upload = {
                actions.run("transfer", "$name uploaded.") {
                    try {
                        app.api.upload(id, folder, name, size, { context.contentResolver.openInputStream(uri) ?: throw IOException("The file cannot be read.") }) { done, total ->
                            transfer = Transfer("Uploading $name", done, total)
                        }
                    } finally {
                        transfer = null
                    }
                    loader.reload()
                }
            }
            if (loader.data?.entries?.any { it.name == name } == true) {
                app.confirm = Confirm("Replace $name?", "A file with this name already exists in $folder. Uploading replaces its content.", "Replace") { upload() }
            } else {
                upload()
            }
        }
    }
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val file = saving
        saving = null
        if (uri != null && file != null) {
            val name = file.substringAfterLast('/')
            actions.run("transfer", "$name saved.") {
                try {
                    val target = context.contentResolver.openOutputStream(uri) ?: throw IOException("The file cannot be written.")
                    target.use { app.api.download(id, file, it) { done, total -> transfer = Transfer("Downloading $name", done, total) } }
                } finally {
                    transfer = null
                }
            }
        }
    }

    val free = actions.busy == null
    Page("Files", serverName(id), onBack = ::back, actions = {
        IconButton({ creating = true }, enabled = free && loader.data != null) { Icon(Icons.Outlined.CreateNewFolder, "New folder") }
        IconButton({ pick.launch(arrayOf("*/*")) }, enabled = free && loader.data != null) { Icon(Icons.Outlined.UploadFile, "Upload file") }
    }) {
        LoadedList(loader, header = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                MonoText(loader.data?.path ?: path ?: "~", color = MaterialTheme.colorScheme.onSurface)
                transfer?.let {
                    Muted(it.label + if (it.total > 0) " · ${bytes(it.done.toDouble())} of ${bytes(it.total.toDouble())}" else " · ${bytes(it.done.toDouble())}")
                    if (it.total > 0) LinearProgressIndicator({ (it.done.toFloat() / it.total).coerceIn(0f, 1f) }, Modifier.fillMaxWidth()) else LinearProgressIndicator(Modifier.fillMaxWidth())
                }
            }
        }) { listing ->
            listing.parent?.let { parent -> item(key = "..") { Panel({ go(parent) }) { Text("Up to $parent") } } }
            if (listing.truncated) item { Notice("This folder is too large to show completely.", Tone.Warn) }
            if (listing.entries.isEmpty()) item { Empty("Empty folder", "Upload a file or create a folder with the buttons above.") }
            items(listing.entries, key = { "entry:" + it.name }) { entry ->
                Panel({ if (entry.isDirectory) go(entry.path) else app.open(Screen.FileEditor(id, entry.path)) }) {
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(if (entry.isDirectory) Icons.Outlined.Folder else Icons.AutoMirrored.Outlined.InsertDriveFile, if (entry.isDirectory) "Folder" else "File", tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        Column(Modifier.weight(1f)) {
                            Text(entry.name, maxLines = 2)
                            Muted(listOfNotNull(if (entry.isDirectory) null else bytes(entry.size), dateTime(entry.modifiedAt), entry.permissions).joinToString(" · "))
                        }
                        Menu("Actions for ${entry.name}", listOfNotNull(
                            if (entry.isDirectory) null else MenuItem("Download", enabled = free) {
                                saving = entry.path
                                save.launch(entry.name)
                            },
                            MenuItem("Copy path") {
                                copyText(context, entry.path)
                                app.notify("Path copied.")
                            },
                            MenuItem("Rename", enabled = free) { naming = entry },
                            MenuItem("Delete", danger = true, enabled = free) {
                                app.confirm = Confirm("Delete ${entry.name}?", if (entry.type == "directory") "${entry.path} and everything inside it is deleted from the server. This cannot be undone." else "${entry.path} is deleted from the server. This cannot be undone.", "Delete") {
                                    actions.run("delete", "${entry.name} deleted.") {
                                        app.api.delete<Ok>("servers", id, "files", query = mapOf("path" to entry.path))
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
    val folder = loader.data?.path
    if (creating && folder != null) NameDialog("New folder", "", "Create", { creating = false }) { name ->
        actions.run("mkdir", "$name created.") {
            app.api.post<Map<String, String>, Ok>("servers", id, "files", "mkdir", body = mapOf("path" to folder, "name" to name))
            loader.load()
        }
    }
    naming?.let { entry ->
        NameDialog("Rename ${entry.name}", entry.name, "Rename", { naming = null }) { name ->
            actions.run("rename", "Renamed to $name.") {
                app.api.post<Map<String, String>, Ok>("servers", id, "files", "rename", body = mapOf("from" to entry.path, "name" to name))
                loader.load()
            }
        }
    }
}

@Composable
private fun NameDialog(title: String, initial: String, action: String, close: () -> Unit, submit: (String) -> Unit) {
    var name by remember { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = close,
        title = { Text(title) },
        text = { Field("Name", name, { name = it }) },
        confirmButton = { Button({ submit(name.trim()); close() }, enabled = name.isNotBlank() && name != initial) { Text(action) } },
        dismissButton = { TextButton(close) { Text("Cancel") } },
    )
}

@Composable
fun FileEditorScreen(id: String, path: String) {
    val app = LocalApp.current
    val actions = rememberActions()
    val loader = rememberLoader("file:$id:$path") { app.api.get<FileContent>("servers", id, "files", "content", query = mapOf("path" to path)) }
    var text by remember { mutableStateOf<String?>(null) }
    val saved = loader.data?.content
    val dirty = text != null && text != saved

    fun leave() {
        if (dirty) app.confirm = Confirm("Discard your changes?", "Your edits to $path have not been saved.", "Discard") { app.back() } else app.back()
    }
    BackHandler(enabled = dirty, onBack = ::leave)

    Page(path.substringAfterLast('/'), path, onBack = ::leave, actions = {
        TextButton({
            val content = text ?: return@TextButton
            actions.run("save", "Saved.") {
                app.api.put<Map<String, String>, Ok>("servers", id, "files", "content", body = mapOf("path" to path, "content" to content))
                loader.data?.let { loader.set(it.copy(content = content)) }
            }
        }, enabled = dirty && actions.busy == null) { Text(if (actions.busy != null) "Saving…" else "Save") }
    }) {
        val error = loader.error
        when {
            // Never edit a cached copy: saving it could undo changes made on the server since.
            loader.loading && text == null -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
            error != null && text == null -> ErrorState(error, loader::reload)
            else -> BasicTextField(
                text ?: saved ?: "",
                { text = it },
                Modifier.fillMaxSize().verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()).padding(16.dp),
                textStyle = Mono.copy(color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.onSurface),
                keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false),
            )
        }
    }
}
