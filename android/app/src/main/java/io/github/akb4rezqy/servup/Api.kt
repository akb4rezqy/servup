package io.github.akb4rezqy.servup

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.BufferedSink
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.TimeUnit
import kotlin.coroutines.coroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class ApiException(val status: Int, message: String, val needsConfirm: Boolean = false) : IOException(message)

val json = Json {
    ignoreUnknownKeys = true
    coerceInputValues = true
    encodeDefaults = false
}

private val JSON_TYPE = "application/json".toMediaType()
private val BINARY_TYPE = "application/octet-stream".toMediaType()

/** Stands in until a panel is chosen; .invalid never resolves. */
private val NO_PANEL = "https://panel.invalid/".toHttpUrl()

private val PRIVATE_IPV4 = Regex("""(127|10)(\.OCTET){3}|192\.168(\.OCTET){2}|172\.(1[6-9]|2\d|3[01])(\.OCTET){2}""".replace("OCTET", "(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)"))
private val PRIVATE_IPV6 = Regex("::1|f[cd][0-9a-f]{2}:.*")

/** A private or loopback IP address. Names do not count, since they can point anywhere. */
fun isLocalAddress(host: String): Boolean = PRIVATE_IPV4.matches(host) || PRIVATE_IPV6.matches(host)

/** Turns what someone types into the panel's address, or null when it is not usable. */
fun parsePanel(text: String): HttpUrl? {
    val trimmed = text.trim().trimEnd('/')
    val url = (if ("://" in trimmed) trimmed else "https://$trimmed").toHttpUrlOrNull() ?: return null
    if (!url.isHttps && !isLocalAddress(url.host)) return null
    return url.newBuilder().encodedPath("/").query(null).fragment(null).build()
}

class Api(private val prefs: Prefs) {
    /** Called when the panel says the session is over. */
    var onUnauthorized: () -> Unit = {}

    @Volatile var base: HttpUrl = parsePanel(prefs.panel) ?: NO_PANEL
        private set

    /** Keeps the panel's cookies, for the panel's host only, across restarts. */
    private val jar = object : CookieJar {
        private var cookies: List<Cookie> =
            prefs.session?.split('\n')?.mapNotNull { Cookie.parse(base, it) } ?: emptyList()

        @Synchronized
        override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
            if (url.host != base.host) return
            val names = cookies.map { it.name }.toSet()
            val now = System.currentTimeMillis()
            this.cookies = this.cookies.filter { it.name !in names } + cookies.filter { it.expiresAt > now }
            save()
        }

        @Synchronized
        override fun loadForRequest(url: HttpUrl): List<Cookie> {
            val now = System.currentTimeMillis()
            return cookies.filter { it.expiresAt > now && it.matches(url) }
        }

        @Synchronized
        fun clear() {
            cookies = emptyList()
            save()
        }

        private fun save() {
            prefs.session = cookies.joinToString("\n").ifEmpty { null }
        }
    }

    private val client = OkHttpClient.Builder()
        .cookieJar(jar)
        .followRedirects(false)
        .connectTimeout(15, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            chain.proceed(chain.request().newBuilder().header("User-Agent", "Servup-Android/${BuildConfig.VERSION_NAME}").build())
        }
        .build()

    // Streams and big transfers have quiet stretches; a socket ping notices a dead link instead.
    private val slow = client.newBuilder().readTimeout(0, TimeUnit.SECONDS).pingInterval(25, TimeUnit.SECONDS).build()

    /** False when the panel only hands out cookies for https:// and this address is not. */
    val keepsSession: Boolean get() = jar.loadForRequest(base).isNotEmpty()

    fun usePanel(url: HttpUrl) {
        if (url != base) jar.clear()
        base = url
        prefs.panel = url.toString().trimEnd('/')
    }

    fun forgetSession() = jar.clear()

    fun url(path: List<String>, query: Map<String, String?> = emptyMap()): HttpUrl = base.newBuilder().apply {
        path.forEach { addPathSegment(it) }
        query.forEach { (key, value) -> if (value != null) addQueryParameter(key, value) }
    }.build()

    suspend inline fun <reified T> get(vararg path: String, query: Map<String, String?> = emptyMap()): T =
        json.decodeFromString(send("GET", url(listOf("api") + path, query), null))

    suspend inline fun <reified T> delete(vararg path: String, query: Map<String, String?> = emptyMap()): T =
        json.decodeFromString(send("DELETE", url(listOf("api") + path, query), null))

    suspend inline fun <reified T> post(vararg path: String): T =
        json.decodeFromString(send("POST", url(listOf("api") + path), ""))

    suspend inline fun <reified B, reified T> post(vararg path: String, body: B): T =
        json.decodeFromString(send("POST", url(listOf("api") + path), json.encodeToString(body)))

    suspend inline fun <reified B, reified T> put(vararg path: String, body: B): T =
        json.decodeFromString(send("PUT", url(listOf("api") + path), json.encodeToString(body)))

    suspend fun send(method: String, url: HttpUrl, body: String?): String {
        val payload = when {
            body == null -> null
            body.isEmpty() -> ByteArray(0).toRequestBody()
            else -> body.toRequestBody(JSON_TYPE)
        }
        return execute(client, Request.Builder().url(url).method(method, payload).build()) { it.body?.string().orEmpty() }
    }

    /** Runs a request off the main thread; cancelling the coroutine cancels it. */
    private suspend fun <T> execute(http: OkHttpClient, request: Request, read: suspend (Response) -> T): T {
        val response = http.newCall(request).await()
        return withContext(Dispatchers.IO) {
            response.use {
                if (!it.isSuccessful) throw failure(request, it)
                read(it)
            }
        }
    }

    private fun failure(request: Request, response: Response): ApiException {
        val parsed = runCatching { json.decodeFromString<ApiFailure>(response.body?.string().orEmpty()) }.getOrNull()
        if (response.code == 401 && !request.url.encodedPath.startsWith("/api/auth/")) onUnauthorized()
        val message = parsed?.error ?: when (response.code) {
            413 -> "The file is too large for the connection to the panel."
            502, 503, 504, 520, 521, 522, 523, 524, 530 -> "The panel is not responding (${response.code})."
            else -> "Request failed (${response.code})."
        }
        return ApiException(response.code, message, parsed?.needsConfirm ?: false)
    }

    private suspend fun Call.await(): Response = suspendCancellableCoroutine { waiting ->
        waiting.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (waiting.isActive) waiting.resumeWithException(ApiException(0, "Could not reach the panel. Check your connection."))
            }

            override fun onResponse(call: Call, response: Response) {
                if (waiting.isActive) waiting.resume(response) else response.close()
            }
        })
    }

    suspend fun download(serverId: String, path: String, target: OutputStream, progress: (Long, Long) -> Unit) {
        val request = Request.Builder().url(url(listOf("api", "servers", serverId, "files", "download"), mapOf("path" to path))).build()
        execute(slow, request) { response ->
            val body = response.body ?: throw ApiException(0, "The panel sent an empty file.")
            val total = body.contentLength()
            copy(body.byteStream(), target) { progress(it, total) }
        }
    }

    suspend fun upload(serverId: String, directory: String, name: String, size: Long, open: () -> InputStream, progress: (Long, Long) -> Unit) {
        val body = object : RequestBody() {
            override fun contentType() = BINARY_TYPE
            override fun contentLength() = size
            override fun writeTo(sink: BufferedSink) {
                open().use { input ->
                    val buffer = ByteArray(64 * 1024)
                    var sent = 0L
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        sink.write(buffer, 0, count)
                        sent += count
                        progress(sent, size)
                    }
                }
            }
        }
        val target = url(listOf("api", "servers", serverId, "files", "upload"), mapOf("path" to directory, "name" to name))
        execute(slow, Request.Builder().url(target).post(body).build()) { }
    }

    private suspend fun copy(input: InputStream, output: OutputStream, progress: (Long) -> Unit) {
        val buffer = ByteArray(64 * 1024)
        var done = 0L
        while (true) {
            coroutineContext.ensureActive()
            val count = input.read(buffer)
            if (count < 0) break
            output.write(buffer, 0, count)
            done += count
            progress(done)
        }
    }

    /** One Copilot turn, as server-sent events. Cancelling the collector closes the connection. */
    fun chat(serverId: String, body: String): Flow<CopilotEvent> = callbackFlow {
        val request = Request.Builder()
            .url(url(listOf("api", "servers", serverId, "copilot", "chat")))
            .post(body.toRequestBody(JSON_TYPE))
            .build()
        val call = slow.newCall(request)
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                close(ApiException(0, "Could not reach the panel. Check your connection."))
            }

            override fun onResponse(call: Call, response: Response) {
                try {
                    response.use {
                        if (!it.isSuccessful) throw failure(request, it)
                        val source = it.body?.source() ?: return@use
                        while (true) {
                            val line = source.readUtf8Line() ?: break
                            if (!line.startsWith("data:")) continue
                            val event = runCatching { json.decodeFromString<CopilotEvent>(line.substring(5).trim()) }.getOrNull()
                            if (event != null && trySendBlocking(event).isFailure) break
                        }
                    }
                    close()
                } catch (e: IOException) {
                    close(e)
                }
            }
        })
        awaitClose { call.cancel() }
    }

    fun socket(path: List<String>, query: Map<String, String?> = emptyMap(), listener: WebSocketListener): WebSocket =
        slow.newWebSocket(Request.Builder().url(url(path, query)).build(), listener)
}

fun Throwable.readable(): String = when (this) {
    is ApiException -> message ?: "Request failed."
    is kotlinx.serialization.SerializationException -> "The panel sent an answer this app does not understand. Update the app or the panel."
    is IOException -> "Connection lost. Try again."
    else -> message ?: "Unexpected error."
}
