package com.eqassistant.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.os.Build;
import android.widget.RemoteViews;

import java.util.Locale;

/**
 * Native Android Home-Screen Widget (4x2) for Canonics Local Music Player (v2.6.0).
 * Provides zero-WebView playback controls (Prev / Play-Pause / Next), album art thumbnail,
 * and one-tap 10-band EQ Bypass toggle with bidirectional live state sync.
 */
public class CanonicsPlayerWidgetProvider extends AppWidgetProvider {
    public static final String ACTION_WIDGET_TOGGLE_PLAY = "com.eqassistant.app.WIDGET_TOGGLE_PLAY";
    public static final String ACTION_WIDGET_NEXT = "com.eqassistant.app.WIDGET_NEXT";
    public static final String ACTION_WIDGET_PREV = "com.eqassistant.app.WIDGET_PREV";
    public static final String ACTION_WIDGET_TOGGLE_EQ = "com.eqassistant.app.WIDGET_TOGGLE_EQ";

    private static final String PLAYER_PREFS = "eq_local_player_prefs";
    private static final String KEY_LAST_TRACK_NAME = "last_track_name_v1";

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        if (context == null || appWidgetManager == null || appWidgetIds == null) return;
        for (int appWidgetId : appWidgetIds) {
            appWidgetManager.updateAppWidget(appWidgetId, buildRemoteViews(context));
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (ACTION_WIDGET_TOGGLE_PLAY.equals(action)) {
            dispatchPlayerService(context, MusicPlayerService.ACTION_TOGGLE_PLAY, true);
        } else if (ACTION_WIDGET_NEXT.equals(action)) {
            dispatchPlayerService(context, MusicPlayerService.ACTION_NEXT, true);
        } else if (ACTION_WIDGET_PREV.equals(action)) {
            dispatchPlayerService(context, MusicPlayerService.ACTION_PREV, true);
        } else if (ACTION_WIDGET_TOGGLE_EQ.equals(action)) {
            if (MusicPlayerService.isPrepared) {
                Intent svc = new Intent(context, MusicPlayerService.class);
                svc.setAction(MusicPlayerService.ACTION_TOGGLE_EQ);
                try {
                    context.startService(svc);
                } catch (Exception ignored) {
                    MusicPlayerService.eqEnabled = !MusicPlayerService.eqEnabled;
                    MainActivity.notifyPlayerStateChanged();
                    requestUpdate(context);
                }
            } else {
                MusicPlayerService.eqEnabled = !MusicPlayerService.eqEnabled;
                MainActivity.notifyPlayerStateChanged();
                requestUpdate(context);
            }
        }
    }

    private static void dispatchPlayerService(Context context, String serviceAction, boolean foreground) {
        Intent svc = new Intent(context, MusicPlayerService.class);
        svc.setAction(serviceAction);
        try {
            if (foreground && Build.VERSION.SDK_INT >= 26) {
                context.startForegroundService(svc);
            } else {
                context.startService(svc);
            }
        } catch (Exception ignored) {
            // Fallback to opening MainActivity if OEM blocks background FGS start
            try {
                Intent open = new Intent(context, MainActivity.class);
                open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                context.startActivity(open);
            } catch (Exception ignored2) {}
        }
    }

    public static void requestUpdate(Context context) {
        if (context == null) return;
        try {
            Context appCtx = context.getApplicationContext();
            AppWidgetManager mgr = AppWidgetManager.getInstance(appCtx);
            if (mgr == null) return;
            ComponentName cn = new ComponentName(appCtx, CanonicsPlayerWidgetProvider.class);
            int[] ids = mgr.getAppWidgetIds(cn);
            if (ids == null || ids.length == 0) return;
            RemoteViews rv = buildRemoteViews(appCtx);
            for (int id : ids) {
                mgr.updateAppWidget(id, rv);
            }
        } catch (Exception ignored) {}
    }

    private static RemoteViews buildRemoteViews(Context context) {
        RemoteViews rv = new RemoteViews(context.getPackageName(), R.layout.widget_player);

        boolean playing = MusicPlayerService.isPlaying;
        boolean prepared = MusicPlayerService.isPrepared;
        boolean eqOn = MusicPlayerService.eqEnabled;
        String title = MusicPlayerService.currentTitle;
        String artist = MusicPlayerService.currentArtist;
        String format = MusicPlayerService.currentFormat;
        String err = MusicPlayerService.lastError;
        float preamp = MusicPlayerService.sharedPreamp;

        if (title == null || title.isEmpty()) {
            try {
                SharedPreferences sp = context.getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE);
                String savedName = sp.getString(KEY_LAST_TRACK_NAME, "");
                if (savedName != null && !savedName.isEmpty()) {
                    int dot = savedName.lastIndexOf('.');
                    title = (dot > 0) ? savedName.substring(0, dot) : savedName;
                }
            } catch (Exception ignored) {}
        }

        if (title == null || title.isEmpty()) {
            rv.setTextViewText(R.id.widget_title, "Canonics 本機播放器");
            rv.setTextViewText(R.id.widget_subtitle, "點擊開啟音樂庫選擇音檔");
        } else {
            rv.setTextViewText(R.id.widget_title, title);
            StringBuilder sub = new StringBuilder();
            if (artist != null && !artist.isEmpty()) sub.append(artist);
            if (format != null && !format.isEmpty()) {
                if (sub.length() > 0) sub.append(" · ");
                sub.append(format);
            }
            rv.setTextViewText(R.id.widget_subtitle, sub.length() > 0 ? sub.toString() : "本機無損音樂");
        }

        if (err != null && !err.isEmpty()) {
            rv.setTextViewText(R.id.widget_status, err);
        } else {
            String playLabel = playing ? "播放中" : (prepared ? "已暫停" : "待命中");
            String eqLabel = eqOn ? String.format(Locale.US, "Preamp %.1f dB", preamp) : "原聲 Bypass";
            rv.setTextViewText(R.id.widget_status, playLabel + " · " + eqLabel);
        }

        if (eqOn) {
            rv.setTextViewText(R.id.widget_eq_badge, "10段 EQ");
            rv.setTextColor(R.id.widget_eq_badge, 0xFFFDA4AF);
            rv.setInt(R.id.widget_eq_badge, "setBackgroundResource", R.drawable.widget_eq_on_bg);
        } else {
            rv.setTextViewText(R.id.widget_eq_badge, "原聲 Bypass");
            rv.setTextColor(R.id.widget_eq_badge, 0xFFA1A1AA);
            rv.setInt(R.id.widget_eq_badge, "setBackgroundResource", R.drawable.widget_eq_off_bg);
        }

        rv.setImageViewResource(
            R.id.widget_btn_play,
            playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play
        );

        Bitmap thumb = MusicPlayerService.currentArtThumb;
        if (thumb != null && !thumb.isRecycled()) {
            rv.setImageViewBitmap(R.id.widget_art, thumb);
        } else {
            rv.setImageViewResource(R.id.widget_art, R.mipmap.ic_launcher);
        }

        // Open MainActivity when tapping header/art
        Intent openIntent = new Intent(context, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) piFlags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent openPi = PendingIntent.getActivity(context, 300, openIntent, piFlags);
        rv.setOnClickPendingIntent(R.id.widget_header, openPi);
        rv.setOnClickPendingIntent(R.id.widget_art, openPi);

        // Transport & EQ toggle buttons
        rv.setOnClickPendingIntent(R.id.widget_btn_prev, makeBroadcastPi(context, ACTION_WIDGET_PREV, 301));
        rv.setOnClickPendingIntent(R.id.widget_btn_play, makeBroadcastPi(context, ACTION_WIDGET_TOGGLE_PLAY, 302));
        rv.setOnClickPendingIntent(R.id.widget_btn_next, makeBroadcastPi(context, ACTION_WIDGET_NEXT, 303));
        rv.setOnClickPendingIntent(R.id.widget_eq_badge, makeBroadcastPi(context, ACTION_WIDGET_TOGGLE_EQ, 304));

        return rv;
    }

    private static PendingIntent makeBroadcastPi(Context context, String action, int reqCode) {
        Intent i = new Intent(context, CanonicsPlayerWidgetProvider.class);
        i.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, reqCode, i, flags);
    }
}
