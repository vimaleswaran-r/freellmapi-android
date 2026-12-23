package co.freellmapi.app.security

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class NamedTunnelConfig(
  val token: String = "",
  val customHostname: String = "",
  val useNamed: Boolean = false,
)

/**
 * Generates and persists the server `ENCRYPTION_KEY`, `SESSION_SECRET`, and
 * optional Cloudflare Named Tunnel token wrapped by an Android KeyStore AES-256
 * GCM hardware-backed key inside MODE_PRIVATE SharedPreferences.
 */
class AndroidKeystoreManager(context: Context) {
  private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  private val random = SecureRandom()

  fun getOrCreateEncryptionKeyHex(): String {
    return getOrCreateHexSecret(PREF_ENCRYPTION_KEY)
  }

  fun getOrCreateSessionSecretHex(): String {
    return getOrCreateHexSecret(PREF_SESSION_SECRET)
  }

  fun isLanMode(): Boolean = prefs.getBoolean(PREF_LAN_MODE, false)

  fun setLanMode(enabled: Boolean) {
    prefs.edit().putBoolean(PREF_LAN_MODE, enabled).apply()
  }

  fun isGatewayEnabled(): Boolean = prefs.getBoolean(PREF_GATEWAY_ENABLED, true)

  fun setGatewayEnabled(enabled: Boolean) {
    prefs.edit().putBoolean(PREF_GATEWAY_ENABLED, enabled).apply()
  }

  fun getNamedTunnelConfig(): NamedTunnelConfig {
    val encToken = prefs.getString(PREF_NAMED_TOKEN, null)
    val token = if (!encToken.isNullOrBlank()) decryptString(encToken).orEmpty() else ""
    val host = prefs.getString(PREF_NAMED_HOST, "").orEmpty()
    val useNamed = prefs.getBoolean(PREF_USE_NAMED, false)
    return NamedTunnelConfig(token = token, customHostname = host, useNamed = useNamed)
  }

  fun saveNamedTunnelConfig(token: String, customHostname: String, useNamed: Boolean) {
    val editor = prefs.edit()
    if (token.isNotBlank()) {
      editor.putString(PREF_NAMED_TOKEN, encryptString(token.trim()))
    } else if (!useNamed && customHostname.isBlank()) {
      // Preserve existing token if caller toggled switch without re-entering password
    }
    editor.putString(PREF_NAMED_HOST, customHostname.trim().lowercase())
    editor.putBoolean(PREF_USE_NAMED, useNamed)
    editor.apply()
  }

  private fun getOrCreateHexSecret(prefKey: String): String {
    val stored = prefs.getString(prefKey, null)
    if (!stored.isNullOrBlank()) {
      val decrypted = decryptString(stored)
      if (!decrypted.isNullOrBlank() && decrypted.length == 64) {
        return decrypted
      }
    }
    val raw = ByteArray(32)
    random.nextBytes(raw)
    val hex = raw.joinToString("") { "%02x".format(it) }
    prefs.edit().putString(prefKey, encryptString(hex)).apply()
    return hex
  }

  private fun getOrCreateMasterKey(): SecretKey {
    val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
    if (existing != null) return existing

    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
    val spec = KeyGenParameterSpec.Builder(
      KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    gen.init(spec)
    return gen.generateKey()
  }

  private fun encryptString(plaintext: String): String {
    val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, getOrCreateMasterKey())
    val iv = cipher.iv
    val ct = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
    val combined = ByteArray(iv.size + ct.size)
    System.arraycopy(iv, 0, combined, 0, iv.size)
    System.arraycopy(ct, 0, combined, iv.size, ct.size)
    return Base64.encodeToString(combined, Base64.NO_WRAP)
  }

  private fun decryptString(encoded: String): String? {
    return try {
      val combined = Base64.decode(encoded, Base64.NO_WRAP)
      if (combined.size <= 12) return null
      val iv = combined.copyOfRange(0, 12)
      val ct = combined.copyOfRange(12, combined.size)
      val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, getOrCreateMasterKey(), GCMParameterSpec(128, iv))
      String(cipher.doFinal(ct), Charsets.UTF_8)
    } catch (_: Exception) {
      null
    }
  }

  companion object {
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val KEY_ALIAS = "freellmapi_master_key_v1"
    private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
    private const val PREFS_NAME = "freellmapi_secure_prefs"
    private const val PREF_ENCRYPTION_KEY = "enc_key_gcm"
    private const val PREF_SESSION_SECRET = "session_secret_gcm"
    private const val PREF_NAMED_TOKEN = "named_tunnel_token_gcm"
    private const val PREF_NAMED_HOST = "named_tunnel_host"
    private const val PREF_USE_NAMED = "use_named_tunnel"
    private const val PREF_LAN_MODE = "lan_mode"
    private const val PREF_GATEWAY_ENABLED = "gateway_enabled"
  }
}
