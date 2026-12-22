package com.eqassistant.app;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.DisplayCutout;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public class MainActivity extends Activity {
    private static final int REQ_PICK_AUDIO = 1001;
    static final int REQ_SAVE_EXPORT = 1002;
    private static final int REQ_NOTIF_PERM = 1003;
    static final int REQ_PICK_MUSIC_FOLDER = 1004;
    static final int REQ_PICK_MUSIC_FILES = 1005;

    static final String PLAYER_PREFS = "eq_local_player_prefs";
    static final String KEY_FOLDER_URI = "music_folder_uri";
    static final String KEY_CUSTOM_ALBUMS = "custom_albums_json_v1";
    static final String KEY_FAVORITES = "favorites_json_v1";
    static final String KEY_SCAN_FILTER_ENABLED = "scan_filter_enabled_v1";
    static final String KEY_PLAY_MODE = "play_mode_v1";
    static final String KEY_SORT_MODE = "sort_mode_v1";

    private static volatile WeakReference<MainActivity> activeInstance = null;

    private WebView webView;
    private AudioDeviceMonitor audioDeviceMonitor;
    private MusicLibraryScanner musicScanner;
    private ValueCallback<Uri[]> filePathCallback;
    String pendingExportContent = null;
    String pendingExportName = null;
    private long lastBackPressMs = 0L;
    private int safeTopDp = 0;
    private int safeBottomDp = 0;
    private int safeLeftDp = 0;
    private int safeRightDp = 0;
    private Object backInvokedCallbackObj = null;

    void evalJs(final String script) {
        if (script == null || script.isEmpty() || isFinishing() || isDestroyed()) return;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView != null && !isFinishing() && !isDestroyed()) {
                    webView.evaluateJavascript(script, null);
                }
            }
        });
    }

    public static void notifyGlobalEqStatusChanged() {
        WeakReference<MainActivity> ref = activeInstance;
        final MainActivity act = (ref != null) ? ref.get() : null;
        if (act == null || act.isFinishing() || act.isDestroyed()) return;
        act.evalJs("if (typeof refreshGlobalEqUI === 'function') refreshGlobalEqUI();");
    }

    public static void notifyPlayerStateChanged() {
        WeakReference<MainActivity> ref = activeInstance;
        final MainActivity act = (ref != null) ? ref.get() : null;
        if (act == null || act.isFinishing() || act.isDestroyed()) return;
        act.evalJs("if (typeof window.refreshLocalPlayerUI === 'function') window.refreshLocalPlayerUI();");
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        activeInstance = new WeakReference<MainActivity>(this);
        musicScanner = new MusicLibraryScanner(this);
        audioDeviceMonitor = new AudioDeviceMonitor(this);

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

        webView.addJavascriptInterface(new CanonicsBridge(this), "AndroidBridge");
        audioDeviceMonitor.register();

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

        // Restore previously selected music folder via managed scanner if playlist is empty
        boolean playlistEmpty;
        synchronized (MusicPlayerService.playlist) {
            playlistEmpty = MusicPlayerService.playlist.isEmpty();
        }
        if (playlistEmpty) {
            SharedPreferences sp = getSharedPreferences(PLAYER_PREFS, MODE_PRIVATE);
            final String savedTree = sp.getString(KEY_FOLDER_URI, "");
            if (savedTree != null && !savedTree.isEmpty()) {
                musicScanner.scanAsync(Uri.parse(savedTree), false);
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
        evalJs("if (typeof window.__applySafeAreaInsets === 'function') "
            + "window.__applySafeAreaInsets(" + safeTopDp + "," + safeBottomDp + "," + safeLeftDp + "," + safeRightDp + ");");
    }

    @Override
    protected void onResume() {
        super.onResume();
        activeInstance = new WeakReference<MainActivity>(this);
        notifyGlobalEqStatusChanged();
        if (audioDeviceMonitor != null) audioDeviceMonitor.notifyWeb();
        notifyPlayerStateChanged();
    }

    @Override
    protected void onPause() {
        super.onPause();
        // Keep WebView timers active so background Web Audio auditioning continues cleanly
        if (GlobalEqService.isRunning && !MusicPlayerService.isPlaying) {
            Intent i = new Intent(this, GlobalEqService.class);
            i.setAction(GlobalEqService.ACTION_SET_AUDITION_PAUSE);
            i.putExtra(GlobalEqService.EXTRA_PAUSED, false);
            try { startService(i); } catch (Exception ignored) {}
        }
    }

    void requestNotifPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIF_PERM);
            }
        }
    }

    void startPlayerServiceCompat(Intent intent, boolean foreground) {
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

    static String jsonEscape(String s) {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder(s.length() + 8);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\') sb.append("\\\\");
            else if (c == '"') sb.append("\\\"");
            else if (c == '\n') sb.append("\\n");
            else if (c == '\r') sb.append("\\r");
            else if (c == '\t') sb.append("\\t");
            else if (c < 0x20) sb.append(String.format(Locale.US, "\\u%04x", (int) c));
            else sb.append(c);
        }
        return sb.toString();
    }

    boolean isScanFilterEnabled() {
        return musicScanner != null ? musicScanner.isScanFilterEnabled() : true;
    }

    void scanMusicTreeUri(Uri treeUri, final boolean notifyToast) {
        if (musicScanner != null) {
            musicScanner.scanAsync(treeUri, notifyToast);
        }
    }

    String detectAudioOutputDeviceJson() {
        return audioDeviceMonitor != null ? audioDeviceMonitor.detectAudioOutputDeviceJson()
            : "{\"kind\":\"speaker\",\"name\":\"手機揚聲器\",\"isSpeaker\":true,\"key\":\"speaker:default\"}";
    }

    static float[] parseGainsCsv(String gainsCsv) {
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

    static float sanitizePreamp(float preampDb) {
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
            final String contentToSave = pendingExportContent;
            final String nameToSave = pendingExportName;
            pendingExportContent = null;
            if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null && contentToSave != null && musicScanner != null) {
                musicScanner.writeExportAsync(data.getData(), nameToSave, contentToSave);
            }
        } else if (requestCode == REQ_PICK_MUSIC_FOLDER) {
            if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null) {
                final Uri treeUri = data.getData();
                try {
                    getContentResolver().takePersistableUriPermission(treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (Exception ignored) {}
                getSharedPreferences(PLAYER_PREFS, MODE_PRIVATE)
                    .edit().putString(KEY_FOLDER_URI, treeUri.toString()).apply();
                if (musicScanner != null) {
                    musicScanner.scanAsync(treeUri, true);
                }
            }
        } else if (requestCode == REQ_PICK_MUSIC_FILES) {
            if (resultCode == Activity.RESULT_OK && data != null && musicScanner != null) {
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
                if (!picked.isEmpty()) {
                    musicScanner.importFilesAsync(picked);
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
        if (isFinishing() || isDestroyed()) return;
        if (webView != null) {
            webView.evaluateJavascript(
                "(function(){ return typeof window.__eqHandleAndroidBack === 'function' ? window.__eqHandleAndroidBack() : false; })()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (isFinishing() || isDestroyed() || "true".equals(value)) return;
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
        if (audioDeviceMonitor != null) {
            audioDeviceMonitor.unregister();
            audioDeviceMonitor = null;
        }
        if (musicScanner != null) {
            musicScanner.shutdown();
            musicScanner = null;
        }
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
