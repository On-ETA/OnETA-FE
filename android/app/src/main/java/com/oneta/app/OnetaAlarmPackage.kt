package com.oneta.app

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReadableType
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

private const val ALARM_MODULE_NAME = "OnetaAlarm"
private const val ALARM_PREFS_NAME = "oneta_alarm_prefs"
private const val ALARM_MODE_KEY = "alarm_mode"
private const val SOUND_VOLUME_KEY = "sound_volume"
private const val VIBRATION_ENABLED_KEY = "vibration_enabled"
private const val HEADS_UP_ENABLED_KEY = "heads_up_enabled"
private const val ALARM_MODE_PERSISTENT = "persistent"
private const val ALARM_MODE_DEFAULT = "default"
private const val DEFAULT_SOUND_VOLUME = 0f
private const val PERSISTENT_NOTIFICATION_ID = 7701
private const val HEADS_UP_NOTIFICATION_ID = 7702
private const val ACTION_DISMISS_ALARM = "com.oneta.app.ACTION_DISMISS_PERSISTENT_ALARM"
private const val ACTION_START_ALARM_SERVICE = "com.oneta.app.ACTION_START_ALARM_SERVICE"
private const val ACTION_STOP_ALARM_SERVICE = "com.oneta.app.ACTION_STOP_ALARM_SERVICE"
private const val EXTRA_ALARM_TITLE = "oneta_alarm_title"
private const val EXTRA_ALARM_BODY = "oneta_alarm_body"
private const val EXTRA_ALARM_PAYLOAD = "oneta_alarm_payload"
private const val EXTRA_FORCE_SHADE_ONLY = "oneta_force_shade_only"
private const val MAX_ALARM_WAKELOCK_MS = 15L * 60L * 1000L
private val PERSISTENT_VIBRATION_PATTERN = longArrayOf(0, 700, 500)
private val NORMAL_VIBRATION_PATTERN = longArrayOf(0, 250, 150, 250)

internal object OnetaAlarmStorage {
  fun setMode(context: Context, mode: String?) {
    val normalized = if (mode == ALARM_MODE_PERSISTENT) ALARM_MODE_PERSISTENT else ALARM_MODE_DEFAULT
    context.applicationContext
        .getSharedPreferences(ALARM_PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putString(ALARM_MODE_KEY, normalized)
        .apply()
  }

  fun isPersistent(context: Context): Boolean {
    val value = context.applicationContext
        .getSharedPreferences(ALARM_PREFS_NAME, Context.MODE_PRIVATE)
        .getString(ALARM_MODE_KEY, ALARM_MODE_DEFAULT)
    return value == ALARM_MODE_PERSISTENT
  }

  fun setSoundVolume(context: Context, volume: Float) {
    val clamped = volume.coerceIn(0f, 1f)
    context.applicationContext
        .getSharedPreferences(ALARM_PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putFloat(SOUND_VOLUME_KEY, clamped)
        .apply()
  }

  fun getSoundVolume(context: Context): Float {
    val stored = context.applicationContext
        .getSharedPreferences(ALARM_PREFS_NAME, Context.MODE_PRIVATE)
        .getFloat(SOUND_VOLUME_KEY, DEFAULT_SOUND_VOLUME)
    return stored.coerceIn(0f, 1f)
  }

  fun setVibrationEnabled(context: Context, enabled: Boolean) {
    context.applicationContext
        .getSharedPreferences(ALARM_PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putBoolean(VIBRATION_ENABLED_KEY, enabled)
        .apply()
  }

  fun isVibrationEnabled(context: Context): Boolean {
    return context.applicationContext
        .getSharedPreferences(ALARM_PREFS_NAME, Context.MODE_PRIVATE)
        .getBoolean(VIBRATION_ENABLED_KEY, false)
  }

  fun setHeadsUpEnabled(context: Context, enabled: Boolean) {
    context.applicationContext
        .getSharedPreferences(ALARM_PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putBoolean(HEADS_UP_ENABLED_KEY, enabled)
        .apply()
  }

  fun isHeadsUpEnabled(context: Context): Boolean {
    return context.applicationContext
        .getSharedPreferences(ALARM_PREFS_NAME, Context.MODE_PRIVATE)
        .getBoolean(HEADS_UP_ENABLED_KEY, false)
  }
}

object OnetaAlarmNotifier {
  private val stateLock = Any()
  private val mainHandler = Handler(Looper.getMainLooper())
  @Volatile private var foregroundPlayer: MediaPlayer? = null
  @Volatile private var backgroundPlayer: MediaPlayer? = null
  private var duplicateCleanupRunnable: Runnable? = null
  private var singlePlayStopRunnable: Runnable? = null
  private var notificationMonitorRunnable: Runnable? = null

  private fun getAlarmSoundUri(): Uri? {
    return RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
  }

  private fun getNotificationSoundUri(): Uri? {
    return RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
  }

  private fun channelIdFor(persistent: Boolean, headsUp: Boolean, vibration: Boolean): String {
    val kind = if (persistent) "persistent" else "normal"
    val h = if (headsUp) "1" else "0"
    val v = if (vibration) "1" else "0"
    return "oneta_${kind}_v2_h${h}_v${v}"
  }

  private fun channelNameFor(persistent: Boolean, headsUp: Boolean, vibration: Boolean): String {
    val base = if (persistent) "지속 알람" else "일반 알림"
    val flags = mutableListOf<String>()
    if (!headsUp) flags.add("배너 끔")
    if (!vibration) flags.add("무진동")
    return if (flags.isEmpty()) base else "$base (${flags.joinToString("·")})"
  }

  internal fun ensureNotificationChannel(
      manager: NotificationManager,
      persistent: Boolean,
      headsUp: Boolean,
      vibration: Boolean,
  ): String {
    val channelId = channelIdFor(persistent, headsUp, vibration)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return channelId
    if (manager.getNotificationChannel(channelId) != null) return channelId

    val importance = if (headsUp) {
      NotificationManager.IMPORTANCE_HIGH
    } else {
      NotificationManager.IMPORTANCE_DEFAULT
    }

    val channel = NotificationChannel(
        channelId,
        channelNameFor(persistent, headsUp, vibration),
        importance,
    ).apply {
      description = if (persistent) {
        "알림을 누르거나 지우기 전까지 계속 울리는 알람"
      } else {
        "설정한 소리·진동·화면 표시 방식에 따라 표시되는 알림"
      }
      // Audio is played via MediaPlayer with the user's configured volume so channel sound is muted.
      setSound(null, null)
      enableVibration(vibration)
      if (vibration) {
        vibrationPattern = if (persistent) PERSISTENT_VIBRATION_PATTERN else NORMAL_VIBRATION_PATTERN
      }
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }

    manager.createNotificationChannel(channel)
    return channelId
  }

  internal fun releasePlayer(player: MediaPlayer?) {
    if (player == null) return
    try {
      if (player.isPlaying) {
        player.stop()
      }
    } catch (_: Exception) {
      // Ignore stop errors.
    }
    try {
      player.reset()
    } catch (_: Exception) {
      // Ignore reset errors.
    }
    try {
      player.release()
    } catch (_: Exception) {
      // Ignore release errors.
    }
  }

  internal fun startMediaPlayer(
      context: Context,
      volume: Float,
      looping: Boolean,
      usage: Int,
      onComplete: ((MediaPlayer) -> Unit)? = null,
  ): MediaPlayer? {
    val clamped = volume.coerceIn(0f, 1f)
    if (clamped <= 0.001f) return null
    val uri = if (usage == AudioAttributes.USAGE_ALARM) {
      getAlarmSoundUri()
    } else {
      getNotificationSoundUri()
    } ?: return null

    var player: MediaPlayer? = null
    return try {
      player = MediaPlayer().apply {
        setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(usage)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build(),
        )
        setDataSource(context.applicationContext, uri)
        isLooping = looping
        setVolume(clamped, clamped)
        if (!looping) {
          setOnCompletionListener { mp ->
            releasePlayer(mp)
            onComplete?.invoke(mp)
          }
        }
        setOnErrorListener { mp, _, _ ->
          releasePlayer(mp)
          onComplete?.invoke(mp)
          true
        }
        prepare()
        start()
      }
      player
    } catch (_: Exception) {
      releasePlayer(player)
      null
    }
  }

  internal fun stopBackgroundAudio() {
    val playerToRelease: MediaPlayer?
    synchronized(stateLock) {
      notificationMonitorRunnable?.let { mainHandler.removeCallbacks(it) }
      notificationMonitorRunnable = null
      singlePlayStopRunnable?.let { mainHandler.removeCallbacks(it) }
      singlePlayStopRunnable = null
      playerToRelease = backgroundPlayer
      backgroundPlayer = null
    }
    releasePlayer(playerToRelease)
  }

  internal fun startBackgroundAudio(
      context: Context,
      volume: Float,
      looping: Boolean,
      usage: Int,
      onNotificationCleared: (() -> Unit)? = null,
  ) {
    stopBackgroundAudio()
    val player = startMediaPlayer(context, volume, looping, usage) { completed ->
      synchronized(stateLock) {
        if (backgroundPlayer === completed) {
          backgroundPlayer = null
        }
      }
    }
    synchronized(stateLock) {
      backgroundPlayer = player
    }

    if (!looping) {
      if (player == null) return
      val stopLater = Runnable {
        val shouldStop = synchronized(stateLock) { backgroundPlayer === player }
        if (shouldStop) {
          stopBackgroundAudio()
        }
      }
      synchronized(stateLock) {
        singlePlayStopRunnable = stopLater
      }
      mainHandler.postDelayed(stopLater, 8000L)
    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && (player != null || onNotificationCleared != null)) {
      val manager = context.applicationContext
          .getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
      if (manager != null) {
        val monitor = object : Runnable {
          override fun run() {
            val isCurrentMonitor = synchronized(stateLock) { notificationMonitorRunnable === this }
            if (!isCurrentMonitor) return
            val stillActive = try {
              manager.activeNotifications.any { it.id == PERSISTENT_NOTIFICATION_ID }
            } catch (_: Exception) {
              true
            }
            if (!stillActive) {
              stopBackgroundAudio()
              onNotificationCleared?.invoke()
              return
            }
            mainHandler.postDelayed(this, 1000L)
          }
        }
        synchronized(stateLock) {
          notificationMonitorRunnable = monitor
        }
        mainHandler.postDelayed(monitor, 1500L)
      }
    }
  }

  fun updateLiveVolume(volume: Float) {
    val clamped = volume.coerceIn(0f, 1f)
    if (clamped <= 0.001f) {
      stopForegroundRingtone()
      stopBackgroundAudio()
      return
    }
    try {
      foregroundPlayer?.setVolume(clamped, clamped)
    } catch (_: Exception) {
      // Ignore volume update errors.
    }
    try {
      backgroundPlayer?.setVolume(clamped, clamped)
    } catch (_: Exception) {
      // Ignore volume update errors.
    }
  }

  internal fun cancelOtherNotifications(manager: NotificationManager, keepId: Int = PERSISTENT_NOTIFICATION_ID) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
    try {
      for (active in manager.activeNotifications) {
        if (active.id != keepId) {
          if (active.tag != null) {
            manager.cancel(active.tag, active.id)
          } else {
            manager.cancel(active.id)
          }
        }
      }
    } catch (_: Exception) {
      // Ignore OS notification query errors.
    }
  }

  internal fun scheduleDuplicateCleanup(manager: NotificationManager, keepId: Int) {
    duplicateCleanupRunnable?.let { mainHandler.removeCallbacks(it) }
    val cleanup = Runnable {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          val stillActive = manager.activeNotifications.any { it.id == keepId }
          if (stillActive) {
            cancelOtherNotifications(manager, keepId)
          }
        }
      } catch (_: Exception) {
        // Ignore cleanup errors.
      }
    }
    duplicateCleanupRunnable = cleanup
    mainHandler.postDelayed(cleanup, 450L)
  }

  private fun buildDismissPendingIntent(appContext: Context, requestCode: Int): PendingIntent {
    val dismissIntent = Intent(appContext, OnetaAlarmDismissReceiver::class.java).apply {
      action = ACTION_DISMISS_ALARM
    }
    val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    return PendingIntent.getBroadcast(
        appContext,
        requestCode,
        dismissIntent,
        pendingFlags,
    )
  }

  internal fun buildPersistentNotification(
      appContext: Context,
      manager: NotificationManager,
      title: String,
      body: String,
      extras: Bundle?,
      forceShadeOnly: Boolean = false,
  ): Notification {
    val headsUp = if (forceShadeOnly) false else OnetaAlarmStorage.isHeadsUpEnabled(appContext)
    val vibration = OnetaAlarmStorage.isVibrationEnabled(appContext)
    val channelId = ensureNotificationChannel(
        manager,
        persistent = true,
        headsUp = headsUp,
        vibration = vibration,
    )

    val launchIntent = Intent(appContext, MainActivity::class.java).apply {
      addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
      if (extras != null) {
        putExtras(extras)
      }
    }

    val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val contentIntent = PendingIntent.getActivity(
        appContext,
        PERSISTENT_NOTIFICATION_ID,
        launchIntent,
        pendingFlags,
    )
    val dismissPendingIntent = buildDismissPendingIntent(appContext, PERSISTENT_NOTIFICATION_ID + 1)

    val iconRes = appContext.applicationInfo.icon.takeIf { it != 0 }
        ?: android.R.drawable.ic_lock_idle_alarm

    val builder = NotificationCompat.Builder(appContext, channelId)
        .setSmallIcon(iconRes)
        .setContentTitle(title.ifBlank { "ON-ETA 알람" })
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setPriority(if (headsUp) NotificationCompat.PRIORITY_MAX else NotificationCompat.PRIORITY_DEFAULT)
        .setCategory(NotificationCompat.CATEGORY_ALARM)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setAutoCancel(true)
        .setOnlyAlertOnce(false)
        .setSound(null)
        .setContentIntent(contentIntent)
        .setDeleteIntent(dismissPendingIntent)
        .addAction(0, "알람 끄기", dismissPendingIntent)

    if (vibration) {
      builder.setVibrate(PERSISTENT_VIBRATION_PATTERN)
    } else {
      builder.setVibrate(longArrayOf(0L))
    }

    return builder.build().apply {
      // Keep ringing and vibrating continuously until the user taps or dismisses it.
      flags = flags or Notification.FLAG_INSISTENT
    }
  }

  fun showHeadsUpNotification(context: Context, title: String, body: String, extras: Bundle?) {
    val appContext = context.applicationContext
    val manager = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return

    val headsUp = OnetaAlarmStorage.isHeadsUpEnabled(appContext)
    val vibration = OnetaAlarmStorage.isVibrationEnabled(appContext)
    val soundVolume = OnetaAlarmStorage.getSoundVolume(appContext)
    val channelId = ensureNotificationChannel(
        manager,
        persistent = false,
        headsUp = headsUp,
        vibration = vibration,
    )

    val launchIntent = Intent(appContext, MainActivity::class.java).apply {
      addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
      if (extras != null) {
        putExtras(extras)
      }
    }

    val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val contentIntent = PendingIntent.getActivity(
        appContext,
        HEADS_UP_NOTIFICATION_ID,
        launchIntent,
        pendingFlags,
    )
    val deletePendingIntent = buildDismissPendingIntent(appContext, HEADS_UP_NOTIFICATION_ID + 1)

    val iconRes = appContext.applicationInfo.icon.takeIf { it != 0 }
        ?: android.R.drawable.ic_dialog_info

    val builder = NotificationCompat.Builder(appContext, channelId)
        .setSmallIcon(iconRes)
        .setContentTitle(title.ifBlank { "ON-ETA 알림" })
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setPriority(if (headsUp) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setSound(null)
        .setAutoCancel(true)
        .setOnlyAlertOnce(false)
        .setContentIntent(contentIntent)
        .setDeleteIntent(deletePendingIntent)

    if (vibration) {
      builder.setVibrate(NORMAL_VIBRATION_PATTERN)
    } else {
      builder.setVibrate(longArrayOf(0L))
    }

    val notification = builder.build()

    cancelOtherNotifications(manager, HEADS_UP_NOTIFICATION_ID)
    try {
      manager.cancel(HEADS_UP_NOTIFICATION_ID)
      manager.notify(HEADS_UP_NOTIFICATION_ID, notification)
    } catch (_: SecurityException) {
      return
    }

    startBackgroundAudio(
        appContext,
        volume = soundVolume,
        looping = false,
        usage = AudioAttributes.USAGE_NOTIFICATION,
    )

    scheduleDuplicateCleanup(manager, HEADS_UP_NOTIFICATION_ID)
  }

  fun showPersistentAlarm(
      context: Context,
      title: String,
      body: String,
      extras: Bundle?,
      forceShadeOnly: Boolean = false,
  ) {
    val appContext = context.applicationContext
    val serviceIntent = Intent(appContext, OnetaAlarmForegroundService::class.java).apply {
      action = ACTION_START_ALARM_SERVICE
      putExtra(EXTRA_ALARM_TITLE, title)
      putExtra(EXTRA_ALARM_BODY, body)
      putExtra(EXTRA_FORCE_SHADE_ONLY, forceShadeOnly)
      if (extras != null) {
        putExtra(EXTRA_ALARM_PAYLOAD, extras)
      }
    }

    // Prefer ForegroundService (mediaPlayback) so Android Doze / OEM battery savers never cut looping alarm audio.
    try {
      ContextCompat.startForegroundService(appContext, serviceIntent)
      return
    } catch (_: Exception) {
      // Fall back to direct notification + audio if background FGS start is restricted by OEM/battery bucket.
    }

    showPersistentAlarmDirect(appContext, title, body, extras, forceShadeOnly)
  }

  internal fun showPersistentAlarmDirect(
      appContext: Context,
      title: String,
      body: String,
      extras: Bundle?,
      forceShadeOnly: Boolean = false,
  ) {
    val manager = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return
    val soundVolume = OnetaAlarmStorage.getSoundVolume(appContext)
    val notification = buildPersistentNotification(
        appContext,
        manager,
        title,
        body,
        extras,
        forceShadeOnly,
    )

    cancelOtherNotifications(manager, PERSISTENT_NOTIFICATION_ID)
    try {
      manager.cancel(PERSISTENT_NOTIFICATION_ID)
      manager.notify(PERSISTENT_NOTIFICATION_ID, notification)
    } catch (_: SecurityException) {
      // Ignore if POST_NOTIFICATIONS permission is revoked on Android 13+.
      return
    }

    startBackgroundAudio(
        appContext,
        volume = soundVolume,
        looping = true,
        usage = AudioAttributes.USAGE_ALARM,
    )

    scheduleDuplicateCleanup(manager, PERSISTENT_NOTIFICATION_ID)
  }

  private fun stopAlarmForegroundService(context: Context) {
    val appContext = context.applicationContext
    try {
      appContext.stopService(Intent(appContext, OnetaAlarmForegroundService::class.java))
    } catch (_: Exception) {
      // Ignore stopService errors when service is not running.
    }
  }

  fun cancelBackgroundNotification(context: Context) {
    duplicateCleanupRunnable?.let { mainHandler.removeCallbacks(it) }
    duplicateCleanupRunnable = null
    stopBackgroundAudio()
    stopAlarmForegroundService(context)
    val manager = context.applicationContext
        .getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return
    try {
      manager.cancel(PERSISTENT_NOTIFICATION_ID)
      manager.cancel(HEADS_UP_NOTIFICATION_ID)
    } catch (_: Exception) {
      // Ignore cancel errors.
    }
  }

  fun cancelPersistentAlarm(context: Context) {
    stopForegroundRingtone()
    cancelBackgroundNotification(context)
  }

  fun startForegroundRingtone(context: Context) {
    stopForegroundRingtone()
    val volume = OnetaAlarmStorage.getSoundVolume(context)
    val player = startMediaPlayer(
        context,
        volume = volume,
        looping = true,
        usage = AudioAttributes.USAGE_ALARM,
    )
    synchronized(stateLock) {
      foregroundPlayer = player
    }
  }

  fun playForegroundNotificationSound(context: Context) {
    stopForegroundRingtone()
    val volume = OnetaAlarmStorage.getSoundVolume(context)
    val player = startMediaPlayer(
        context,
        volume = volume,
        looping = false,
        usage = AudioAttributes.USAGE_NOTIFICATION,
    ) { completed ->
      synchronized(stateLock) {
        if (foregroundPlayer === completed) {
          foregroundPlayer = null
        }
      }
    }
    synchronized(stateLock) {
      foregroundPlayer = player
    }
  }

  fun stopForegroundRingtone() {
    val playerToRelease: MediaPlayer?
    synchronized(stateLock) {
      playerToRelease = foregroundPlayer
      foregroundPlayer = null
    }
    releasePlayer(playerToRelease)
  }
}

class OnetaAlarmForegroundService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  private var startedInForeground = false

  override fun onBind(intent: Intent?): IBinder? = null

  private fun acquireWakeLock() {
    releaseWakeLock()
    try {
      val powerManager = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
      val lock = powerManager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "oneta:AlarmWakeLock")
      lock.setReferenceCounted(false)
      lock.acquire(MAX_ALARM_WAKELOCK_MS)
      wakeLock = lock
    } catch (_: Exception) {
      // Continue playing even if WakeLock acquisition fails.
    }
  }

  private fun releaseWakeLock() {
    try {
      val lock = wakeLock
      wakeLock = null
      if (lock != null && lock.isHeld) {
        lock.release()
      }
    } catch (_: Exception) {
      // Ignore WakeLock release errors.
    }
  }

  private fun stopSelfCleanly() {
    if (startedInForeground) {
      OnetaAlarmNotifier.stopBackgroundAudio()
      startedInForeground = false
    }
    releaseWakeLock()
    try {
      ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    } catch (_: Exception) {
      // Ignore stopForeground errors.
    }
    stopSelf()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP_ALARM_SERVICE) {
      stopSelfCleanly()
      return START_NOT_STICKY
    }

    val appContext = applicationContext
    val manager = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
    if (manager == null) {
      stopSelfCleanly()
      return START_NOT_STICKY
    }

    val title = intent?.getStringExtra(EXTRA_ALARM_TITLE) ?: "ON-ETA 알람"
    val body = intent?.getStringExtra(EXTRA_ALARM_BODY) ?: ""
    val forceShadeOnly = intent?.getBooleanExtra(EXTRA_FORCE_SHADE_ONLY, false) ?: false
    @Suppress("DEPRECATION")
    val extras = intent?.getBundleExtra(EXTRA_ALARM_PAYLOAD)

    val notification = OnetaAlarmNotifier.buildPersistentNotification(
        appContext,
        manager,
        title,
        body,
        extras,
        forceShadeOnly,
    )

    val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
    } else {
      0
    }

    try {
      ServiceCompat.startForeground(this, PERSISTENT_NOTIFICATION_ID, notification, fgsType)
      startedInForeground = true
    } catch (_: Exception) {
      // If startForeground fails (e.g., revoked POST_NOTIFICATIONS or OEM policy), fall back gracefully
      // without tearing down the direct fallback notification's audio.
      startedInForeground = false
      OnetaAlarmNotifier.showPersistentAlarmDirect(appContext, title, body, extras, forceShadeOnly)
      releaseWakeLock()
      stopSelf()
      return START_NOT_STICKY
    }

    acquireWakeLock()
    OnetaAlarmNotifier.cancelOtherNotifications(manager, PERSISTENT_NOTIFICATION_ID)
    OnetaAlarmNotifier.scheduleDuplicateCleanup(manager, PERSISTENT_NOTIFICATION_ID)

    val soundVolume = OnetaAlarmStorage.getSoundVolume(appContext)
    OnetaAlarmNotifier.startBackgroundAudio(
        appContext,
        volume = soundVolume,
        looping = true,
        usage = AudioAttributes.USAGE_ALARM,
        onNotificationCleared = {
          stopSelfCleanly()
        },
    )

    return START_NOT_STICKY
  }

  override fun onDestroy() {
    if (startedInForeground) {
      OnetaAlarmNotifier.stopBackgroundAudio()
      startedInForeground = false
    }
    releaseWakeLock()
    super.onDestroy()
  }
}

class OnetaAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val extras = intent.extras ?: return
    val messageType = intent.getStringExtra("message_type")
    if (messageType != null && messageType != "gcm") return
    if (intent.getStringExtra("google.message_id") == null) return
    if (isAppInForeground(context)) return

    val rawTitle = extras.getString("gcm.notification.title")
        ?: extras.getString("title")
    val rawBody = extras.getString("gcm.notification.body")
        ?: extras.getString("body")
    if (rawTitle.isNullOrBlank() && rawBody.isNullOrBlank()) return

    val title = rawTitle?.takeIf { it.isNotBlank() } ?: "ON-ETA 알람"
    val body = rawBody ?: ""

    if (OnetaAlarmStorage.isPersistent(context)) {
      OnetaAlarmNotifier.showPersistentAlarm(context, title, body, extras)
    } else {
      OnetaAlarmNotifier.showHeadsUpNotification(context, title, body, extras)
    }
  }

  private fun isAppInForeground(context: Context): Boolean {
    val activityManager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        ?: return false
    val processes = activityManager.runningAppProcesses ?: return false
    val packageName = context.packageName
    return processes.any {
      it.processName == packageName &&
          it.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    }
  }
}

class OnetaAlarmDismissReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    OnetaAlarmNotifier.cancelPersistentAlarm(context)
  }
}

class OnetaAlarmPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
      if (name == ALARM_MODULE_NAME) OnetaAlarmModule(reactContext) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(
        ALARM_MODULE_NAME to ReactModuleInfo(
            name = ALARM_MODULE_NAME,
            className = OnetaAlarmModule::class.java.name,
            canOverrideExistingModule = false,
            needsEagerInit = false,
            isCxxModule = false,
            isTurboModule = false,
        ),
    )
  }
}

internal class OnetaAlarmModule(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {
  override fun getName() = ALARM_MODULE_NAME

  override fun invalidate() {
    OnetaAlarmNotifier.stopForegroundRingtone()
    super.invalidate()
  }

  @ReactMethod
  fun setAlarmMode(mode: String) {
    OnetaAlarmStorage.setMode(context, mode)
    if (mode != ALARM_MODE_PERSISTENT) {
      OnetaAlarmNotifier.cancelPersistentAlarm(context)
    }
  }

  @ReactMethod
  fun setSoundVolume(volume: Double) {
    val clamped = volume.toFloat().coerceIn(0f, 1f)
    OnetaAlarmStorage.setSoundVolume(context, clamped)
    OnetaAlarmNotifier.updateLiveVolume(clamped)
  }

  @ReactMethod
  fun setVibrationEnabled(enabled: Boolean) {
    OnetaAlarmStorage.setVibrationEnabled(context, enabled)
  }

  @ReactMethod
  fun setHeadsUpEnabled(enabled: Boolean) {
    OnetaAlarmStorage.setHeadsUpEnabled(context, enabled)
  }

  @ReactMethod
  fun startForegroundAlarm() {
    OnetaAlarmNotifier.startForegroundRingtone(context)
  }

  @ReactMethod
  fun playForegroundNotificationSound() {
    OnetaAlarmNotifier.playForegroundNotificationSound(context)
  }

  @ReactMethod
  fun showForegroundShadeAlarm(title: String, body: String, data: ReadableMap?) {
    val extras = if (data != null) {
      Bundle().apply {
        val iter = data.keySetIterator()
        while (iter.hasNextKey()) {
          val key = iter.nextKey()
          when (data.getType(key)) {
            ReadableType.String -> putString(key, data.getString(key))
            ReadableType.Number -> putString(key, data.getDouble(key).toString())
            ReadableType.Boolean -> putString(key, data.getBoolean(key).toString())
            else -> {}
          }
        }
      }
    } else {
      null
    }
    OnetaAlarmNotifier.showPersistentAlarm(context, title, body, extras, forceShadeOnly = true)
  }

  @ReactMethod
  fun stopForegroundAlarm() {
    OnetaAlarmNotifier.stopForegroundRingtone()
  }

  @ReactMethod
  fun cancelAlarm() {
    OnetaAlarmNotifier.cancelPersistentAlarm(context)
  }
}
