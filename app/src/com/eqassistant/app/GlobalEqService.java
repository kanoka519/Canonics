package com.eqassistant.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.media.audiofx.AudioEffect;
import android.media.audiofx.DynamicsProcessing;
import android.os.Build;
import android.os.IBinder;

import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;

public class GlobalEqService extends Service {
    public static final String ACTION_START_OR_UPDATE = "com.eqassistant.app.ACTION_START_OR_UPDATE";
    public static final String ACTION_STOP = "com.eqassistant.app.ACTION_STOP";
    public static final String ACTION_SET_AUDITION_PAUSE = "com.eqassistant.app.ACTION_SET_AUDITION_PAUSE";

    public static final String EXTRA_GAINS = "gains";
    public static final String EXTRA_PREAMP = "preamp";
    public static final String EXTRA_MODE = "mode"; // "global" | "session"
    public static final String EXTRA_PAUSED = "paused";

    private static final String CHANNEL_ID = "eq_global_channel";
    private static final int NOTIF_ID = 4001;
    private static final String PREFS_NAME = "eq_global_prefs";

    // Exact geometric-mean upper cutoffs centering each band on ISO 10-band frequencies:
    // 31.25, 62.5, 125, 250, 500, 1000, 2000, 4000, 8000, 16000 Hz
    private static final float[] BAND_UPPER_CUTOFFS = new float[] {
        44.2f, 88.4f, 176.8f, 353.6f, 707.1f,
        1414.2f, 2828.4f, 5656.9f, 11313.7f, 20000.0f
    };

    public static volatile boolean isRunning = false;
    public static volatile String currentMode = "global";
    public static volatile String lastError = "";
    public static volatile int activeSessionCount = 0;

    private float[] currentGains = new float[10];
    private float currentPreamp = -0.5f;
    private boolean pausedForInAppAudition = false;

    private DynamicsProcessing globalEffect = null;
    private final Map<Integer, DynamicsProcessing> sessionEffects = new HashMap<Integer, DynamicsProcessing>();
    private boolean receiverRegistered = false;

    private final BroadcastReceiver sessionReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null || Build.VERSION.SDK_INT < 28) return;
            String action = intent.getAction();
            int sessionId = intent.getIntExtra(AudioEffect.EXTRA_AUDIO_SESSION, -1);
            String pkg = intent.getStringExtra(AudioEffect.EXTRA_PACKAGE_NAME);
            if (sessionId <= 0) return;
            // Never attach to our own WebView audition session
            if (getPackageName().equals(pkg)) return;

            if (AudioEffect.ACTION_OPEN_AUDIO_EFFECT_CONTROL_SESSION.equals(action)) {
                if ("session".equals(currentMode)) {
                    attachToSession(sessionId);
                    updateNotification();
                    MainActivity.notifyGlobalEqStatusChanged();
                }
            } else if (AudioEffect.ACTION_CLOSE_AUDIO_EFFECT_CONTROL_SESSION.equals(action)) {
                detachFromSession(sessionId);
                updateNotification();
                MainActivity.notifyGlobalEqStatusChanged();
            }
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        registerSessionReceiver();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "手機全域 10 段 EQ 服務",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("維持耳機 EQ 在背景套用至其他音樂應用程式");
            ch.setShowBadge(false);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    private void registerSessionReceiver() {
        if (receiverRegistered) return;
        IntentFilter filter = new IntentFilter();
        filter.addAction(AudioEffect.ACTION_OPEN_AUDIO_EFFECT_CONTROL_SESSION);
        filter.addAction(AudioEffect.ACTION_CLOSE_AUDIO_EFFECT_CONTROL_SESSION);
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(sessionReceiver, filter, Context.RECEIVER_EXPORTED);
            } else {
                registerReceiver(sessionReceiver, filter);
            }
            receiverRegistered = true;
        } catch (Exception ignored) {}
    }

    private void saveStateToPrefs(boolean active) {
        try {
            SharedPreferences.Editor ed = getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit();
            ed.putBoolean("active", active);
            ed.putFloat("preamp", currentPreamp);
            ed.putString("mode", currentMode);
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 10; i++) {
                if (i > 0) sb.append(',');
                sb.append(String.format(Locale.US, "%.2f", currentGains[i]));
            }
            ed.putString("gains", sb.toString());
            ed.apply();
        } catch (Exception ignored) {}
    }

    private boolean restoreStateFromPrefs() {
        try {
            SharedPreferences sp = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            if (!sp.getBoolean("active", false)) return false;
            float savedPre = sp.getFloat("preamp", -0.5f);
            currentPreamp = (Float.isNaN(savedPre) || Float.isInfinite(savedPre)) ? -0.5f : Math.max(-18.0f, Math.min(0.0f, savedPre));
            String m = sp.getString("mode", "global");
            currentMode = "session".equals(m) ? "session" : "global";
            String csv = sp.getString("gains", "");
            if (csv != null && !csv.isEmpty()) {
                String[] parts = csv.split(",");
                if (parts.length == 10) {
                    for (int i = 0; i < 10; i++) {
                        float v = Float.parseFloat(parts[i].trim());
                        currentGains[i] = (Float.isNaN(v) || Float.isInfinite(v)) ? 0.0f : Math.max(-12.0f, Math.min(12.0f, v));
                    }
                }
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            // System restarted a START_STICKY service after process eviction
            if (Build.VERSION.SDK_INT >= 28 && restoreStateFromPrefs()) {
                pausedForInAppAudition = false;
                isRunning = true;
                lastError = "";
                startMediaForeground();
                applyCurrentModeEffects();
                updateNotification();
                MainActivity.notifyGlobalEqStatusChanged();
                return START_STICKY;
            }
            stopSelf();
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_STOP.equals(action)) {
            saveStateToPrefs(false);
            try {
                getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                    .edit().putBoolean("last_global_eq_enabled", false).apply();
            } catch (Exception ignored) {}
            releaseAllEffects();
            isRunning = false;
            pausedForInAppAudition = false;
            lastError = "";
            stopForeground(true);
            stopSelf();
            MainActivity.notifyGlobalEqStatusChanged();
            return START_NOT_STICKY;
        }

        if (ACTION_SET_AUDITION_PAUSE.equals(action)) {
            if (!isRunning) return START_NOT_STICKY;
            pausedForInAppAudition = intent.getBooleanExtra(EXTRA_PAUSED, false);
            applyEnabledStateToAll();
            updateNotification();
            return START_STICKY;
        }

        // ACTION_START_OR_UPDATE (may be launched via startForegroundService on API 26+)
        // Always enter foreground immediately to prevent ForegroundServiceDidNotStartInTimeException
        pausedForInAppAudition = MusicPlayerService.isPlaying;
        startMediaForeground();

        if (Build.VERSION.SDK_INT < 28) {
            lastError = "全域 10 段 EQ 需要 Android 9 (API 28) 以上版本";
            isRunning = false;
            stopForeground(true);
            stopSelf();
            MainActivity.notifyGlobalEqStatusChanged();
            return START_NOT_STICKY;
        }

        float[] gains = intent.getFloatArrayExtra(EXTRA_GAINS);
        if (gains != null && gains.length == 10) {
            System.arraycopy(gains, 0, currentGains, 0, 10);
        }
        float rawPre = intent.getFloatExtra(EXTRA_PREAMP, -0.5f);
        currentPreamp = (Float.isNaN(rawPre) || Float.isInfinite(rawPre)) ? -0.5f : Math.max(-18.0f, Math.min(0.0f, rawPre));
        String newMode = intent.getStringExtra(EXTRA_MODE);
        if (newMode != null && ("global".equals(newMode) || "session".equals(newMode))) {
            if (!newMode.equals(currentMode)) {
                releaseAllEffects();
                currentMode = newMode;
            }
        }

        isRunning = true;
        lastError = "";
        saveStateToPrefs(true);
        applyCurrentModeEffects();
        updateNotification();
        MainActivity.notifyGlobalEqStatusChanged();
        return START_STICKY;
    }

    private void applyCurrentModeEffects() {
        if ("global".equals(currentMode)) {
            releaseSessionEffects();
            ensureGlobalEffect();
        } else {
            releaseGlobalEffect();
            applyParamsToAllSessions();
        }
    }

    private DynamicsProcessing createConfiguredDp(int audioSessionId) {
        if (Build.VERSION.SDK_INT < 28) return null;
        DynamicsProcessing.Config.Builder cb = new DynamicsProcessing.Config.Builder(
            DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION,
            2,      // stereo channels
            true,   // preEqInUse
            10,     // 10 ISO bands
            false,  // mbcInUse
            0,
            false,  // postEqInUse
            0,
            true    // limiterInUse (hardware anti-clipping ceiling)
        );
        DynamicsProcessing.Config cfg = cb.build();
        DynamicsProcessing dp = new DynamicsProcessing(0, audioSessionId, cfg);
        int rc = applyParamsToDp(dp);
        if (!pausedForInAppAudition && rc != AudioEffect.SUCCESS) {
            lastError = "系統拒絕啟用全域音效（代碼 " + rc + "），請先關閉手機內建杜比/音效，或改切「串流攔截模式」";
        }
        return dp;
    }

    private int applyParamsToDp(DynamicsProcessing dp) {
        if (dp == null || Build.VERSION.SDK_INT < 28) return AudioEffect.ERROR;
        dp.setInputGainAllChannelsTo(currentPreamp);

        DynamicsProcessing.Eq eq = new DynamicsProcessing.Eq(true, true, 10);
        for (int i = 0; i < 10; i++) {
            float rawG = currentGains[i];
            float g = (Float.isNaN(rawG) || Float.isInfinite(rawG)) ? 0.0f : Math.max(-12.0f, Math.min(12.0f, rawG));
            DynamicsProcessing.EqBand band = new DynamicsProcessing.EqBand(true, BAND_UPPER_CUTOFFS[i], g);
            eq.setBand(i, band);
        }
        dp.setPreEqAllChannelsTo(eq);

        DynamicsProcessing.Limiter lim = new DynamicsProcessing.Limiter(
            true, true, 0,
            2.0f,   // attackTime ms
            60.0f,  // releaseTime ms
            10.0f,  // ratio
            -1.0f,  // threshold dB
            0.0f    // postGain dB
        );
        dp.setLimiterAllChannelsTo(lim);
        return dp.setEnabled(!pausedForInAppAudition);
    }

    private void ensureGlobalEffect() {
        try {
            if (globalEffect == null) {
                globalEffect = createConfiguredDp(0);
            } else {
                int rc = applyParamsToDp(globalEffect);
                if (!pausedForInAppAudition && rc != AudioEffect.SUCCESS) {
                    lastError = "系統拒絕更新全域音效（代碼 " + rc + "），請先關閉手機內建杜比/音效，或改切「串流攔截模式」";
                }
            }
            activeSessionCount = (globalEffect != null) ? 1 : 0;
        } catch (Exception e) {
            releaseGlobalEffect();
            activeSessionCount = 0;
            lastError = "此機型限制全域 session 0（" + e.getClass().getSimpleName() + "），建議改切「串流攔截模式」";
        }
    }

    private void attachToSession(int sessionId) {
        try {
            DynamicsProcessing existing = sessionEffects.get(sessionId);
            if (existing == null) {
                DynamicsProcessing dp = createConfiguredDp(sessionId);
                if (dp != null) {
                    sessionEffects.put(sessionId, dp);
                }
            } else {
                applyParamsToDp(existing);
            }
            activeSessionCount = sessionEffects.size();
        } catch (Exception ignored) {}
    }

    private void detachFromSession(int sessionId) {
        DynamicsProcessing dp = sessionEffects.remove(sessionId);
        if (dp != null) {
            try { dp.setEnabled(false); dp.release(); } catch (Exception ignored) {}
        }
        activeSessionCount = sessionEffects.size();
    }

    private void applyParamsToAllSessions() {
        Iterator<Map.Entry<Integer, DynamicsProcessing>> it = sessionEffects.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<Integer, DynamicsProcessing> entry = it.next();
            try {
                applyParamsToDp(entry.getValue());
            } catch (Exception e) {
                try { entry.getValue().release(); } catch (Exception ignored) {}
                it.remove();
            }
        }
        activeSessionCount = sessionEffects.size();
    }

    private void applyEnabledStateToAll() {
        if (Build.VERSION.SDK_INT < 28) return;
        if (globalEffect != null) {
            try { globalEffect.setEnabled(!pausedForInAppAudition); } catch (Exception ignored) {}
        }
        for (DynamicsProcessing dp : sessionEffects.values()) {
            try { dp.setEnabled(!pausedForInAppAudition); } catch (Exception ignored) {}
        }
    }

    private void releaseGlobalEffect() {
        if (globalEffect != null) {
            try { globalEffect.setEnabled(false); globalEffect.release(); } catch (Exception ignored) {}
            globalEffect = null;
        }
    }

    private void releaseSessionEffects() {
        for (DynamicsProcessing dp : sessionEffects.values()) {
            try { dp.setEnabled(false); dp.release(); } catch (Exception ignored) {}
        }
        sessionEffects.clear();
    }

    private void releaseAllEffects() {
        releaseGlobalEffect();
        releaseSessionEffects();
        activeSessionCount = 0;
    }

    private void startMediaForeground() {
        Notification n = buildNotification();
        if (Build.VERSION.SDK_INT >= 29) {
            try { startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK); } catch (Exception ignoredFgEx) { /* Android 12+ background fg guard */ }
        } else {
            try { startForeground(NOTIF_ID, n); } catch (Exception ignoredFgEx) { /* Android 12+ background fg guard */ }
        }
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) piFlags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent contentPi = PendingIntent.getActivity(this, 0, openIntent, piFlags);

        Intent stopIntent = new Intent(this, GlobalEqService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 1, stopIntent, piFlags);

        String title = pausedForInAppAudition
            ? "耳機全域 EQ（App 內試聽時自動暫停）"
            : "耳機全域 10 段 EQ 運行中";
        String text;
        if (pausedForInAppAudition) {
            text = "正在 App 內進行 Web Audio 試聽，暫停全域 EQ 以免雙重疊加";
        } else if ("global".equals(currentMode)) {
            text = String.format(Locale.US, "全域混音模式 · Preamp %.1f dB（請先將手機內建音效還原預設）", currentPreamp);
        } else {
            text = String.format(Locale.US, "串流攔截模式（已掛載 %d 個播放器）· Preamp %.1f dB", activeSessionCount, currentPreamp);
        }

        Notification.Builder nb = (Build.VERSION.SDK_INT >= 26)
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);
        nb.setContentTitle(title)
          .setContentText(text)
          .setSmallIcon(R.mipmap.ic_launcher)
          .setOngoing(true)
          .setContentIntent(contentPi)
          .addAction(0, "關閉全域 EQ", stopPi);
        return nb.build();
    }

    private void updateNotification() {
        if (!isRunning) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIF_ID, buildNotification());
        }
    }

    @Override
    public void onDestroy() {
        releaseAllEffects();
        if (receiverRegistered) {
            try { unregisterReceiver(sessionReceiver); } catch (Exception ignored) {}
            receiverRegistered = false;
        }
        isRunning = false;
        MainActivity.notifyGlobalEqStatusChanged();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
