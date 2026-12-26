package io.github.akb4rezqy.servup

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Settings on this phone. The login session is encrypted with a key that never leaves the Android Keystore. */
class Prefs(context: Context) {
    private val store = context.getSharedPreferences("servup", Context.MODE_PRIVATE)

    /** Empty until someone signs in for the first time. */
    var panel: String
        get() = store.getString("panel", null) ?: ""
        set(value) = store.edit().putString("panel", value).apply()

    var theme: String
        get() = store.getString("theme", null) ?: "system"
        set(value) = store.edit().putString("theme", value).apply()

    var appLock: Boolean
        get() = store.getBoolean("lock", false)
        set(value) = store.edit().putBoolean("lock", value).apply()

    var terminalSize: Int
        get() = store.getInt("terminalSize", 12)
        set(value) = store.edit().putInt("terminalSize", value).apply()

    var session: String?
        get() = store.getString("session", null)?.let { saved ->
            // A key lost to a restore or a security reset only means signing in again.
            runCatching { decrypt(saved) }.getOrNull()
        }
        set(value) {
            val sealed = value?.let { runCatching { encrypt(it) }.getOrNull() }
            store.edit().putString("session", sealed).apply()
        }

    private fun key(): SecretKey {
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keys.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
    }

    private fun encrypt(text: String): String {
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, key()) }
        return Base64.encodeToString(cipher.iv + cipher.doFinal(text.toByteArray()), Base64.NO_WRAP)
    }

    private fun decrypt(text: String): String {
        val raw = Base64.decode(text, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, IV)) }
        return String(cipher.doFinal(raw, IV, raw.size - IV))
    }

    private companion object {
        const val ALIAS = "servup-session"
        const val CIPHER = "AES/GCM/NoPadding"
        const val IV = 12
    }
}
