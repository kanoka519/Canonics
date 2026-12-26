package com.eqassistant.app;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Insets;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import android.os.Build;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.view.DisplayCutout;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Standalone Android WebView JavaScript Bridge for Canonics (v2.4.10).
 * Extracted from MainActivity to isolate @JavascriptInterface contract,
 * non-blocking SharedPreferences persistence, and whitelisted KV storage.
 */
final class CanonicsBridge {
    private final MainActivity host;

    CanonicsBridge(MainActivity host) {
        this.host = host;
    }

    // === Whitelisted Generic Key-Value Store (v2.5.1: exact legacy SharedPreferences routing) ===
    private static final String PRESETS_PREFS = "eq_saved_presets_prefs";

    private static final Set<String> ALLOWED_STORE_KEYS = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList(
        "presets_json_v1",
        "last_active_eq_v1",
        "custom_albums_json_v1",
        "favorites_json_v1",
        "sort_mode_v1",
        "personal_prior_v1"
    )));

    private static boolean isEqPresetsPrefKey(String key) {
        return "presets_json_v1".equals(key)
            || "last_active_eq_v1".equals(key)
            || "personal_prior_v1".equals(key);
    }

    private String prefsNameForStoreKey(String key) {
        return isEqPresetsPrefKey(key) ? PRESETS_PREFS : MainActivity.PLAYER_PREFS;
    }

    private static String defaultForStoreKey(String key) {
        if ("sort_mode_v1".equals(key)) {
            return "name_asc";
        }
        // Return "" on miss so JS native-bridge.js can fall back to localStorage cleanly
        return "";
    }

    private static String sanitizeStoreValue(String key, String value) {
        if ("sort_mode_v1".equals(key)) {
            if ("name_desc".equals(value) || "recent".equals(value)
                || "folder".equals(value) || "size_desc".equals(value)) {
                return value;
            }
            return "name_asc";
        }
        return value != null ? value : "";
    }

    @JavascriptInterface
    public boolean saveStore(final String key, final String value) {
        if (key == null || !ALLOWED_STORE_KEYS.contains(key)) {
            return false;
        }
        try {
            String safeVal = sanitizeStoreValue(key, value);
            host.getSharedPreferences(prefsNameForStoreKey(key), Context.MODE_PRIVATE)
                .edit()
                .putString(key, safeVal)
                .apply();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    @JavascriptInterface
    public String loadStore(final String key) {
        if (key == null || !ALLOWED_STORE_KEYS.contains(key)) {
            return "";
        }
        try {
            String defVal = defaultForStoreKey(key);
            String targetPrefs = prefsNameForStoreKey(key);
            String raw = host.getSharedPreferences(targetPrefs, Context.MODE_PRIVATE)
                .getString(key, defVal);
            // Auto-migrate any data saved to PLAYER_PREFS during v2.4.10 / v2.5.0 if PRESETS_PREFS is empty
            if (isEqPresetsPrefKey(key) && (raw == null || raw.isEmpty() || "[]".equals(raw.trim()))) {
                String migrated = host.getSharedPreferences(MainActivity.PLAYER_PREFS, Context.MODE_PRIVATE)
                    .getString(key, "");
                if (migrated != null && !migrated.isEmpty() && !"[]".equals(migrated.trim())) {
                    host.getSharedPreferences(PRESETS_PREFS, Context.MODE_PRIVATE)
                        .edit()
                        .putString(key, migrated)
                        .apply();
                    raw = migrated;
                }
            }
            return sanitizeStoreValue(key, raw);
        } catch (Exception e) {
            return defaultForStoreKey(key);
        }
    }

    @JavascriptInterface
    public int getSdkInt() {
        return Build.VERSION.SDK_INT;
    }

    @JavascriptInterface
    public String getGlobalEqStatus() {
        String err = MainActivity.jsonEscape(GlobalEqService.lastError);
        return "{\"running\":" + GlobalEqService.isRunning
            + ",\"mode\":\"" + GlobalEqService.currentMode + "\""
            + ",\"sessions\":" + GlobalEqService.activeSessionCount
            + ",\"sdk\":" + Build.VERSION.SDK_INT
            + ",\"error\":\"" + err + "\"}";
    }

    @JavascriptInterface
    public boolean applyGlobalEq(final String gainsCsv, final float preampDb, final String mode) {
        if (Build.VERSION.SDK_INT < 28) return false;
        final float[] gains = MainActivity.parseGainsCsv(gainsCsv);
        if (gains == null) return false;

        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                host.requestNotifPermissionIfNeeded();
                try {
                    host.getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                        .edit()
                        .putBoolean("last_global_eq_enabled", true)
                        .putString("last_global_eq_csv", gainsCsv != null ? gainsCsv : "")
                        .putFloat("last_global_eq_preamp", MainActivity.sanitizePreamp(preampDb))
                        .putString("last_global_eq_mode", "session".equals(mode) ? "session" : "global")
                        .apply();
                } catch (Exception ignored) {}
                Intent intent = new Intent(host, GlobalEqService.class);
                intent.setAction(GlobalEqService.ACTION_START_OR_UPDATE);
                intent.putExtra(GlobalEqService.EXTRA_GAINS, gains);
                intent.putExtra(GlobalEqService.EXTRA_PREAMP, MainActivity.sanitizePreamp(preampDb));
                intent.putExtra(GlobalEqService.EXTRA_MODE, "session".equals(mode) ? "session" : "global");
                try {
                    if (Build.VERSION.SDK_INT >= 26) host.startForegroundService(intent);
                    else host.startService(intent);
                } catch (Exception e) {
                    Toast.makeText(host, "啟動全域 EQ 失敗：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            }
        });
        return true;
    }

    @JavascriptInterface
    public void stopGlobalEq() {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    host.getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                        .edit()
                        .putBoolean("last_global_eq_enabled", false)
                        .apply();
                } catch (Exception ignored) {}
                Intent intent = new Intent(host, GlobalEqService.class);
                intent.setAction(GlobalEqService.ACTION_STOP);
                try { host.startService(intent); } catch (Exception ignored) {}
            }
        });
    }

    @JavascriptInterface
    public void setInAppAuditionPlaying(final boolean playing) {
        if (playing && MusicPlayerService.isPlaying) {
            host.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent pi = new Intent(host, MusicPlayerService.class);
                    pi.setAction(MusicPlayerService.ACTION_PAUSE);
                    host.startPlayerServiceCompat(pi, false);
                }
            });
        }
        if (!GlobalEqService.isRunning) return;
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Intent intent = new Intent(host, GlobalEqService.class);
                intent.setAction(GlobalEqService.ACTION_SET_AUDITION_PAUSE);
                intent.putExtra(GlobalEqService.EXTRA_PAUSED, playing);
                try { host.startService(intent); } catch (Exception ignored) {}
            }
        });
    }

    // ---- Local Music Player Bridge ----
    @JavascriptInterface
    public void pickMusicFolder() {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                host.requestNotifPermissionIfNeeded();
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                try {
                    host.startActivityForResult(intent, MainActivity.REQ_PICK_MUSIC_FOLDER);
                } catch (Exception e) {
                    Toast.makeText(host, "無法開啟資料夾選取器", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    @JavascriptInterface
    public void pickMusicFiles() {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                host.requestNotifPermissionIfNeeded();
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("audio/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                try {
                    host.startActivityForResult(intent, MainActivity.REQ_PICK_MUSIC_FILES);
                } catch (Exception e) {
                    Toast.makeText(host, "無法開啟音檔選取器", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    @JavascriptInterface
    public String getPlaylistJson() {
        StringBuilder sb = new StringBuilder("[");
        synchronized (MusicPlayerService.playlist) {
            for (int i = 0; i < MusicPlayerService.playlist.size(); i++) {
                if (i > 0) sb.append(',');
                MusicPlayerService.TrackItem t = MusicPlayerService.playlist.get(i);
                sb.append("{\"index\":").append(i)
                  .append(",\"uri\":\"").append(MainActivity.jsonEscape(t.uriString)).append('"')
                  .append(",\"name\":\"").append(MainActivity.jsonEscape(t.name)).append('"')
                  .append(",\"ext\":\"").append(MainActivity.jsonEscape(t.ext)).append('"')
                  .append(",\"folder\":\"").append(MainActivity.jsonEscape(t.folder)).append('"')
                  .append(",\"size\":").append(t.size)
                  .append(",\"lastModified\":").append(t.lastModified).append('}');
            }
        }
        sb.append(']');
        return sb.toString();
    }

    @JavascriptInterface
    public String getActiveQueueJson() {
        StringBuilder sb = new StringBuilder("[");
        synchronized (MusicPlayerService.activeQueue) {
            for (int i = 0; i < MusicPlayerService.activeQueue.size(); i++) {
                if (i > 0) sb.append(',');
                sb.append(MusicPlayerService.activeQueue.get(i));
            }
        }
        sb.append(']');
        return sb.toString();
    }

    @JavascriptInterface
    public String getPlayerState() {
        int count;
        synchronized (MusicPlayerService.playlist) { count = MusicPlayerService.playlist.size(); }
        int qLen;
        synchronized (MusicPlayerService.activeQueue) { qLen = MusicPlayerService.activeQueue.size(); }
        return "{\"playing\":" + MusicPlayerService.isPlaying
            + ",\"prepared\":" + MusicPlayerService.isPrepared
            + ",\"index\":" + MusicPlayerService.currentIndex
            + ",\"uri\":\"" + MainActivity.jsonEscape(MusicPlayerService.currentUri) + "\""
            + ",\"count\":" + count
            + ",\"queueLen\":" + qLen
            + ",\"queuePos\":" + MusicPlayerService.queuePosition
            + ",\"title\":\"" + MainActivity.jsonEscape(MusicPlayerService.currentTitle) + "\""
            + ",\"artist\":\"" + MainActivity.jsonEscape(MusicPlayerService.currentArtist) + "\""
            + ",\"album\":\"" + MainActivity.jsonEscape(MusicPlayerService.currentAlbum) + "\""
            + ",\"format\":\"" + MainActivity.jsonEscape(MusicPlayerService.currentFormat) + "\""
            + ",\"art\":\"" + MainActivity.jsonEscape(MusicPlayerService.currentArtDataUri) + "\""
            + ",\"durationMs\":" + MusicPlayerService.durationMs
            + ",\"positionMs\":" + MusicPlayerService.getLivePositionMs()
            + ",\"playMode\":\"" + MusicPlayerService.playMode + "\""
            + ",\"eqEnabled\":" + MusicPlayerService.eqEnabled
            + ",\"error\":\"" + MainActivity.jsonEscape(MusicPlayerService.lastError) + "\"}";
    }

    @JavascriptInterface
    public void playerPlayIndex(final int index) {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                host.requestNotifPermissionIfNeeded();
                Intent i = new Intent(host, MusicPlayerService.class);
                i.setAction(MusicPlayerService.ACTION_PLAY_INDEX);
                i.putExtra(MusicPlayerService.EXTRA_INDEX, index);
                host.startPlayerServiceCompat(i, true);
            }
        });
    }

    @JavascriptInterface
    public void playerPlayQueue(final String indicesCsv, final int startPos) {
        if (indicesCsv == null || indicesCsv.trim().isEmpty()) return;
        String[] parts = indicesCsv.split(",");
        final int[] q = new int[parts.length];
        try {
            for (int i = 0; i < parts.length; i++) q[i] = Integer.parseInt(parts[i].trim());
        } catch (Exception e) {
            return;
        }
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                host.requestNotifPermissionIfNeeded();
                Intent i = new Intent(host, MusicPlayerService.class);
                i.setAction(MusicPlayerService.ACTION_PLAY_QUEUE);
                i.putExtra(MusicPlayerService.EXTRA_QUEUE, q);
                i.putExtra(MusicPlayerService.EXTRA_QUEUE_POS, startPos);
                host.startPlayerServiceCompat(i, true);
            }
        });
    }

    @JavascriptInterface
    public void playerTogglePlay() {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                host.requestNotifPermissionIfNeeded();
                Intent i = new Intent(host, MusicPlayerService.class);
                i.setAction(MusicPlayerService.ACTION_TOGGLE_PLAY);
                host.startPlayerServiceCompat(i, true);
            }
        });
    }

    @JavascriptInterface
    public void playerNext() {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Intent i = new Intent(host, MusicPlayerService.class);
                i.setAction(MusicPlayerService.ACTION_NEXT);
                host.startPlayerServiceCompat(i, true);
            }
        });
    }

    @JavascriptInterface
    public void playerPrev() {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Intent i = new Intent(host, MusicPlayerService.class);
                i.setAction(MusicPlayerService.ACTION_PREV);
                host.startPlayerServiceCompat(i, true);
            }
        });
    }

    @JavascriptInterface
    public void playerSeek(final int ms) {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Intent i = new Intent(host, MusicPlayerService.class);
                i.setAction(MusicPlayerService.ACTION_SEEK);
                i.putExtra(MusicPlayerService.EXTRA_SEEK_MS, ms);
                host.startPlayerServiceCompat(i, false);
            }
        });
    }

    @JavascriptInterface
    public void playerSetMode(final String mode) {
        final String validMode = ("one".equals(mode) || "shuffle".equals(mode)) ? mode : "order";
        MusicPlayerService.playMode = validMode;
        try {
            host.getSharedPreferences(MainActivity.PLAYER_PREFS, Context.MODE_PRIVATE)
                .edit().putString(MainActivity.KEY_PLAY_MODE, validMode).apply();
        } catch (Exception ignored) {}
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                MainActivity.notifyPlayerStateChanged();
                Intent i = new Intent(host, MusicPlayerService.class);
                i.setAction(MusicPlayerService.ACTION_SET_MODE);
                i.putExtra(MusicPlayerService.EXTRA_PLAY_MODE, validMode);
                host.startPlayerServiceCompat(i, false);
            }
        });
    }

    @JavascriptInterface
    public void playerUpdateEq(final String gainsCsv, final float preampDb, final boolean eqEnabled) {
        final float[] gains = MainActivity.parseGainsCsv(gainsCsv);
        if (gains == null) return;
        MusicPlayerService.sharedGains = gains.clone();
        final float safePreamp = MainActivity.sanitizePreamp(preampDb);
        MusicPlayerService.sharedPreamp = safePreamp;
        MusicPlayerService.eqEnabled = eqEnabled;
        if (!MusicPlayerService.isPrepared) {
            CanonicsPlayerWidgetProvider.requestUpdate(host);
            return;
        }
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Intent i = new Intent(host, MusicPlayerService.class);
                i.setAction(MusicPlayerService.ACTION_UPDATE_EQ);
                i.putExtra(MusicPlayerService.EXTRA_GAINS, gains);
                i.putExtra(MusicPlayerService.EXTRA_PREAMP, safePreamp);
                i.putExtra(MusicPlayerService.EXTRA_EQ_ENABLED, eqEnabled);
                host.startPlayerServiceCompat(i, false);
            }
        });
    }

    @JavascriptInterface
    public void playerStop() {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Intent i = new Intent(host, MusicPlayerService.class);
                i.setAction(MusicPlayerService.ACTION_STOP);
                host.startPlayerServiceCompat(i, false);
            }
        });
    }

    // ---- Persistence Bridges (Presets, Custom Albums, Favorites) ----
    @JavascriptInterface
    public boolean savePresetsJson(final String json) {
        try {
            host.getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                .edit().putString("presets_json_v1", json != null ? json : "[]").apply();
            return true;
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public String loadPresetsJson() {
        try {
            return host.getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                .getString("presets_json_v1", "");
        } catch (Exception e) { return ""; }
    }

    @JavascriptInterface
    public boolean saveLastEqJson(final String json) {
        try {
            host.getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                .edit().putString("last_active_eq_v1", json != null ? json : "").apply();
            return true;
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public String loadLastEqJson() {
        try {
            return host.getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                .getString("last_active_eq_v1", "");
        } catch (Exception e) { return ""; }
    }

    @JavascriptInterface
    public boolean saveCustomAlbumsJson(final String json) {
        try {
            host.getSharedPreferences(MainActivity.PLAYER_PREFS, Context.MODE_PRIVATE)
                .edit().putString(MainActivity.KEY_CUSTOM_ALBUMS, json != null ? json : "[]").apply();
            return true;
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public String loadCustomAlbumsJson() {
        try {
            return host.getSharedPreferences(MainActivity.PLAYER_PREFS, Context.MODE_PRIVATE)
                .getString(MainActivity.KEY_CUSTOM_ALBUMS, "");
        } catch (Exception e) { return ""; }
    }

    @JavascriptInterface
    public boolean saveFavoritesJson(final String json) {
        try {
            host.getSharedPreferences(MainActivity.PLAYER_PREFS, Context.MODE_PRIVATE)
                .edit().putString(MainActivity.KEY_FAVORITES, json != null ? json : "[]").apply();
            return true;
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public String loadFavoritesJson() {
        try {
            return host.getSharedPreferences(MainActivity.PLAYER_PREFS, Context.MODE_PRIVATE)
                .getString(MainActivity.KEY_FAVORITES, "");
        } catch (Exception e) { return ""; }
    }


    @JavascriptInterface
    public boolean saveSortMode(final String mode) {
        final String valid = ("name_desc".equals(mode) || "recent".equals(mode)
            || "folder".equals(mode) || "size_desc".equals(mode)) ? mode : "name_asc";
        try {
            host.getSharedPreferences(MainActivity.PLAYER_PREFS, Context.MODE_PRIVATE)
                .edit().putString(MainActivity.KEY_SORT_MODE, valid).apply();
            return true;
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public String loadSortMode() {
        try {
            String m = host.getSharedPreferences(MainActivity.PLAYER_PREFS, Context.MODE_PRIVATE)
                .getString(MainActivity.KEY_SORT_MODE, "name_asc");
            if ("name_desc".equals(m) || "recent".equals(m)
                || "folder".equals(m) || "size_desc".equals(m)) {
                return m;
            }
            return "name_asc";
        } catch (Exception e) { return "name_asc"; }
    }

    @JavascriptInterface
    public boolean getScanFilterEnabled() {
        return host.isScanFilterEnabled();
    }

    @JavascriptInterface
    public boolean setScanFilterEnabled(final boolean enabled) {
        try {
            host.getSharedPreferences(MainActivity.PLAYER_PREFS, Context.MODE_PRIVATE)
                .edit().putBoolean(MainActivity.KEY_SCAN_FILTER_ENABLED, enabled).apply();
            return true;
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public String getListeningStatsJson() {
        return ListeningStatsStore.getStatsJson(host);
    }

    @JavascriptInterface
    public boolean clearListeningStats() {
        return ListeningStatsStore.clearAll(host);
    }

    @JavascriptInterface
    public boolean playerRescanSavedFolder() {
        try {
            final String savedTree = host.getSharedPreferences(MainActivity.PLAYER_PREFS, Context.MODE_PRIVATE)
                .getString(MainActivity.KEY_FOLDER_URI, "");
            if (savedTree == null || savedTree.isEmpty()) {
                return false;
            }
            host.scanMusicTreeUri(Uri.parse(savedTree), true);
            return true;
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public boolean copyText(final String text) {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    ClipboardManager cm = (ClipboardManager) host.getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("EQ Config", text));
                } catch (Exception ignored) {}
            }
        });
        return true;
    }

    @JavascriptInterface
    public boolean savePersonalPriorJson(final String json) {
        try {
            host.getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                .edit().putString("personal_prior_v1", json != null ? json : "").apply();
            return true;
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public String loadPersonalPriorJson() {
        try {
            return host.getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                .getString("personal_prior_v1", "");
        } catch (Exception e) { return ""; }
    }

    @JavascriptInterface
    public String getAudioOutputDeviceJson() {
        return host.detectAudioOutputDeviceJson();
    }

    @JavascriptInterface
    public void saveExportFile(final String filename, final String content) {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                host.pendingExportName = (filename != null && !filename.isEmpty()) ? filename : "headphone_eq.txt";
                host.pendingExportContent = (content != null) ? content : "";
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(host.pendingExportName.endsWith(".json") ? "application/json" : "text/plain");
                intent.putExtra(Intent.EXTRA_TITLE, host.pendingExportName);
                try {
                    host.startActivityForResult(intent, MainActivity.REQ_SAVE_EXPORT);
                } catch (Exception e) {
                    host.pendingExportContent = null;
                    Toast.makeText(host, "無法開啟儲存對話框", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    @JavascriptInterface
    public String loadBuiltinAudioBase64(final String trackId) {
        final String assetPath;
        if ("pop".equals(trackId)) {
            assetPath = "audio/pop.mp3";
        } else if ("bass".equals(trackId)) {
            assetPath = "audio/bass.mp3";
        } else if ("acoustic".equals(trackId)) {
            assetPath = "audio/acoustic.mp3";
        } else {
            return "";
        }
        InputStream in = null;
        try {
            in = host.getAssets().open(assetPath);
            ByteArrayOutputStream baos = new ByteArrayOutputStream(1350000);
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            return Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        } finally {
            if (in != null) {
                try { in.close(); } catch (Exception ignored) {}
            }
        }
    }
}
