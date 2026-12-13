package expo.modules.monocodelink

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class MonocodeLinkModule : Module() {
  companion object { init { System.loadLibrary("monocode_mobile_link") } }
  private external fun nativeCall(input: String): String

  override fun definition() = ModuleDefinition {
    Name("MonocodeLink")

    AsyncFunction("execute") { input: String -> nativeCall(input) }

    AsyncFunction("canInstallPackages") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.packageManager.canRequestPackageInstalls()
      } else {
        true
      }
    }

    AsyncFunction("openInstallPermissionSettings") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        return@AsyncFunction true
      }
      val intent = Intent(
        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
        Uri.parse("package:${context.packageName}")
      ).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      val activity = appContext.currentActivity
      if (activity != null) {
        activity.startActivity(intent)
      } else {
        context.startActivity(intent)
      }
      true
    }

    AsyncFunction("installApk") { fileUri: String ->
      val context = appContext.reactContext
        ?: throw IllegalStateException("Android context unavailable")

      val rawPath = if (fileUri.startsWith("file://")) {
        Uri.parse(fileUri).path
      } else {
        fileUri
      }
      if (rawPath.isNullOrBlank()) {
        throw IllegalArgumentException("Invalid APK file path")
      }

      val updatesDir = File(context.cacheDir, "updates").canonicalFile
      val apkFile = File(rawPath).canonicalFile
      val updatesPrefix = updatesDir.path + File.separator
      if (!apkFile.path.startsWith(updatesPrefix) || !apkFile.name.endsWith(".apk", ignoreCase = true)) {
        throw SecurityException("APK must reside inside the PulseCode updates cache")
      }
      if (!apkFile.isFile || apkFile.length() <= 0L) {
        throw IllegalStateException("Downloaded update file is missing or empty")
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
          !context.packageManager.canRequestPackageInstalls()) {
        return@AsyncFunction "needs_permission"
      }

      val contentUri = FileProvider.getUriForFile(
        context,
        "${context.packageName}.UpdateFileProvider",
        apkFile
      )

      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(contentUri, "application/vnd.android.package-archive")
        clipData = ClipData.newRawUri("", contentUri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }

      val activity = appContext.currentActivity
      if (activity != null) {
        activity.startActivity(intent)
      } else {
        context.startActivity(intent)
      }
      "launched"
    }
  }
}
