package com.phantomptr.ps3upload

// Copied into gen/android by scripts/release/android-postinit-patch.sh; edit it in scripts/release/android.

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Environment
import android.os.IBinder
import android.os.PowerManager
import android.provider.Settings
import android.util.Log
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONArray
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

private const val TAG = "PS3Upload"
private const val READ = "android.permission.READ_EXTERNAL_STORAGE"
private const val WRITE = "android.permission.WRITE_EXTERNAL_STORAGE"
private const val NOTIFY = "android.permission.POST_NOTIFICATIONS"

private fun saved(activity: Activity) = activity.getSharedPreferences("app", Context.MODE_PRIVATE)

fun showBars(activity: Activity) {
  val view = activity.window.decorView
  view.setBackgroundColor(saved(activity).getInt("bars", Color.rgb(0x1E, 0x1E, 0x20)))
  val bars = WindowCompat.getInsetsController(activity.window, view)
  bars.isAppearanceLightStatusBars = !saved(activity).getBoolean("dark", true)
  bars.isAppearanceLightNavigationBars = bars.isAppearanceLightStatusBars
}

/** What the page can ask of the phone (client/src/device.ts). */
class PageApp(private val activity: Activity) {
  private var asked = false

  /** Reading the phone's files where they are, so a game of many GB is not copied into the app first. */
  @JavascriptInterface
  fun filesGranted(): Boolean =
    if (Build.VERSION.SDK_INT >= 30) Environment.isExternalStorageManager()
    else activity.checkSelfPermission(READ) == PackageManager.PERMISSION_GRANTED

  /** Android 11 and later: "All files access", a page in Settings. Before: a question. */
  @JavascriptInterface
  fun askForFiles() = activity.runOnUiThread {
    val app = Uri.fromParts("package", activity.packageName, null)
    try {
      if (Build.VERSION.SDK_INT >= 30) {
        try {
          activity.startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, app))
        } catch (e: Exception) {
          activity.startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
        }
      } else if (asked && !activity.shouldShowRequestPermissionRationale(READ)) {
        activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app))
      } else {
        asked = true
        activity.requestPermissions(arrayOf(READ, WRITE), 1)
      }
    } catch (e: Exception) {
      Log.w(TAG, "askForFiles: $e")
    }
  }

  /** `colour` as the page has it: "rgb(30, 30, 32)". Kept for the next start, before there is a page. */
  @JavascriptInterface
  fun bars(colour: String, dark: Boolean) {
    val c = Regex("[0-9]+").findAll(colour).take(3).map { it.value.toInt().coerceIn(0, 255) }.toList()
    if (c.size < 3) return
    saved(activity).edit().putInt("bars", Color.rgb(c[0], c[1], c[2])).putBoolean("dark", dark).apply()
    activity.runOnUiThread { showBars(activity) }
  }

  /** The PS3's picture has the whole screen: no bars, and it stays on, since a controller does not touch it. */
  @JavascriptInterface
  fun play(on: Boolean) = activity.runOnUiThread {
    val bars = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
    if (on) {
      activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      activity.window.decorView.setBackgroundColor(Color.BLACK)
      bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      bars.hide(WindowInsetsCompat.Type.systemBars())
    } else {
      activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      bars.show(WindowInsetsCompat.Type.systemBars())
      showBars(activity)
    }
  }

  /** A transfer runs: Android stops an app that is not in front, unless it has a service. */
  @JavascriptInterface
  fun work(port: Int) = activity.runOnUiThread {
    if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(NOTIFY) != PackageManager.PERMISSION_GRANTED) {
      activity.requestPermissions(arrayOf(NOTIFY), 2) // refused: it works, without a line about it
    }
    try {
      ContextCompat.startForegroundService(activity, Intent(activity, WorkService::class.java).putExtra("port", port))
    } catch (e: Exception) {
      Log.w(TAG, "work: $e")
    }
  }
}

/** Keeps the app, with the engine inside, running until the engine has nothing to send. It asks the
 *  engine itself: the page sleeps while the app is not in front. */
class WorkService : Service() {
  @Volatile private var alive = true
  private var watcher: Thread? = null
  private var awake: PowerManager.WakeLock? = null
  private var wifi: WifiManager.WifiLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
    try {
      ServiceCompat.startForeground(this, 1, line("PS3Upload", -1), type)
    } catch (e: Exception) {
      Log.w(TAG, "startForeground: $e")
      stopSelf()
      return START_NOT_STICKY
    }
    if (watcher == null) {
      val port = intent?.getIntExtra("port", 0) ?: 0
      watcher = thread { watch(port) }
    }
    return START_NOT_STICKY // a new process has a new engine, with nothing running
  }

  private fun watch(port: Int) {
    var silent = 0
    while (alive && silent < 5) {
      hold()
      val left = try {
        val at = "http://127.0.0.1:$port"
        val c = URL("$at/api/transfers").openConnection() as HttpURLConnection
        // The engine answers our own page only, which has a key in a cookie (engine: access.rs).
        c.setRequestProperty("Cookie", CookieManager.getInstance().getCookie(at) ?: "")
        c.connectTimeout = 3000
        c.readTimeout = 3000
        try { c.inputStream.bufferedReader().readText() } finally { c.disconnect() }
      } catch (e: Exception) {
        null
      }
      if (left == null) {
        silent++
      } else {
        silent = 0
        if (!tell(JSONArray(left))) break
      }
      try { Thread.sleep(2000) } catch (e: InterruptedException) { break }
    }
    stopSelf()
  }

  /** False when nothing runs or waits. */
  private fun tell(jobs: JSONArray): Boolean {
    val all = (0 until jobs.length()).map { jobs.getJSONObject(it) }
    val running = all.find { it.getString("status") == "running" }
    if (running == null) return all.any { it.getString("status") == "queued" }
    val total = running.getLong("bytes_total")
    val percent = if (total > 0) (running.getLong("bytes_done") * 100 / total).toInt() else -1
    val name = running.getString("source").trimEnd('/').substringAfterLast('/')
    if (alive) getSystemService(NotificationManager::class.java).notify(1, line(name, percent))
    return true
  }

  /** For ten minutes at a time: should this end without saying so, the phone sleeps again. */
  private fun hold() {
    try {
      val a = awake ?: getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ps3upload:work")
        .also { it.setReferenceCounted(false); awake = it }
      a.acquire(10 * 60 * 1000L)
      @Suppress("DEPRECATION")
      val w = wifi ?: applicationContext.getSystemService(WifiManager::class.java)
        .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "ps3upload:work")
        .also { it.setReferenceCounted(false); wifi = it }
      if (!w.isHeld) w.acquire()
    } catch (e: Exception) {
      Log.w(TAG, "hold: $e")
    }
  }

  private fun line(text: String, percent: Int): Notification {
    if (Build.VERSION.SDK_INT >= 26) {
      val channel = NotificationChannel("work", "Transfers", NotificationManager.IMPORTANCE_LOW)
      getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }
    val open = Intent(this, MainActivity::class.java).setAction(Intent.ACTION_MAIN)
      .addCategory(Intent.CATEGORY_LAUNCHER).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return NotificationCompat.Builder(this, "work")
      .setSmallIcon(android.R.drawable.stat_sys_upload)
      .setContentTitle("PS3Upload")
      .setContentText(text)
      .setProgress(100, maxOf(percent, 0), percent < 0)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
      .build()
  }

  // Android 15 and later: such a service has six hours a day.
  override fun onTimeout(startId: Int, fgsType: Int) = stopSelf()

  override fun onDestroy() {
    alive = false
    watcher?.interrupt()
    try { awake?.takeIf { it.isHeld }?.release() } catch (_: Exception) {}
    try { wifi?.takeIf { it.isHeld }?.release() } catch (_: Exception) {}
    super.onDestroy()
  }
}
