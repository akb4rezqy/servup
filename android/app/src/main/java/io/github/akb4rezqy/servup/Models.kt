package io.github.akb4rezqy.servup

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

// Mirrors client/src/types.ts of the panel. Unknown fields are ignored so a newer panel still works.

@Serializable data class AuthStatus(val setupRequired: Boolean = false, val authenticated: Boolean = false)
@Serializable data class LoginResult(val ok: Boolean = false, val twoFactorRequired: Boolean = false)

@Serializable
data class Server(
    val id: String,
    val name: String,
    val host: String,
    val port: Int = 22,
    val username: String = "",
    val authType: String = "key",
    val hasCredential: Boolean = false,
    val hostFingerprint: String? = null,
)

@Serializable
data class ServerMetrics(
    val hostname: String = "",
    val os: String = "",
    val kernel: String = "",
    val uptimeSeconds: Double = 0.0,
    val load: List<Double> = emptyList(),
    val cpuCount: Int = 0,
    val cpuPercent: Double = 0.0,
    val memoryTotalBytes: Double = 0.0,
    val memoryUsedBytes: Double = 0.0,
    val diskTotalBytes: Double = 0.0,
    val diskUsedBytes: Double = 0.0,
    val networkInterface: String? = null,
    val networkRxBytes: Double? = null,
    val networkTxBytes: Double? = null,
)

@Serializable
data class FleetEntry(
    val server: Server,
    val status: String = "offline",
    val metrics: ServerMetrics? = null,
    val error: String? = null,
    val checkedAt: String = "",
    val cpuSparkline: List<Double?> = emptyList(),
)

@Serializable data class Fleet(val servers: List<FleetEntry> = emptyList())
@Serializable data class ServerDraft(val name: String, val host: String, val port: Int, val username: String, val authType: String, val credential: String, val id: String? = null)
@Serializable data class TestResult(val ok: Boolean = false, val fingerprint: String? = null, val latencyMs: Long = 0)

@Serializable
data class HistoryPoint(
    val at: String,
    val online: Boolean = false,
    val cpu: Double? = null,
    val memory: Double? = null,
    val disk: Double? = null,
    val load: Double? = null,
    val rxRate: Double? = null,
    val txRate: Double? = null,
)

@Serializable data class MetricSummary(val min: Double = 0.0, val avg: Double = 0.0, val max: Double = 0.0)
@Serializable data class HistorySummary(val cpu: MetricSummary? = null, val memory: MetricSummary? = null, val disk: MetricSummary? = null)
@Serializable data class Period(val from: String, val to: String)

@Serializable
data class MetricsHistory(
    val from: String,
    val to: String,
    val points: List<HistoryPoint> = emptyList(),
    val summary: HistorySummary = HistorySummary(),
    val uptimePercent: Double? = null,
    val downtime: List<Period> = emptyList(),
)

@Serializable data class SystemdUnit(val unit: String, val load: String = "", val active: String = "", val sub: String = "", val description: String = "")
@Serializable data class ScreenSession(val pid: Long = 0, val name: String = "", val session: String = "", val state: String = "")
@Serializable data class ServiceList(val systemd: List<SystemdUnit> = emptyList(), val screen: List<ScreenSession> = emptyList())
@Serializable data class ProcessInfo(val pid: Long, val user: String = "", val cpuPercent: Double = 0.0, val memoryPercent: Double = 0.0, val command: String = "")
@Serializable data class ProcessList(val processes: List<ProcessInfo> = emptyList())
@Serializable data class PortInfo(val protocol: String = "", val state: String = "", val address: String = "", val port: Int = 0, val process: String = "")
@Serializable data class PortList(val ports: List<PortInfo> = emptyList())
@Serializable data class TextResult(val text: String = "")

@Serializable data class DockerContainer(val id: String, val name: String = "", val image: String = "", val status: String = "", val state: String = "", val runningFor: String = "", val ports: String = "")
@Serializable data class DockerImage(val id: String, val repository: String = "", val tag: String = "", val size: String = "", val createdSince: String = "")
@Serializable data class DockerOverview(val available: Boolean = false, val reason: String? = null, val version: String? = null, val containers: List<DockerContainer> = emptyList(), val images: List<DockerImage> = emptyList())

@Serializable data class CronEntry(val id: String, val schedule: String = "", val command: String = "", val user: String? = null, val source: String = "", val editable: Boolean = false)
@Serializable data class CronList(val entries: List<CronEntry> = emptyList())

@Serializable data class NginxSite(val id: String, val name: String = "", val path: String = "", val serverNames: List<String> = emptyList(), val listen: List<String> = emptyList(), val root: String? = null, val error: String? = null)
@Serializable data class NginxOverview(val available: Boolean = false, val reason: String? = null, val version: String? = null, val sites: List<NginxSite> = emptyList())
@Serializable data class NginxResult(val ok: Boolean = false, val output: String = "")

@Serializable data class FileEntry(val name: String, val path: String, val type: String = "file", val size: Double = 0.0, val modifiedAt: String = "", val permissions: String = "", val targetIsDirectory: Boolean = false) {
    val isDirectory get() = type == "directory" || targetIsDirectory
}
@Serializable data class FileListing(val path: String, val parent: String? = null, val entries: List<FileEntry> = emptyList(), val truncated: Boolean = false)
@Serializable data class FileContent(val path: String, val content: String = "", val size: Double = 0.0)

@Serializable data class Filesystem(val mount: String, val totalBytes: Double = 0.0, val usedBytes: Double = 0.0, val freeBytes: Double = 0.0)
@Serializable data class DiskItem(val id: String, val label: String = "", val description: String = "", val command: String = "", val bytes: Double = 0.0, val packages: List<String>? = null)
@Serializable data class DiskJob(val itemId: String = "", val label: String = "", val state: String = "", val freedBytes: Double? = null, val error: String? = null)
@Serializable data class DiskReport(val filesystems: List<Filesystem> = emptyList(), val items: List<DiskItem> = emptyList(), val job: DiskJob? = null)
@Serializable data class DiskJobResult(val job: DiskJob? = null)
@Serializable data class FolderSize(val path: String, val bytes: Double = 0.0)
@Serializable data class FolderSizes(val folders: List<FolderSize> = emptyList())
@Serializable data class DiskClean(val itemId: String, val packages: List<String>? = null)

@Serializable data class EnvKey(val key: String)
@Serializable data class DeployRecord(val id: String, val at: String = "", val kind: String = "deploy", val status: String = "", val stage: String = "", val commitAfter: String? = null, val durationMs: Double = 0.0, val logTail: String = "")

@Serializable
data class FleetApp(
    val id: String,
    val name: String,
    val slug: String = "",
    val sourceType: String = "git",
    val repoUrl: String? = null,
    val branch: String? = null,
    val directory: String = "",
    val composeFile: String? = null,
    val buildCommand: String? = null,
    val startCommand: String? = null,
    val port: Int? = null,
    val domain: String? = null,
    val healthPath: String = "/",
    val buildMemoryMb: Int? = null,
    val runtimeMemoryMb: Int? = null,
    val env: List<EnvKey> = emptyList(),
    val deploys: List<DeployRecord> = emptyList(),
    val unit: String? = null,
    val status: String = "unknown",
    val deploying: Boolean = false,
) {
    /** The newest successful commit that differs from the running one, as the panel picks it. */
    val rollbackCommit: String?
        get() {
            val good = deploys.filter { it.status == "success" && it.commitAfter != null }
            return good.firstOrNull { it.commitAfter != good.first().commitAfter }?.commitAfter
        }
}

@Serializable data class AppList(val apps: List<FleetApp> = emptyList(), val statusError: String? = null)
@Serializable data class AppSaved(val warning: String? = null)
/** A null value keeps the stored one; the panel never sends values back. */
@Serializable data class EnvValue(val key: String, val value: String?)

@Serializable
data class AppDraft(
    val name: String,
    val slug: String,
    val sourceType: String,
    val repoUrl: String,
    val branch: String,
    val directory: String,
    val composeFile: String,
    val buildCommand: String,
    val startCommand: String,
    val port: Int?,
    val domain: String,
    val healthPath: String,
    val buildMemoryMb: Int?,
    val runtimeMemoryMb: Int?,
    val env: List<EnvValue>,
)

@Serializable
data class DbConnection(
    val id: String,
    val name: String,
    val engine: String,
    val host: String? = null,
    val port: Int? = null,
    val username: String? = null,
    val database: String? = null,
    val sqlitePath: String? = null,
    val connectionString: Boolean = false,
    val hasSecret: Boolean = false,
    val readOnly: Boolean = true,
)

@Serializable data class DbConnections(val connections: List<DbConnection> = emptyList())

@Serializable
data class DbDraft(
    val name: String,
    val engine: String,
    val host: String,
    val port: Int,
    val username: String,
    val database: String,
    val sqlitePath: String,
    val connectionString: Boolean,
    val secret: String,
    val readOnly: Boolean,
    val id: String? = null,
)

@Serializable data class DbSchemas(val databases: List<String> = emptyList(), val current: String? = null)
@Serializable data class DbTable(val name: String, val type: String = "")
@Serializable data class DbTables(val tables: List<DbTable> = emptyList())
@Serializable data class DbColumn(val name: String, val type: String = "", val nullable: Boolean? = null, val key: String? = null)
@Serializable data class DbColumns(val columns: List<DbColumn> = emptyList())
@Serializable data class DbRows(val columns: List<String> = emptyList(), val rows: List<List<JsonElement>> = emptyList(), val documents: List<JsonObject>? = null, val total: Double = 0.0, val page: Int = 1, val pageSize: Int = 50)
@Serializable data class DbQueryResult(val columns: List<String> = emptyList(), val rows: List<List<JsonElement>> = emptyList(), val documents: List<JsonObject>? = null, val rowCount: Int = 0, val affectedRows: Double? = null, val truncated: Boolean = false, val statementType: String = "", val durationMs: Double = 0.0)

@Serializable data class AuditEntry(val id: String, val at: String = "", val action: String = "", val detail: String = "")
@Serializable data class AuditList(val entries: List<AuditEntry> = emptyList())

@Serializable data class TwoFactorStatus(val enabled: Boolean = false, val enabledAt: String? = null, val recoveryCodesLeft: Int = 0)
@Serializable data class TwoFactorSetup(val secret: String, val uri: String)
@Serializable data class RecoveryCodes(val recoveryCodes: List<String> = emptyList())

@Serializable
data class AlertSettings(
    val configured: Boolean = false,
    val chatId: String = "",
    val offline: Boolean = true,
    val cpuEnabled: Boolean = false,
    val cpuThreshold: Double = 90.0,
    val memoryEnabled: Boolean = false,
    val memoryThreshold: Double = 90.0,
    val diskEnabled: Boolean = false,
    val diskThreshold: Double = 90.0,
)

@Serializable data class AiConnection(val id: String, val name: String, val provider: String, val baseUrl: String = "", val models: List<String> = emptyList(), val hasKey: Boolean = false)
@Serializable data class AiSelection(val connectionId: String, val model: String)
@Serializable data class AiSettings(val connections: List<AiConnection> = emptyList(), val active: AiSelection? = null, val approvalMode: String = "auto-readonly")
@Serializable data class AiDraft(val provider: String, val name: String, val baseUrl: String, val models: List<String>, val apiKey: String, val id: String? = null, val model: String? = null)
@Serializable data class AiModels(val models: List<String> = emptyList())

@Serializable data class Proposal(val id: String, val command: String = "", val reason: String = "", val destructive: Boolean = false, val autoRan: Boolean = false, val state: String = "pending")
@Serializable data class Segment(val type: String, val text: String = "", val proposal: Proposal? = null)

/** One type for the three roles; the fields of the other roles stay at their defaults. */
@Serializable
data class ChatMessage(
    val id: String,
    val role: String,
    val text: String = "",
    val segments: List<Segment> = emptyList(),
    val model: String? = null,
    val command: String = "",
    val exitCode: Int? = null,
    val output: String = "",
    val rejected: Boolean = false,
    val autoRan: Boolean = false,
    val at: String = "",
)

@Serializable data class CopilotConnection(val id: String, val name: String, val host: String = "", val models: List<String> = emptyList())
@Serializable data class CopilotState(val messages: List<ChatMessage> = emptyList(), val connections: List<CopilotConnection> = emptyList(), val active: AiSelection? = null, val approvalMode: String = "auto-readonly")
@Serializable data class CopilotDecision(val proposal: Proposal, val message: ChatMessage)
@Serializable data class CopilotEvent(val type: String, val text: String = "", val proposal: Proposal? = null, val message: ChatMessage? = null, val commandMessages: List<ChatMessage> = emptyList(), val autoExecuted: Int = 0, val error: String = "")

/** Frames of the log and deploy sockets. */
@Serializable data class StreamFrame(val type: String = "", val data: String = "", val message: String? = null, val stage: String? = null, val status: String? = null)

@Serializable data class ApiFailure(val error: String? = null, val needsConfirm: Boolean = false)
@Serializable data class Ok(@SerialName("ok") val ok: Boolean = true)
