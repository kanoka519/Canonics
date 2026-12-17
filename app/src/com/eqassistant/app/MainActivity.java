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
import android.view.DisplayCutout;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebResourceRequest;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;

public class MainActivity extends Activity {
    private static final int REQ_PICK_AUDIO = 1001;
    private static final int REQ_SAVE_EXPORT = 1002;
    private static final int REQ_NOTIF_PERM = 1003;
    private static final int REQ_PICK_MUSIC_FOLDER = 1004;
    private static final int REQ_PICK_MUSIC_FILES = 1005;

    private static final String PLAYER_PREFS = "eq_local_player_prefs";
    private static final String KEY_FOLDER_URI = "music_folder_uri";
    private static final String KEY_CUSTOM_ALBUMS = "custom_albums_json_v1";
    private static final String KEY_FAVORITES = "favorites_json_v1";
    private static final String KEY_SCAN_FILTER_ENABLED = "scan_filter_enabled_v1";
    private static final String KEY_PLAY_MODE = "play_mode_v1";
    private static final String KEY_SORT_MODE = "sort_mode_v1";

    private static WeakReference<MainActivity> activeInstance = null;

    private WebView webView;
    private AudioDeviceCallback audioDeviceCallback;
    private ValueCallback<Uri[]> filePathCallback;
    private String pendingExportContent = null;
    private String pendingExportName = null;
    private long lastBackPressMs = 0L;
    private int safeTopDp = 0;
    private int safeBottomDp = 0;
    private int safeLeftDp = 0;
    private int safeRightDp = 0;
    private Object backInvokedCallbackObj = null;

    public static void notifyGlobalEqStatusChanged() {
        WeakReference<MainActivity> ref = activeInstance;
        final MainActivity act = (ref != null) ? ref.get() : null;
        if (act == null || act.isFinishing()) return;
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (act.webView != null) {
                    act.webView.evaluateJavascript(
                        "if (typeof refreshGlobalEqUI === 'function') refreshGlobalEqUI();",
                        null
                    );
                }
            }
        });
    }

    public static void notifyPlayerStateChanged() {
        WeakReference<MainActivity> ref = activeInstance;
        final MainActivity act = (ref != null) ? ref.get() : null;
        if (act == null || act.isFinishing()) return;
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (act.webView != null) {
                    act.webView.evaluateJavascript(
                        "if (typeof window.refreshLocalPlayerUI === 'function') window.refreshLocalPlayerUI();",
                        null
                    );
                }
            }
        });
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        activeInstance = new WeakReference<MainActivity>(this);

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF000000);
        setContentView(webView);

        enableEdgeToEdgeWindow();
        attachSafeAreaInsetsListener();
        registerPredictiveBackIfSupported();
        restoreLastGlobalEqOnLaunch();

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setGeolocationEnabled(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                audioDeviceCallback = new AudioDeviceCallback() {
                    @Override
                    public void onAudioDevicesAdded(AudioDeviceInfo[] addedDevices) {
                        notifyWebAudioDeviceChanged();
                    }
                    @Override
                    public void onAudioDevicesRemoved(AudioDeviceInfo[] removedDevices) {
                        notifyWebAudioDeviceChanged();
                    }
                };
                am.registerAudioDeviceCallback(audioDeviceCallback, null);
            }
        } catch (Exception ignored) {}
        webView.setWebViewClient(new WebViewClient() {
            private boolean isAllowedAppUrl(String url) {
                return url != null && url.startsWith("file:///android_asset/index.html");
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String u = (request != null && request.getUrl() != null) ? request.getUrl().toString() : null;
                return !isAllowedAppUrl(u);
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return !isAllowedAppUrl(url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                pushSafeAreaInsetsToWeb();
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                    filePathCallback = null;
                }
                filePathCallback = callback;

                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                try {
                    startActivityForResult(intent, REQ_PICK_AUDIO);
                    return true;
                } catch (Exception e) {
                    if (filePathCallback != null) {
                        filePathCallback.onReceiveValue(null);
                        filePathCallback = null;
                    }
                    Toast.makeText(MainActivity.this, "無法開啟檔案選取器", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }
        });

        // Restore persisted playback mode (order | one | shuffle) before WebView loads
        try {
            String savedPlayMode = getSharedPreferences(PLAYER_PREFS, MODE_PRIVATE).getString(KEY_PLAY_MODE, "order");
            if ("order".equals(savedPlayMode) || "one".equals(savedPlayMode) || "shuffle".equals(savedPlayMode)) {
                MusicPlayerService.playMode = savedPlayMode;
            }
        } catch (Exception ignored) {}

        webView.loadUrl("file:///android_asset/index.html");

        // Restore previously selected music folder in background if playlist is empty
        if (MusicPlayerService.playlist.isEmpty()) {
            SharedPreferences sp = getSharedPreferences(PLAYER_PREFS, MODE_PRIVATE);
            final String savedTree = sp.getString(KEY_FOLDER_URI, "");
            if (savedTree != null && !savedTree.isEmpty()) {
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        scanMusicTreeUri(Uri.parse(savedTree), false);
                    }
                }).start();
            }
        }
    }

    private void restoreLastGlobalEqOnLaunch() {
        if (Build.VERSION.SDK_INT < 28) return;
        try {
            SharedPreferences sp = getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE);
            boolean enabled = sp.getBoolean("last_global_eq_enabled", false);
            if (!enabled || GlobalEqService.isRunning) return;
            String csv = sp.getString("last_global_eq_csv", "");
            float[] gains = parseGainsCsv(csv);
            if (gains == null) return;
            float preampDb = sp.getFloat("last_global_eq_preamp", 0f);
            String mode = sp.getString("last_global_eq_mode", "global");
            Intent intent = new Intent(MainActivity.this, GlobalEqService.class);
            intent.setAction(GlobalEqService.ACTION_START_OR_UPDATE);
            intent.putExtra(GlobalEqService.EXTRA_GAINS, gains);
            intent.putExtra(GlobalEqService.EXTRA_PREAMP, sanitizePreamp(preampDb));
            intent.putExtra(GlobalEqService.EXTRA_MODE, "session".equals(mode) ? "session" : "global");
            if (Build.VERSION.SDK_INT >= 26) {
                startForegroundService(intent);
            } else {
                startService(intent);
            }
        } catch (Exception ignored) {}
    }

    private void enableEdgeToEdgeWindow() {
        try {
            final Window window = getWindow();
            if (window == null) return;
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= 28) {
                WindowManager.LayoutParams lp = window.getAttributes();
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                window.setAttributes(lp);
            }
            if (Build.VERSION.SDK_INT >= 29) {
                window.setNavigationBarContrastEnforced(false);
                window.setStatusBarContrastEnforced(false);
            }
            if (Build.VERSION.SDK_INT >= 30) {
                window.setDecorFitsSystemWindows(false);
                if (webView != null) {
                    webView.post(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                WindowInsetsController ctrl = window.getInsetsController();
                                if (ctrl != null) {
                                    ctrl.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS);
                                    ctrl.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
                                }
                            } catch (Throwable ignored) {}
                        }
                    });
                }
            } else {
                window.getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                );
            }
        } catch (Throwable ignored) {}
    }

    private void attachSafeAreaInsetsListener() {
        try {
            if (webView == null) return;
            webView.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    try {
                        float density = getResources().getDisplayMetrics().density;
                        if (density <= 0f) density = 1f;
                        int topPx = 0, bottomPx = 0, leftPx = 0, rightPx = 0;
                        if (Build.VERSION.SDK_INT >= 30) {
                            Insets sys = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                            topPx = sys.top;
                            bottomPx = sys.bottom;
                            leftPx = sys.left;
                            rightPx = sys.right;
                        } else {
                            topPx = insets.getSystemWindowInsetTop();
                            bottomPx = insets.getSystemWindowInsetBottom();
                            leftPx = insets.getSystemWindowInsetLeft();
                            rightPx = insets.getSystemWindowInsetRight();
                            if (Build.VERSION.SDK_INT >= 28) {
                                DisplayCutout cutout = insets.getDisplayCutout();
                                if (cutout != null) {
                                    topPx = Math.max(topPx, cutout.getSafeInsetTop());
                                    bottomPx = Math.max(bottomPx, cutout.getSafeInsetBottom());
                                    leftPx = Math.max(leftPx, cutout.getSafeInsetLeft());
                                    rightPx = Math.max(rightPx, cutout.getSafeInsetRight());
                                }
                            }
                        }
                        safeTopDp = Math.round(topPx / density);
                        safeBottomDp = Math.round(bottomPx / density);
                        safeLeftDp = Math.round(leftPx / density);
                        safeRightDp = Math.round(rightPx / density);
                        pushSafeAreaInsetsToWeb();
                    } catch (Throwable ignored) {}
                    return v.onApplyWindowInsets(insets);
                }
            });
            webView.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (webView != null) webView.requestApplyInsets();
                    } catch (Throwable ignored) {}
                }
            });
        } catch (Throwable ignored) {}
    }

    private void pushSafeAreaInsetsToWeb() {
        if (webView == null) return;
        final String js = "if (typeof window.__applySafeAreaInsets === 'function') "
            + "window.__applySafeAreaInsets(" + safeTopDp + "," + safeBottomDp + "," + safeLeftDp + "," + safeRightDp + ");";
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView != null) {
                    webView.evaluateJavascript(js, null);
                }
            }
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        activeInstance = new WeakReference<MainActivity>(this);
        notifyGlobalEqStatusChanged();
        notifyWebAudioDeviceChanged();
        notifyPlayerStateChanged();
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (GlobalEqService.isRunning && !MusicPlayerService.isPlaying) {
            Intent i = new Intent(this, GlobalEqService.class);
            i.setAction(GlobalEqService.ACTION_SET_AUDITION_PAUSE);
            i.putExtra(GlobalEqService.EXTRA_PAUSED, false);
            try { startService(i); } catch (Exception ignored) {}
        }
    }

    private void requestNotifPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIF_PERM);
            }
        }
    }

    private void startPlayerServiceCompat(Intent intent, boolean foreground) {
        try {
            if (foreground && Build.VERSION.SDK_INT >= 26) {
                startForegroundService(intent);
            } else {
                startService(intent);
            }
        } catch (Exception e) {
            Toast.makeText(MainActivity.this, "播放器服務啟動失敗：" + e.getMessage(), Toast.LENGTH_SHORT).show();
        }
    }

    private static String jsonEscape(String s) {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder(s.length() + 8);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\') sb.append("\\\\");
            else if (c == '"') sb.append("\\\"");
            else if (c == '\n') sb.append("\\n");
            else if (c == '\r') sb.append("\\r");
            else if (c == '\t') sb.append("\\t");
            else sb.append(c);
        }
        return sb.toString();
    }

    private static String extractAudioExt(String displayName) {
        if (displayName == null) return "";
        int dot = displayName.lastIndexOf('.');
        if (dot <= 0 || dot == displayName.length() - 1) return "";
        String ext = displayName.substring(dot + 1).toLowerCase(Locale.US);
        if ("flac".equals(ext) || "mp3".equals(ext) || "wav".equals(ext)
            || "m4a".equals(ext) || "aac".equals(ext) || "ogg".equals(ext)
            || "opus".equals(ext) || "alac".equals(ext)) {
            return ext;
        }
        return "";
    }

    private static final long MIN_MUSIC_SIZE_BYTES = 400L * 1024L;          // Filter out < 400 KB chimes/voice clips
    private static final long DURATION_CHECK_CEILING_BYTES = 1536L * 1024L; // Fast duration check for 400KB - 1.5MB clips
    private static final long MIN_MUSIC_DURATION_MS = 45000L;               // Filter out clips shorter than 45 seconds

    private boolean isScanFilterEnabled() {
        try {
            return getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE)
                .getBoolean(KEY_SCAN_FILTER_ENABLED, true);
        } catch (Exception e) {
            return true;
        }
    }

    private static boolean isExcludedNonMusicFolder(String folderName) {
        if (folderName == null) return true;
        String lower = folderName.toLowerCase(Locale.US).trim();
        return lower.startsWith(".")
            || "ringtones".equals(lower)
            || "notifications".equals(lower)
            || "alarms".equals(lower)
            || "recordings".equals(lower)
            || "callrecord".equals(lower)
            || "call_rec".equals(lower)
            || "voice".equals(lower)
            || "voices".equals(lower)
            || "whatsapp voice notes".equals(lower)
            || "android".equals(lower);
    }

    private boolean isShortAudioClip(Uri docUri) {
        MediaMetadataRetriever mmr = null;
        try {
            mmr = new MediaMetadataRetriever();
            mmr.setDataSource(getApplicationContext(), docUri);
            String durStr = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (durStr != null && !durStr.isEmpty()) {
                long durMs = Long.parseLong(durStr.trim());
                return durMs > 0 && durMs < MIN_MUSIC_DURATION_MS;
            }
        } catch (Exception ignored) {
        } finally {
            if (mmr != null) {
                try { mmr.release(); } catch (Exception ignored) {}
            }
        }
        return false;
    }

    private void scanMusicTreeUri(Uri treeUri, final boolean notifyToast) {
        final List<MusicPlayerService.TrackItem> found = new ArrayList<MusicPlayerService.TrackItem>();
        final int[] skippedCount = new int[] { 0 };
        try {
            String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
            scanFolderDocId(treeUri, rootDocId, "", found, skippedCount, 0);
            Collections.sort(found, new Comparator<MusicPlayerService.TrackItem>() {
                @Override
                public int compare(MusicPlayerService.TrackItem a, MusicPlayerService.TrackItem b) {
                    return a.name.compareToIgnoreCase(b.name);
                }
            });
        } catch (Exception e) {
            if (notifyToast) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        Toast.makeText(MainActivity.this, "讀取音樂資料夾失敗", Toast.LENGTH_SHORT).show();
                    }
                });
            }
            return;
        }

        synchronized (MusicPlayerService.playlist) {
            MusicPlayerService.playlist.clear();
            MusicPlayerService.playlist.addAll(found);
            if (MusicPlayerService.currentIndex >= found.size()) {
                MusicPlayerService.currentIndex = -1;
            }
        }
        MusicPlayerService.restoreLastTrackIfIdle(MainActivity.this);
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (notifyToast) {
                    String msg = "已載入 " + found.size() + " 首音樂";
                    if (skippedCount[0] > 0) {
                        msg += "（已自動過濾 " + skippedCount[0] + " 個過小／過短音檔）";
                    }
                    Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show();
                }
                if (webView != null) {
                    webView.evaluateJavascript(
                        "if (typeof window.onLocalPlaylistLoaded === 'function') window.onLocalPlaylistLoaded();",
                        null
                    );
                }
            }
        });
    }

    private void scanFolderDocId(Uri treeUri, String parentDocId, String relFolder, List<MusicPlayerService.TrackItem> out, int[] skippedCount, int depth) {
        // Deep recursive scan up to 6 subfolder levels, capped at 5000 tracks
        if (depth > 6 || out.size() >= 5000) return;
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        Cursor c = null;
        try {
            c = getContentResolver().query(
                childrenUri,
                new String[] {
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE,
                    DocumentsContract.Document.COLUMN_SIZE,
                    DocumentsContract.Document.COLUMN_LAST_MODIFIED
                },
                null, null, null
            );
            if (c == null) return;
            while (c.moveToNext() && out.size() < 5000) {
                String docId = c.getString(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                long size = c.isNull(3) ? 0L : c.getLong(3);
                long mod = c.isNull(4) ? 0L : c.getLong(4);
                if (name == null || name.startsWith(".")) continue;
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if (isExcludedNonMusicFolder(name)) continue;
                    String nextRel = relFolder.isEmpty() ? name : (relFolder + " / " + name);
                    scanFolderDocId(treeUri, docId, nextRel, out, skippedCount, depth + 1);
                } else {
                    String ext = extractAudioExt(name);
                    if (!ext.isEmpty()) {
                        boolean filterOn = isScanFilterEnabled();
                        // Filter 1: Skip tiny non-music audio files (< 400 KB)
                        if (filterOn && size > 0L && size < MIN_MUSIC_SIZE_BYTES) {
                            skippedCount[0]++;
                            continue;
                        }
                        Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                        // Filter 2: For borderline files (400 KB - 1.5 MB), verify duration >= 45s
                        if (filterOn && (size == 0L || size < DURATION_CHECK_CEILING_BYTES)) {
                            if (isShortAudioClip(docUri)) {
                                skippedCount[0]++;
                                continue;
                            }
                        }
                        out.add(new MusicPlayerService.TrackItem(
                            docUri.toString(),
                            name,
                            ext,
                            relFolder.isEmpty() ? "根目錄" : relFolder,
                            size,
                            mod
                        ));
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) {
                try { c.close(); } catch (Exception ignored) {}
            }
        }
    }

    private String queryDisplayName(Uri uri) {
        Cursor c = null;
        try {
            c = getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null);
            if (c != null && c.moveToFirst()) {
                return c.getString(0);
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) {
                try { c.close(); } catch (Exception ignored) {}
            }
        }
        String last = uri.getLastPathSegment();
        return last != null ? last : "audio_track";
    }

    private class AndroidBridge {
        @JavascriptInterface
        public int getSdkInt() {
            return Build.VERSION.SDK_INT;
        }

        @JavascriptInterface
        public String getGlobalEqStatus() {
            String err = jsonEscape(GlobalEqService.lastError);
            return "{\"running\":" + GlobalEqService.isRunning
                + ",\"mode\":\"" + GlobalEqService.currentMode + "\""
                + ",\"sessions\":" + GlobalEqService.activeSessionCount
                + ",\"sdk\":" + Build.VERSION.SDK_INT
                + ",\"error\":\"" + err + "\"}";
        }

        @JavascriptInterface
        public boolean applyGlobalEq(final String gainsCsv, final float preampDb, final String mode) {
            if (Build.VERSION.SDK_INT < 28) return false;
            final float[] gains = parseGainsCsv(gainsCsv);
            if (gains == null) return false;

            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestNotifPermissionIfNeeded();
                    try {
                        getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                            .edit()
                            .putBoolean("last_global_eq_enabled", true)
                            .putString("last_global_eq_csv", gainsCsv != null ? gainsCsv : "")
                            .putFloat("last_global_eq_preamp", sanitizePreamp(preampDb))
                            .putString("last_global_eq_mode", "session".equals(mode) ? "session" : "global")
                            .apply();
                    } catch (Exception ignored) {}
                    Intent intent = new Intent(MainActivity.this, GlobalEqService.class);
                    intent.setAction(GlobalEqService.ACTION_START_OR_UPDATE);
                    intent.putExtra(GlobalEqService.EXTRA_GAINS, gains);
                    intent.putExtra(GlobalEqService.EXTRA_PREAMP, sanitizePreamp(preampDb));
                    intent.putExtra(GlobalEqService.EXTRA_MODE, "session".equals(mode) ? "session" : "global");
                    try {
                        if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent);
                        else startService(intent);
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "啟動全域 EQ 失敗：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                    }
                }
            });
            return true;
        }

        @JavascriptInterface
        public void stopGlobalEq() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                            .edit()
                            .putBoolean("last_global_eq_enabled", false)
                            .apply();
                    } catch (Exception ignored) {}
                    Intent intent = new Intent(MainActivity.this, GlobalEqService.class);
                    intent.setAction(GlobalEqService.ACTION_STOP);
                    try { startService(intent); } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void setInAppAuditionPlaying(final boolean playing) {
            if (playing && MusicPlayerService.isPlaying) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        Intent pi = new Intent(MainActivity.this, MusicPlayerService.class);
                        pi.setAction(MusicPlayerService.ACTION_PAUSE);
                        startPlayerServiceCompat(pi, false);
                    }
                });
            }
            if (!GlobalEqService.isRunning) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent intent = new Intent(MainActivity.this, GlobalEqService.class);
                    intent.setAction(GlobalEqService.ACTION_SET_AUDITION_PAUSE);
                    intent.putExtra(GlobalEqService.EXTRA_PAUSED, playing);
                    try { startService(intent); } catch (Exception ignored) {}
                }
            });
        }

        // ---- Local Music Player Bridge ----
        @JavascriptInterface
        public void pickMusicFolder() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestNotifPermissionIfNeeded();
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                    try {
                        startActivityForResult(intent, REQ_PICK_MUSIC_FOLDER);
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "無法開啟資料夾選取器", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public void pickMusicFiles() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestNotifPermissionIfNeeded();
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("audio/*");
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                    try {
                        startActivityForResult(intent, REQ_PICK_MUSIC_FILES);
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "無法開啟音檔選取器", Toast.LENGTH_SHORT).show();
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
                      .append(",\"uri\":\"").append(jsonEscape(t.uriString)).append('"')
                      .append(",\"name\":\"").append(jsonEscape(t.name)).append('"')
                      .append(",\"ext\":\"").append(jsonEscape(t.ext)).append('"')
                      .append(",\"folder\":\"").append(jsonEscape(t.folder)).append('"')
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
                + ",\"uri\":\"" + jsonEscape(MusicPlayerService.currentUri) + "\""
                + ",\"count\":" + count
                + ",\"queueLen\":" + qLen
                + ",\"queuePos\":" + MusicPlayerService.queuePosition
                + ",\"title\":\"" + jsonEscape(MusicPlayerService.currentTitle) + "\""
                + ",\"artist\":\"" + jsonEscape(MusicPlayerService.currentArtist) + "\""
                + ",\"album\":\"" + jsonEscape(MusicPlayerService.currentAlbum) + "\""
                + ",\"format\":\"" + jsonEscape(MusicPlayerService.currentFormat) + "\""
                + ",\"art\":\"" + jsonEscape(MusicPlayerService.currentArtDataUri) + "\""
                + ",\"durationMs\":" + MusicPlayerService.durationMs
                + ",\"positionMs\":" + MusicPlayerService.getLivePositionMs()
                + ",\"playMode\":\"" + MusicPlayerService.playMode + "\""
                + ",\"eqEnabled\":" + MusicPlayerService.eqEnabled
                + ",\"error\":\"" + jsonEscape(MusicPlayerService.lastError) + "\"}";
        }

        @JavascriptInterface
        public void playerPlayIndex(final int index) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestNotifPermissionIfNeeded();
                    Intent i = new Intent(MainActivity.this, MusicPlayerService.class);
                    i.setAction(MusicPlayerService.ACTION_PLAY_INDEX);
                    i.putExtra(MusicPlayerService.EXTRA_INDEX, index);
                    startPlayerServiceCompat(i, true);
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
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestNotifPermissionIfNeeded();
                    Intent i = new Intent(MainActivity.this, MusicPlayerService.class);
                    i.setAction(MusicPlayerService.ACTION_PLAY_QUEUE);
                    i.putExtra(MusicPlayerService.EXTRA_QUEUE, q);
                    i.putExtra(MusicPlayerService.EXTRA_QUEUE_POS, startPos);
                    startPlayerServiceCompat(i, true);
                }
            });
        }

        @JavascriptInterface
        public void playerTogglePlay() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestNotifPermissionIfNeeded();
                    Intent i = new Intent(MainActivity.this, MusicPlayerService.class);
                    i.setAction(MusicPlayerService.ACTION_TOGGLE_PLAY);
                    startPlayerServiceCompat(i, true);
                }
            });
        }

        @JavascriptInterface
        public void playerNext() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent i = new Intent(MainActivity.this, MusicPlayerService.class);
                    i.setAction(MusicPlayerService.ACTION_NEXT);
                    startPlayerServiceCompat(i, true);
                }
            });
        }

        @JavascriptInterface
        public void playerPrev() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent i = new Intent(MainActivity.this, MusicPlayerService.class);
                    i.setAction(MusicPlayerService.ACTION_PREV);
                    startPlayerServiceCompat(i, true);
                }
            });
        }

        @JavascriptInterface
        public void playerSeek(final int ms) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent i = new Intent(MainActivity.this, MusicPlayerService.class);
                    i.setAction(MusicPlayerService.ACTION_SEEK);
                    i.putExtra(MusicPlayerService.EXTRA_SEEK_MS, ms);
                    startPlayerServiceCompat(i, false);
                }
            });
        }

        @JavascriptInterface
        public void playerSetMode(final String mode) {
            final String validMode = ("one".equals(mode) || "shuffle".equals(mode)) ? mode : "order";
            MusicPlayerService.playMode = validMode;
            try {
                getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE)
                    .edit().putString(KEY_PLAY_MODE, validMode).apply();
            } catch (Exception ignored) {}
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    notifyPlayerStateChanged();
                    Intent i = new Intent(MainActivity.this, MusicPlayerService.class);
                    i.setAction(MusicPlayerService.ACTION_SET_MODE);
                    i.putExtra(MusicPlayerService.EXTRA_PLAY_MODE, validMode);
                    startPlayerServiceCompat(i, false);
                }
            });
        }

        @JavascriptInterface
        public void playerUpdateEq(final String gainsCsv, final float preampDb, final boolean eqEnabled) {
            final float[] gains = parseGainsCsv(gainsCsv);
            if (gains == null) return;
            System.arraycopy(gains, 0, MusicPlayerService.sharedGains, 0, 10);
            float safePreamp = (Float.isNaN(preampDb) || Float.isInfinite(preampDb)) ? 0.0f : Math.max(-24.0f, Math.min(6.0f, preampDb));
            MusicPlayerService.sharedPreamp = safePreamp;
            MusicPlayerService.eqEnabled = eqEnabled;
            if (!MusicPlayerService.isPrepared) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent i = new Intent(MainActivity.this, MusicPlayerService.class);
                    i.setAction(MusicPlayerService.ACTION_UPDATE_EQ);
                    i.putExtra(MusicPlayerService.EXTRA_GAINS, gains);
                    i.putExtra(MusicPlayerService.EXTRA_PREAMP, preampDb);
                    i.putExtra(MusicPlayerService.EXTRA_EQ_ENABLED, eqEnabled);
                    startPlayerServiceCompat(i, false);
                }
            });
        }

        @JavascriptInterface
        public void playerStop() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent i = new Intent(MainActivity.this, MusicPlayerService.class);
                    i.setAction(MusicPlayerService.ACTION_STOP);
                    startPlayerServiceCompat(i, false);
                }
            });
        }

        // ---- Persistence Bridges (Presets, Custom Albums, Favorites) ----
        @JavascriptInterface
        public boolean savePresetsJson(final String json) {
            try {
                getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                    .edit().putString("presets_json_v1", json != null ? json : "[]").apply();
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public String loadPresetsJson() {
            try {
                return getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                    .getString("presets_json_v1", "");
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public boolean saveLastEqJson(final String json) {
            try {
                getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                    .edit().putString("last_active_eq_v1", json != null ? json : "").apply();
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public String loadLastEqJson() {
            try {
                return getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                    .getString("last_active_eq_v1", "");
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public boolean saveCustomAlbumsJson(final String json) {
            try {
                getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE)
                    .edit().putString(KEY_CUSTOM_ALBUMS, json != null ? json : "[]").apply();
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public String loadCustomAlbumsJson() {
            try {
                return getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE)
                    .getString(KEY_CUSTOM_ALBUMS, "");
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public boolean saveFavoritesJson(final String json) {
            try {
                getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE)
                    .edit().putString(KEY_FAVORITES, json != null ? json : "[]").apply();
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public String loadFavoritesJson() {
            try {
                return getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE)
                    .getString(KEY_FAVORITES, "");
            } catch (Exception e) { return ""; }
        }


        @JavascriptInterface
        public boolean saveSortMode(final String mode) {
            final String valid = ("name_desc".equals(mode) || "recent".equals(mode)
                || "folder".equals(mode) || "size_desc".equals(mode)) ? mode : "name_asc";
            try {
                getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE)
                    .edit().putString(KEY_SORT_MODE, valid).apply();
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public String loadSortMode() {
            try {
                String m = getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE)
                    .getString(KEY_SORT_MODE, "name_asc");
                if ("name_desc".equals(m) || "recent".equals(m)
                    || "folder".equals(m) || "size_desc".equals(m)) {
                    return m;
                }
                return "name_asc";
            } catch (Exception e) { return "name_asc"; }
        }

        @JavascriptInterface
        public boolean getScanFilterEnabled() {
            return isScanFilterEnabled();
        }

        @JavascriptInterface
        public boolean setScanFilterEnabled(final boolean enabled) {
            try {
                getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE)
                    .edit().putBoolean(KEY_SCAN_FILTER_ENABLED, enabled).apply();
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public boolean playerRescanSavedFolder() {
            try {
                final String savedTree = getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE)
                    .getString(KEY_FOLDER_URI, "");
                if (savedTree == null || savedTree.isEmpty()) {
                    return false;
                }
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        scanMusicTreeUri(Uri.parse(savedTree), true);
                    }
                }).start();
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public boolean copyText(final String text) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                        if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("EQ Config", text));
                    } catch (Exception ignored) {}
                }
            });
            return true;
        }

        @JavascriptInterface
        public boolean savePersonalPriorJson(final String json) {
            try {
                getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                    .edit().putString("personal_prior_v1", json != null ? json : "").apply();
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public String loadPersonalPriorJson() {
            try {
                return getSharedPreferences("eq_saved_presets_prefs", Context.MODE_PRIVATE)
                    .getString("personal_prior_v1", "");
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public String getAudioOutputDeviceJson() {
            return detectAudioOutputDeviceJson();
        }

        @JavascriptInterface
        public void saveExportFile(final String filename, final String content) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    pendingExportName = (filename != null && !filename.isEmpty()) ? filename : "headphone_eq.txt";
                    pendingExportContent = (content != null) ? content : "";
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType(pendingExportName.endsWith(".json") ? "application/json" : "text/plain");
                    intent.putExtra(Intent.EXTRA_TITLE, pendingExportName);
                    try {
                        startActivityForResult(intent, REQ_SAVE_EXPORT);
                    } catch (Exception e) {
                        pendingExportContent = null;
                        Toast.makeText(MainActivity.this, "無法開啟儲存對話框", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }
    }

    private void notifyWebAudioDeviceChanged() {
        if (isFinishing() || isDestroyed()) return;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView != null && !isFinishing() && !isDestroyed()) {
                    webView.evaluateJavascript("if(window.onNativeAudioDeviceChanged){window.onNativeAudioDeviceChanged();}", null);
                }
            }
        });
    }

    private String detectAudioOutputDeviceJson() {
        String kind = "speaker";
        String name = "手機揚聲器";
        boolean isSpeaker = true;
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                AudioDeviceInfo[] devs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
                AudioDeviceInfo bt = null;
                AudioDeviceInfo usb = null;
                AudioDeviceInfo wired = null;
                for (AudioDeviceInfo d : devs) {
                    int t = d.getType();
                    if (t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                            || (Build.VERSION.SDK_INT >= 31 && (t == AudioDeviceInfo.TYPE_BLE_HEADSET || t == AudioDeviceInfo.TYPE_BLE_SPEAKER))
                            || t == AudioDeviceInfo.TYPE_HEARING_AID) {
                        if (bt == null) bt = d;
                    } else if (t == AudioDeviceInfo.TYPE_USB_HEADSET || t == AudioDeviceInfo.TYPE_USB_DEVICE) {
                        if (usb == null) usb = d;
                    } else if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES) {
                        if (wired == null) wired = d;
                    }
                }
                AudioDeviceInfo chosen = bt != null ? bt : (usb != null ? usb : wired);
                if (chosen != null) {
                    isSpeaker = false;
                    CharSequence pn = chosen.getProductName();
                    String rawName = pn != null ? pn.toString().trim() : "";
                    if (chosen == bt) {
                        kind = "bt";
                        name = (!rawName.isEmpty() && !rawName.equalsIgnoreCase("Android")) ? rawName : "藍牙耳機";
                    } else if (chosen == usb) {
                        kind = "usb";
                        name = (!rawName.isEmpty() && !rawName.equalsIgnoreCase("Android")) ? rawName : "USB-C 耳機";
                    } else {
                        kind = "wired";
                        name = "有線耳機";
                    }
                }
            }
        } catch (Exception ignored) {}
        String cleanName = name.replaceAll("[\\x00-\\x1F\\x7F]+", " ").trim();
        if (cleanName.isEmpty()) cleanName = isSpeaker ? "手機揚聲器" : "已連線耳機";
        String safeName = cleanName.replace("\\", "\\\\").replace("\"", "\\\"");
        String slug = cleanName.toLowerCase().replaceAll("[^a-z0-9\u4e00-\u9fff_-]+", "_").replaceAll("^_+|_+$", "");
        if (slug.isEmpty()) slug = "default";
        String keyBase = kind + ":" + slug;
        return "{\"kind\":\"" + kind + "\",\"name\":\"" + safeName + "\",\"isSpeaker\":" + (isSpeaker ? "true" : "false") + ",\"key\":\"" + keyBase + "\"}";
    }

    private static float[] parseGainsCsv(String gainsCsv) {
        if (gainsCsv == null) return null;
        float[] gains = new float[10];
        try {
            String[] parts = gainsCsv.split(",");
            if (parts.length != 10) return null;
            for (int i = 0; i < 10; i++) {
                float v = Float.parseFloat(parts[i].trim());
                if (Float.isNaN(v) || Float.isInfinite(v)) return null;
                gains[i] = Math.max(-12.0f, Math.min(12.0f, v));
            }
            return gains;
        } catch (Exception e) { return null; }
    }

    private static float sanitizePreamp(float preampDb) {
        if (Float.isNaN(preampDb) || Float.isInfinite(preampDb)) return -0.5f;
        return Math.max(-18.0f, Math.min(0.0f, preampDb));
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_PICK_AUDIO) {
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                Uri uri = data.getData();
                if (uri != null) results = new Uri[] { uri };
            }
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
        } else if (requestCode == REQ_SAVE_EXPORT) {
            if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null && pendingExportContent != null) {
                Uri uri = data.getData();
                try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                    if (os != null) {
                        os.write(pendingExportContent.getBytes(StandardCharsets.UTF_8));
                        os.flush();
                        Toast.makeText(this, "已儲存 " + pendingExportName, Toast.LENGTH_SHORT).show();
                    }
                } catch (Exception e) {
                    Toast.makeText(this, "儲存失敗：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            }
            pendingExportContent = null;
        } else if (requestCode == REQ_PICK_MUSIC_FOLDER) {
            if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null) {
                final Uri treeUri = data.getData();
                try {
                    getContentResolver().takePersistableUriPermission(treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (Exception ignored) {}
                getSharedPreferences(PLAYER_PREFS, MODE_PRIVATE)
                    .edit().putString(KEY_FOLDER_URI, treeUri.toString()).apply();
                new Thread(new Runnable() {
                    @Override
                    public void run() { scanMusicTreeUri(treeUri, true); }
                }).start();
            }
        } else if (requestCode == REQ_PICK_MUSIC_FILES) {
            if (resultCode == Activity.RESULT_OK && data != null) {
                List<Uri> picked = new ArrayList<Uri>();
                if (data.getClipData() != null) {
                    ClipData cd = data.getClipData();
                    for (int i = 0; i < cd.getItemCount(); i++) {
                        Uri u = cd.getItemAt(i).getUri();
                        if (u != null) picked.add(u);
                    }
                } else if (data.getData() != null) {
                    picked.add(data.getData());
                }
                int added = 0;
                long now = System.currentTimeMillis();
                synchronized (MusicPlayerService.playlist) {
                    for (Uri u : picked) {
                        try {
                            getContentResolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        } catch (Exception ignored) {}
                        String name = queryDisplayName(u);
                        String ext = extractAudioExt(name);
                        if (ext.isEmpty()) ext = "audio";
                        MusicPlayerService.playlist.add(
                            new MusicPlayerService.TrackItem(u.toString(), name, ext, "手動加入", 0L, now)
                        );
                        added++;
                    }
                }
                if (added > 0) {
                    Toast.makeText(this, "已加入 " + added + " 首音檔至歌單", Toast.LENGTH_SHORT).show();
                    if (webView != null) {
                        webView.evaluateJavascript(
                            "if (typeof window.onLocalPlaylistLoaded === 'function') window.onLocalPlaylistLoaded();",
                            null
                        );
                    }
                }
            }
        }
    }

    private void registerPredictiveBackIfSupported() {
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                OnBackInvokedCallback cb = new OnBackInvokedCallback() {
                    @Override
                    public void onBackInvoked() {
                        handleBackAction();
                    }
                };
                getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                    cb
                );
                backInvokedCallbackObj = cb;
            } catch (Throwable ignored) {}
        }
    }

    private void handleBackAction() {
        if (webView != null) {
            webView.evaluateJavascript(
                "(function(){ return typeof window.__eqHandleAndroidBack === 'function' ? window.__eqHandleAndroidBack() : false; })()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if ("true".equals(value)) return;
                        long now = System.currentTimeMillis();
                        if (now - lastBackPressMs < 1800) {
                            finish();
                        } else {
                            lastBackPressMs = now;
                            Toast.makeText(MainActivity.this, "再按一次返回鍵退出程式", Toast.LENGTH_SHORT).show();
                        }
                    }
                }
            );
        } else {
            finish();
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBackAction();
    }

    @Override
    protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= 33 && backInvokedCallbackObj instanceof OnBackInvokedCallback) {
            try {
                getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback((OnBackInvokedCallback) backInvokedCallbackObj);
            } catch (Throwable ignored) {}
            backInvokedCallbackObj = null;
        }
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (webView != null) {
            try {
                try {
                    AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
                    if (am != null && audioDeviceCallback != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        am.unregisterAudioDeviceCallback(audioDeviceCallback);
                    }
                } catch (Exception ignored) {}
                webView.removeJavascriptInterface("AndroidBridge");
                webView.stopLoading();
                webView.loadUrl("about:blank");
                if (webView.getParent() instanceof ViewGroup) {
                    ((ViewGroup) webView.getParent()).removeView(webView);
                }
                webView.removeAllViews();
                webView.destroy();
            } catch (Throwable ignored) {}
            webView = null;
        }
        if (activeInstance != null && activeInstance.get() == this) {
            activeInstance = null;
        }
        super.onDestroy();
    }
}
