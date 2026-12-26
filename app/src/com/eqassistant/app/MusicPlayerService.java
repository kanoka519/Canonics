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
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.MediaMetadataRetriever;
import android.media.MediaPlayer;
import android.media.audiofx.DynamicsProcessing;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Random;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.atomic.AtomicLong;

public class MusicPlayerService extends Service {
    public static final String ACTION_PLAY_INDEX = "com.eqassistant.app.PLAYER_PLAY_INDEX";
    public static final String ACTION_PLAY_QUEUE = "com.eqassistant.app.PLAYER_PLAY_QUEUE";
    public static final String ACTION_TOGGLE_PLAY = "com.eqassistant.app.PLAYER_TOGGLE_PLAY";
    public static final String ACTION_PAUSE = "com.eqassistant.app.PLAYER_PAUSE";
    public static final String ACTION_NEXT = "com.eqassistant.app.PLAYER_NEXT";
    public static final String ACTION_PREV = "com.eqassistant.app.PLAYER_PREV";
    public static final String ACTION_SEEK = "com.eqassistant.app.PLAYER_SEEK";
    public static final String ACTION_SET_MODE = "com.eqassistant.app.PLAYER_SET_MODE";
    public static final String ACTION_UPDATE_EQ = "com.eqassistant.app.PLAYER_UPDATE_EQ";
    public static final String ACTION_TOGGLE_EQ = "com.eqassistant.app.PLAYER_TOGGLE_EQ";
    public static final String ACTION_STOP = "com.eqassistant.app.PLAYER_STOP";

    public static final String EXTRA_INDEX = "index";
    public static final String EXTRA_QUEUE = "queue";
    public static final String EXTRA_QUEUE_POS = "queue_pos";
    public static final String EXTRA_SEEK_MS = "seek_ms";
    public static final String EXTRA_PLAY_MODE = "play_mode"; // "order" | "one" | "shuffle"
    public static final String EXTRA_GAINS = "gains";
    public static final String EXTRA_PREAMP = "preamp";
    public static final String EXTRA_EQ_ENABLED = "eq_enabled";

    private static final String CHANNEL_ID = "eq_local_player_channel";
    private static final String PLAYER_PREFS = "eq_local_player_prefs";
    private static final String KEY_PLAY_MODE = "play_mode_v1";
    private static final String KEY_LAST_TRACK_URI = "last_track_uri_v1";
    private static final String KEY_LAST_TRACK_NAME = "last_track_name_v1";
    private static final int NOTIF_ID = 4002;

    // Exact geometric-mean upper cutoffs matching ISO 10-band frequencies
    private static final float[] BAND_UPPER_CUTOFFS = new float[] {
        44.2f, 88.4f, 176.8f, 353.6f, 707.1f,
        1414.2f, 2828.4f, 5656.9f, 11313.7f, 20000.0f
    };

    public static class TrackItem {
        public final String uriString;
        public final String name;
        public final String ext;
        public final String folder;
        public final long size;
        public final long lastModified;

        public TrackItem(String uriString, String name, String ext, String folder, long size, long lastModified) {
            this.uriString = uriString;
            this.name = name;
            this.ext = ext;
            this.folder = (folder != null && !folder.isEmpty()) ? folder : "根目錄";
            this.size = Math.max(0L, size);
            this.lastModified = Math.max(0L, lastModified);
        }
    }

    // Master scanned library & active playback queue
    public static final List<TrackItem> playlist = new ArrayList<TrackItem>();
    public static final List<Integer> activeQueue = new ArrayList<Integer>();
    public static volatile int queuePosition = -1;
    public static volatile int currentIndex = -1;
    public static volatile String currentUri = "";
    public static volatile boolean isPlaying = false;
    public static volatile boolean isPrepared = false;
    public static volatile int durationMs = 0;
    public static volatile int positionMs = 0;
    public static volatile String currentTitle = "";
    public static volatile String currentArtist = "";
    public static volatile String currentAlbum = "";
    public static volatile String currentFormat = "";
    public static volatile String currentArtDataUri = "";
    public static volatile Bitmap currentArtThumb = null;
    public static volatile String playMode = "order"; // "order" | "one" | "shuffle"
    public static volatile boolean eqEnabled = true;
    public static volatile String lastError = "";
    public static volatile float[] sharedGains = new float[10];
    public static volatile float sharedPreamp = -0.5f;

    private static volatile MusicPlayerService activeService = null;
    private static final ExecutorService metadataExecutor = Executors.newSingleThreadExecutor(new ThreadFactory() {
        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "Canonics-Meta-Worker");
            t.setDaemon(true);
            return t;
        }
    });

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private volatile MediaPlayer mediaPlayer = null;
    private DynamicsProcessing playerEq = null;
    private MediaSession mediaSession = null;
    private AudioManager audioManager = null;
    private AudioFocusRequest focusRequest = null;
    private boolean noisyReceiverRegistered = false;
    private final Random rng = new Random();
    private static final AtomicLong playToken = new AtomicLong(0L);

    private final BroadcastReceiver noisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                pausePlayback();
            }
        }
    };

    private final AudioManager.OnAudioFocusChangeListener focusListener =
        new AudioManager.OnAudioFocusChangeListener() {
            @Override
            public void onAudioFocusChange(int focusChange) {
                if (focusChange == AudioManager.AUDIOFOCUS_LOSS
                    || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                    pausePlayback();
                } else if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
                    if (mediaPlayer != null && isPrepared) {
                        try { mediaPlayer.setVolume(0.25f, 0.25f); } catch (Exception ignored) {}
                    }
                } else if (focusChange == AudioManager.AUDIOFOCUS_GAIN) {
                    if (mediaPlayer != null && isPrepared) {
                        try { mediaPlayer.setVolume(1.0f, 1.0f); } catch (Exception ignored) {}
                    }
                }
            }
        };

    public static int getLivePositionMs() {
        MusicPlayerService svc = activeService;
        MediaPlayer mp = (svc != null) ? svc.mediaPlayer : null;
        if (mp != null && isPrepared) {
            try {
                positionMs = mp.getCurrentPosition();
            } catch (Exception ignored) {}
        }
        return positionMs;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeService = this;
        try {
            String saved = getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE).getString(KEY_PLAY_MODE, "order");
            if ("order".equals(saved) || "one".equals(saved) || "shuffle".equals(saved)) {
                playMode = saved;
            }
        } catch (Exception ignored) {}
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        createNotificationChannel();
        initMediaSession();
        registerNoisyReceiver();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "本機音樂播放器（含 10 段 EQ）",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("提供本機無損與一般音檔播放、鎖屏控制與專屬 10 段 EQ");
            ch.setShowBadge(false);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    private void initMediaSession() {
        mediaSession = new MediaSession(this, "EqAssistantLocalPlayer");
        mediaSession.setFlags(
            MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS
        );
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() { resumeOrStartPlayback(); }
            @Override
            public void onPause() { pausePlayback(); }
            @Override
            public void onSkipToNext() { playNext(true); }
            @Override
            public void onSkipToPrevious() { playPrev(); }
            @Override
            public void onSeekTo(long pos) { seekToMs((int) pos); }
            @Override
            public void onStop() { stopPlayerCompletely(); }
        });
        mediaSession.setActive(true);
    }

    private void registerNoisyReceiver() {
        if (noisyReceiverRegistered) return;
        try {
            IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(noisyReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(noisyReceiver, filter);
            }
            noisyReceiverRegistered = true;
        } catch (Exception ignored) {}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        String action = intent.getAction();

        if (ACTION_STOP.equals(action)) {
            stopPlayerCompletely();
            return START_NOT_STICKY;
        }

        if (ACTION_UPDATE_EQ.equals(action)) {
            float[] g = intent.getFloatArrayExtra(EXTRA_GAINS);
            if (g != null && g.length == 10) {
                float[] nextGains = new float[10];
                for (int i = 0; i < 10; i++) {
                    float v = g[i];
                    nextGains[i] = (Float.isNaN(v) || Float.isInfinite(v)) ? 0.0f : Math.max(-12.0f, Math.min(12.0f, v));
                }
                sharedGains = nextGains;
            }
            float rawPre = intent.getFloatExtra(EXTRA_PREAMP, sharedPreamp);
            sharedPreamp = (Float.isNaN(rawPre) || Float.isInfinite(rawPre)) ? 0.0f : Math.max(-18.0f, Math.min(0.0f, rawPre));
            if (intent.hasExtra(EXTRA_EQ_ENABLED)) {
                eqEnabled = intent.getBooleanExtra(EXTRA_EQ_ENABLED, true);
            }
            applyEqToPlayer();
            if (isPrepared) updateNotification();
            MainActivity.notifyPlayerStateChanged();
            CanonicsPlayerWidgetProvider.requestUpdate(this);
            return START_NOT_STICKY;
        }

        if (ACTION_TOGGLE_EQ.equals(action)) {
            eqEnabled = !eqEnabled;
            applyEqToPlayer();
            if (isPrepared) updateNotification();
            MainActivity.notifyPlayerStateChanged();
            CanonicsPlayerWidgetProvider.requestUpdate(this);
            return START_NOT_STICKY;
        }

        if (ACTION_SET_MODE.equals(action)) {
            String m = intent.getStringExtra(EXTRA_PLAY_MODE);
            if ("order".equals(m) || "one".equals(m) || "shuffle".equals(m)) {
                playMode = m;
                try {
                    getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE)
                        .edit().putString(KEY_PLAY_MODE, m).apply();
                } catch (Exception ignored) {}
            }
            MainActivity.notifyPlayerStateChanged();
            return START_NOT_STICKY;
        }

        if (ACTION_SEEK.equals(action)) {
            seekToMs(intent.getIntExtra(EXTRA_SEEK_MS, 0));
            return START_NOT_STICKY;
        }

        if (ACTION_PAUSE.equals(action)) {
            pausePlayback();
            return START_NOT_STICKY;
        }

        // Foreground playback actions
        startMediaForeground();

        if (ACTION_PLAY_QUEUE.equals(action)) {
            int[] q = intent.getIntArrayExtra(EXTRA_QUEUE);
            int qPos = intent.getIntExtra(EXTRA_QUEUE_POS, 0);
            if (q != null && q.length > 0) {
                synchronized (activeQueue) {
                    activeQueue.clear();
                    for (int idx : q) activeQueue.add(idx);
                }
                if (qPos < 0 || qPos >= q.length) qPos = 0;
                queuePosition = qPos;
                playTrackAtIndex(q[qPos]);
            }
        } else if (ACTION_PLAY_INDEX.equals(action)) {
            int idx = intent.getIntExtra(EXTRA_INDEX, 0);
            ensureQueueContains(idx);
            playTrackAtIndex(idx);
        } else if (ACTION_TOGGLE_PLAY.equals(action)) {
            if (isPlaying) {
                pausePlayback();
            } else {
                resumeOrStartPlayback();
            }
        } else if (ACTION_NEXT.equals(action)) {
            playNext(true);
        } else if (ACTION_PREV.equals(action)) {
            playPrev();
        }
        return START_NOT_STICKY;
    }

    private void ensureQueueContains(int trackIdx) {
        int size;
        synchronized (playlist) { size = playlist.size(); }
        synchronized (activeQueue) {
            int found = activeQueue.indexOf(trackIdx);
            if (found >= 0) {
                queuePosition = found;
                return;
            }
            activeQueue.clear();
            for (int i = 0; i < size; i++) activeQueue.add(i);
            queuePosition = (trackIdx >= 0 && trackIdx < size) ? trackIdx : 0;
        }
    }

    private boolean requestAudioFocus() {
        if (audioManager == null) return true;
        if (Build.VERSION.SDK_INT >= 26) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build();
            focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(attrs)
                .setOnAudioFocusChangeListener(focusListener)
                .build();
            return audioManager.requestAudioFocus(focusRequest) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        } else {
            return audioManager.requestAudioFocus(
                focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN
            ) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        }
    }

    private void abandonAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= 26 && focusRequest != null) {
                audioManager.abandonAudioFocusRequest(focusRequest);
            } else {
                audioManager.abandonAudioFocus(focusListener);
            }
        } catch (Exception ignored) {}
    }

    private void syncGlobalEqPause(boolean shouldPauseGlobal) {
        if (!GlobalEqService.isRunning) return;
        Intent i = new Intent(this, GlobalEqService.class);
        i.setAction(GlobalEqService.ACTION_SET_AUDITION_PAUSE);
        i.putExtra(GlobalEqService.EXTRA_PAUSED, shouldPauseGlobal);
        try { startService(i); } catch (Exception ignored) {}
    }

    private void playTrackAtIndex(int index) {
        final TrackItem item;
        synchronized (playlist) {
            if (playlist.isEmpty()) {
                lastError = "歌單為空，請先選擇音樂資料夾或音檔";
                isPlaying = false;
                stopForeground(true);
                stopSelf();
                MainActivity.notifyPlayerStateChanged();
                CanonicsPlayerWidgetProvider.requestUpdate(this);
                return;
            }
            if (index < 0) index = playlist.size() - 1;
            if (index >= playlist.size()) index = 0;
            currentIndex = index;
            item = playlist.get(index);
        }

        ListeningStatsStore.onPlaybackStopped(this);
        final long token = playToken.incrementAndGet();
        lastError = "";
        releaseMediaPlayerAndEq();

        currentUri = item.uriString;
        currentTitle = stripExtension(item.name);
        currentArtist = item.folder;
        currentAlbum = item.folder;
        currentFormat = item.ext.toUpperCase(Locale.US);
        currentArtDataUri = "";
        currentArtThumb = null;

        try {
            getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_LAST_TRACK_URI, item.uriString)
                .putString(KEY_LAST_TRACK_NAME, item.name)
                .apply();
        } catch (Exception ignored) {}

        if (!requestAudioFocus()) {
            lastError = "無法取得系統音訊焦點";
            isPlaying = false;
            MainActivity.notifyPlayerStateChanged();
            CanonicsPlayerWidgetProvider.requestUpdate(this);
            return;
        }

        // Load ID3/FLAC metadata & embedded album art asynchronously via managed single-thread worker
        metadataExecutor.execute(new Runnable() {
            @Override
            public void run() {
                loadMetadataAndArtAsync(item.uriString, token);
            }
        });

        try {
            MediaPlayer mp = new MediaPlayer();
            mp.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
            mp.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build());
            mp.setDataSource(getApplicationContext(), Uri.parse(item.uriString));
            mp.setOnPreparedListener(new MediaPlayer.OnPreparedListener() {
                @Override
                public void onPrepared(MediaPlayer player) {
                    if (player != mediaPlayer) return;
                    isPrepared = true;
                    durationMs = Math.max(0, player.getDuration());
                    positionMs = 0;
                    attachEqToSession(player.getAudioSessionId());
                    syncGlobalEqPause(true);
                    player.start();
                    isPlaying = true;
                    ListeningStatsStore.onPlaybackStarted(
                        MusicPlayerService.this,
                        currentUri,
                        currentTitle,
                        currentArtist,
                        currentFormat,
                        durationMs
                    );
                    updateMediaSessionState();
                    updateNotification();
                    MainActivity.notifyPlayerStateChanged();
                }
            });
            mp.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override
                public void onCompletion(MediaPlayer player) {
                    if (player != mediaPlayer) return;
                    ListeningStatsStore.onPlaybackStopped(MusicPlayerService.this);
                    if ("one".equals(playMode)) {
                        playTrackAtIndex(currentIndex);
                    } else {
                        playNext(false);
                    }
                }
            });
            mp.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                @Override
                public boolean onError(MediaPlayer player, int what, int extra) {
                    if (player != mediaPlayer) return true;
                    ListeningStatsStore.onPlaybackStopped(MusicPlayerService.this);
                    lastError = "無法播放此音檔（" + item.name + "）";
                    isPlaying = false;
                    isPrepared = false;
                    syncGlobalEqPause(false);
                    updateMediaSessionState();
                    updateNotification();
                    MainActivity.notifyPlayerStateChanged();
                    return true;
                }
            });
            mediaPlayer = mp;
            mp.prepareAsync();
            updateMediaSessionMetadata();
            updateNotification();
            MainActivity.notifyPlayerStateChanged();
        } catch (Exception e) {
            lastError = "開啟音檔失敗：" + e.getMessage();
            isPlaying = false;
            isPrepared = false;
            syncGlobalEqPause(false);
            MainActivity.notifyPlayerStateChanged();
            CanonicsPlayerWidgetProvider.requestUpdate(this);
        }
    }


    public static void restoreLastTrackIfIdle(final Context ctx) {
        if (ctx == null || isPlaying || currentIndex >= 0) return;
        final String savedUri;
        final String savedName;
        try {
            android.content.SharedPreferences sp = ctx.getApplicationContext()
                .getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE);
            savedUri = sp.getString(KEY_LAST_TRACK_URI, "");
            savedName = sp.getString(KEY_LAST_TRACK_NAME, "");
        } catch (Exception e) {
            return;
        }
        if ((savedUri == null || savedUri.isEmpty()) && (savedName == null || savedName.isEmpty())) return;

        final int matchedIdx;
        final int playlistSize;
        final TrackItem matchedItem;
        synchronized (playlist) {
            playlistSize = playlist.size();
            if (playlistSize == 0) return;
            int idx = -1;
            if (savedUri != null && !savedUri.isEmpty()) {
                for (int i = 0; i < playlistSize; i++) {
                    if (savedUri.equals(playlist.get(i).uriString)) {
                        idx = i;
                        break;
                    }
                }
            }
            if (idx < 0 && savedName != null && !savedName.isEmpty()) {
                for (int i = 0; i < playlistSize; i++) {
                    if (savedName.equals(playlist.get(i).name)) {
                        idx = i;
                        break;
                    }
                }
            }
            if (idx < 0 || idx >= playlistSize) return;
            matchedIdx = idx;
            matchedItem = playlist.get(idx);
        }

        if (isPlaying || currentIndex >= 0) return;
        synchronized (activeQueue) {
            if (isPlaying || currentIndex >= 0) return;
            activeQueue.clear();
            for (int i = 0; i < playlistSize; i++) activeQueue.add(i);
            queuePosition = matchedIdx;
        }

        final long token = playToken.incrementAndGet();
        currentIndex = matchedIdx;
        currentUri = matchedItem.uriString;
        currentTitle = stripExtension(matchedItem.name);
        currentArtist = matchedItem.folder;
        currentAlbum = matchedItem.folder;
        currentFormat = matchedItem.ext.toUpperCase(Locale.US);
        currentArtDataUri = "";
        currentArtThumb = null;
        durationMs = 0;
        positionMs = 0;
        MainActivity.notifyPlayerStateChanged();

        final Context appCtx = ctx.getApplicationContext();
        metadataExecutor.execute(new Runnable() {
            @Override
            public void run() {
                MediaMetadataRetriever mmr = null;
                try {
                    mmr = new MediaMetadataRetriever();
                    mmr.setDataSource(appCtx, Uri.parse(matchedItem.uriString));
                    if (token != playToken.get()) return;
                    String t = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE);
                    String a = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST);
                    String alb = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM);
                    String durStr = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
                    if (t != null && !t.trim().isEmpty()) currentTitle = t.trim();
                    if (a != null && !a.trim().isEmpty()) currentArtist = a.trim();
                    if (alb != null && !alb.trim().isEmpty()) currentAlbum = alb.trim();
                    if (durStr != null && !durStr.trim().isEmpty()) {
                        try { durationMs = Math.max(0, Integer.parseInt(durStr.trim())); } catch (Exception ignored) {}
                    }
                    byte[] pic = mmr.getEmbeddedPicture();
                    if (pic != null && pic.length > 0 && pic.length <= 8 * 1024 * 1024 && token == playToken.get()) {
                        BitmapFactory.Options opts = new BitmapFactory.Options();
                        opts.inJustDecodeBounds = true;
                        BitmapFactory.decodeByteArray(pic, 0, pic.length, opts);
                        int maxDim = Math.max(opts.outWidth, opts.outHeight);
                        int sample = 1;
                        while (maxDim / sample > 480) sample *= 2;
                        opts.inJustDecodeBounds = false;
                        opts.inSampleSize = sample;
                        Bitmap bmp = BitmapFactory.decodeByteArray(pic, 0, pic.length, opts);
                        if (bmp != null) {
                            Bitmap thumb = createWidgetThumb(bmp);
                            ByteArrayOutputStream baos = new ByteArrayOutputStream();
                            bmp.compress(Bitmap.CompressFormat.JPEG, 82, baos);
                            bmp.recycle();
                            String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
                            if (token == playToken.get()) {
                                currentArtDataUri = "data:image/jpeg;base64," + b64;
                                currentArtThumb = thumb;
                            }
                        }
                    }
                    if (token == playToken.get()) {
                        MainActivity.notifyPlayerStateChanged();
                        CanonicsPlayerWidgetProvider.requestUpdate(appCtx);
                    }
                } catch (Exception ignored) {
                } finally {
                    if (mmr != null) {
                        try { mmr.release(); } catch (Exception ignored) {}
                    }
                }
            }
        });
    }

    private void loadMetadataAndArtAsync(String uriStr, long token) {
        MediaMetadataRetriever mmr = null;
        try {
            mmr = new MediaMetadataRetriever();
            mmr.setDataSource(getApplicationContext(), Uri.parse(uriStr));
            if (token != playToken.get()) return;
            String t = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE);
            String a = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST);
            String alb = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM);
            if (t != null && !t.trim().isEmpty()) currentTitle = t.trim();
            if (a != null && !a.trim().isEmpty()) currentArtist = a.trim();
            if (alb != null && !alb.trim().isEmpty()) currentAlbum = alb.trim();
            ListeningStatsStore.onTrackMetadataUpdated(uriStr, currentTitle, currentArtist, durationMs);

            byte[] pic = mmr.getEmbeddedPicture();
            if (pic != null && pic.length > 0 && pic.length <= 8 * 1024 * 1024 && token == playToken.get()) {
                BitmapFactory.Options opts = new BitmapFactory.Options();
                opts.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(pic, 0, pic.length, opts);
                int maxDim = Math.max(opts.outWidth, opts.outHeight);
                int sample = 1;
                while (maxDim / sample > 480) sample *= 2;
                opts.inJustDecodeBounds = false;
                opts.inSampleSize = sample;
                Bitmap bmp = BitmapFactory.decodeByteArray(pic, 0, pic.length, opts);
                if (bmp != null) {
                    Bitmap thumb = createWidgetThumb(bmp);
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    bmp.compress(Bitmap.CompressFormat.JPEG, 82, baos);
                    bmp.recycle();
                    String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
                    if (token == playToken.get()) {
                        currentArtDataUri = "data:image/jpeg;base64," + b64;
                        currentArtThumb = thumb;
                    }
                }
            }
            if (token == playToken.get()) {
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        if (token == playToken.get() && activeService == MusicPlayerService.this) {
                            updateMediaSessionMetadata();
                            updateNotification();
                            MainActivity.notifyPlayerStateChanged();
                        }
                    }
                });
            }
        } catch (Exception ignored) {
        } finally {
            if (mmr != null) {
                try { mmr.release(); } catch (Exception ignored) {}
            }
        }
    }

    private void attachEqToSession(int audioSessionId) {
        releasePlayerEq();
        if (Build.VERSION.SDK_INT < 28 || audioSessionId <= 0) return;
        try {
            DynamicsProcessing.Config.Builder cb = new DynamicsProcessing.Config.Builder(
                DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION,
                2, true, 10, false, 0, false, 0, true
            );
            playerEq = new DynamicsProcessing(0, audioSessionId, cb.build());
            applyEqToPlayer();
        } catch (Exception e) {
            releasePlayerEq();
            lastError = "專屬 EQ 掛載受限：" + e.getClass().getSimpleName();
        }
    }

    private void applyEqToPlayer() {
        if (playerEq == null || Build.VERSION.SDK_INT < 28) return;
        try {
            float[] localGains = sharedGains;
            playerEq.setInputGainAllChannelsTo(sharedPreamp);
            DynamicsProcessing.Eq eq = new DynamicsProcessing.Eq(true, true, 10);
            for (int i = 0; i < 10; i++) {
                float rawG = (localGains != null && i < localGains.length) ? localGains[i] : 0.0f;
                float g = (Float.isNaN(rawG) || Float.isInfinite(rawG)) ? 0.0f : Math.max(-12.0f, Math.min(12.0f, rawG));
                eq.setBand(i, new DynamicsProcessing.EqBand(true, BAND_UPPER_CUTOFFS[i], g));
            }
            playerEq.setPreEqAllChannelsTo(eq);
            DynamicsProcessing.Limiter lim = new DynamicsProcessing.Limiter(
                true, true, 0, 2.0f, 60.0f, 10.0f, -1.0f, 0.0f
            );
            playerEq.setLimiterAllChannelsTo(lim);
            playerEq.setEnabled(eqEnabled);
        } catch (Exception ignored) {}
    }

    private void resumeOrStartPlayback() {
        if (mediaPlayer != null && isPrepared) {
            if (requestAudioFocus()) {
                syncGlobalEqPause(true);
                mediaPlayer.start();
                isPlaying = true;
                ListeningStatsStore.onPlaybackResumed(
                    this, currentUri, currentTitle, currentArtist, currentFormat, durationMs
                );
                startMediaForeground();
                updateMediaSessionState();
                updateNotification();
                MainActivity.notifyPlayerStateChanged();
            }
        } else {
            int size;
            synchronized (playlist) { size = playlist.size(); }
            if (size == 0) {
                seedLastTrackForColdStart();
                synchronized (playlist) { size = playlist.size(); }
            }
            if (size > 0) {
                int target = currentIndex >= 0 && currentIndex < size ? currentIndex : 0;
                ensureQueueContains(target);
                playTrackAtIndex(target);
            } else {
                lastError = "請先開啟 App 選擇音樂資料夾";
                isPlaying = false;
                stopForeground(true);
                stopSelf();
                MainActivity.notifyPlayerStateChanged();
                CanonicsPlayerWidgetProvider.requestUpdate(this);
            }
        }
    }

    private void pausePlayback() {
        if (mediaPlayer != null && isPrepared && isPlaying) {
            try {
                positionMs = mediaPlayer.getCurrentPosition();
                mediaPlayer.pause();
            } catch (Exception ignored) {}
        }
        ListeningStatsStore.onPlaybackPaused(this);
        isPlaying = false;
        syncGlobalEqPause(false);
        updateMediaSessionState();
        updateNotification();
        MainActivity.notifyPlayerStateChanged();
    }

    private void playNext(boolean fromUser) {
        int nextTrackIdx = -1;
        synchronized (activeQueue) {
            if (!activeQueue.isEmpty()) {
                int qSize = activeQueue.size();
                if ("shuffle".equals(playMode) && qSize > 1) {
                    int nq = rng.nextInt(qSize);
                    if (nq == queuePosition) nq = (nq + 1) % qSize;
                    queuePosition = nq;
                } else {
                    queuePosition = (queuePosition + 1) % qSize;
                }
                nextTrackIdx = activeQueue.get(queuePosition);
            }
        }
        if (nextTrackIdx >= 0) {
            playTrackAtIndex(nextTrackIdx);
            return;
        }
        int size;
        synchronized (playlist) { size = playlist.size(); }
        if (size == 0) {
            seedLastTrackForColdStart();
            synchronized (playlist) { size = playlist.size(); }
        }
        if (size == 0) {
            lastError = "請先開啟 App 選擇音樂資料夾";
            isPlaying = false;
            stopForeground(true);
            stopSelf();
            MainActivity.notifyPlayerStateChanged();
            CanonicsPlayerWidgetProvider.requestUpdate(this);
            return;
        }
        playTrackAtIndex((currentIndex + 1) % size);
    }

    private void playPrev() {
        if (mediaPlayer != null && isPrepared) {
            try {
                if (mediaPlayer.getCurrentPosition() > 3500) {
                    mediaPlayer.seekTo(0);
                    positionMs = 0;
                    updateMediaSessionState();
                    MainActivity.notifyPlayerStateChanged();
                    return;
                }
            } catch (Exception ignored) {}
        }
        int prevTrackIdx = -1;
        synchronized (activeQueue) {
            if (!activeQueue.isEmpty()) {
                int qSize = activeQueue.size();
                queuePosition = (queuePosition - 1 + qSize) % qSize;
                prevTrackIdx = activeQueue.get(queuePosition);
            }
        }
        if (prevTrackIdx >= 0) {
            playTrackAtIndex(prevTrackIdx);
            return;
        }
        int size;
        synchronized (playlist) { size = playlist.size(); }
        if (size == 0) {
            seedLastTrackForColdStart();
            synchronized (playlist) { size = playlist.size(); }
        }
        if (size == 0) {
            lastError = "請先開啟 App 選擇音樂資料夾";
            isPlaying = false;
            stopForeground(true);
            stopSelf();
            MainActivity.notifyPlayerStateChanged();
            CanonicsPlayerWidgetProvider.requestUpdate(this);
            return;
        }
        playTrackAtIndex((currentIndex - 1 + size) % size);
    }

    private void seekToMs(int ms) {
        if (mediaPlayer != null && isPrepared) {
            int clamped = Math.max(0, Math.min(durationMs, ms));
            try {
                mediaPlayer.seekTo(clamped);
                positionMs = clamped;
                updateMediaSessionState();
                MainActivity.notifyPlayerStateChanged();
            } catch (Exception ignored) {}
        }
    }

    private void stopPlayerCompletely() {
        ListeningStatsStore.onPlaybackStopped(this);
        playToken.incrementAndGet();
        releaseMediaPlayerAndEq();
        abandonAudioFocus();
        isPlaying = false;
        isPrepared = false;
        positionMs = 0;
        syncGlobalEqPause(false);
        updateMediaSessionState();
        stopForeground(true);
        stopSelf();
        MainActivity.notifyPlayerStateChanged();
        CanonicsPlayerWidgetProvider.requestUpdate(this);
    }

    private void releasePlayerEq() {
        if (playerEq != null) {
            try { playerEq.setEnabled(false); playerEq.release(); } catch (Exception ignored) {}
            playerEq = null;
        }
    }

    private void releaseMediaPlayerAndEq() {
        isPrepared = false;
        releasePlayerEq();
        MediaPlayer mp = mediaPlayer;
        mediaPlayer = null;
        if (mp != null) {
            try {
                if (mp.isPlaying()) mp.stop();
                mp.reset();
                mp.release();
            } catch (Exception ignored) {}
        }
    }

    private void updateMediaSessionMetadata() {
        if (mediaSession == null) return;
        MediaMetadata.Builder mb = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle.isEmpty() ? "本機音樂" : currentTitle)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, currentArtist.isEmpty() ? "Canonics" : currentArtist)
            .putString(MediaMetadata.METADATA_KEY_ALBUM, currentAlbum)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs);
        mediaSession.setMetadata(mb.build());
    }

    private void updateMediaSessionState() {
        if (mediaSession == null) return;
        int state = isPlaying ? PlaybackState.STATE_PLAYING : (isPrepared ? PlaybackState.STATE_PAUSED : PlaybackState.STATE_STOPPED);
        long actions = PlaybackState.ACTION_PLAY
            | PlaybackState.ACTION_PAUSE
            | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_NEXT
            | PlaybackState.ACTION_SKIP_TO_PREVIOUS
            | PlaybackState.ACTION_SEEK_TO
            | PlaybackState.ACTION_STOP;
        PlaybackState ps = new PlaybackState.Builder()
            .setActions(actions)
            .setState(state, getLivePositionMs(), isPlaying ? 1.0f : 0.0f)
            .build();
        mediaSession.setPlaybackState(ps);
        updateMediaSessionMetadata();
    }

    private PendingIntent makeServicePi(String action, int reqCode) {
        Intent i = new Intent(this, MusicPlayerService.class);
        i.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, reqCode, i, flags);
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
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent contentPi = PendingIntent.getActivity(this, 10, openIntent, flags);

        String title = currentTitle.isEmpty() ? "耳機 EQ 本機播放器" : currentTitle;
        String eqTag = eqEnabled ? String.format(Locale.US, "10段EQ生效 (%.1f dB)", sharedPreamp) : "原聲 Bypass";
        String text = (currentArtist.isEmpty() ? "" : currentArtist + " · ") + eqTag;

        Notification.Builder nb = (Build.VERSION.SDK_INT >= 26)
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        nb.setContentTitle(title)
          .setContentText(text)
          .setSmallIcon(R.mipmap.ic_launcher)
          .setOngoing(isPlaying)
          .setContentIntent(contentPi)
          .addAction(android.R.drawable.ic_media_previous, "上一首", makeServicePi(ACTION_PREV, 11))
          .addAction(
              isPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
              isPlaying ? "暫停" : "播放",
              makeServicePi(ACTION_TOGGLE_PLAY, 12)
          )
          .addAction(android.R.drawable.ic_media_next, "下一首", makeServicePi(ACTION_NEXT, 13))
          .addAction(android.R.drawable.ic_menu_close_clear_cancel, "關閉", makeServicePi(ACTION_STOP, 14));

        if (mediaSession != null) {
            Notification.MediaStyle style = new Notification.MediaStyle()
                .setMediaSession(mediaSession.getSessionToken())
                .setShowActionsInCompactView(0, 1, 2);
            nb.setStyle(style);
        }
        return nb.build();
    }

    private void updateNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIF_ID, buildNotification());
        }
        CanonicsPlayerWidgetProvider.requestUpdate(this);
    }

    private void seedLastTrackForColdStart() {
        try {
            android.content.SharedPreferences sp = getSharedPreferences(PLAYER_PREFS, Context.MODE_PRIVATE);
            String savedUri = sp.getString(KEY_LAST_TRACK_URI, "");
            String savedName = sp.getString(KEY_LAST_TRACK_NAME, "");
            if (savedUri == null || savedUri.isEmpty()) return;
            String name = (savedName != null && !savedName.isEmpty()) ? savedName : "audio_track";
            String ext = MusicLibraryScanner.extractAudioExt(name);
            if (ext.isEmpty()) ext = "audio";
            TrackItem item = new TrackItem(savedUri, name, ext, "上次播放", 0L, 0L);
            synchronized (playlist) {
                if (playlist.isEmpty()) {
                    playlist.add(item);
                }
            }
        } catch (Exception ignored) {}
    }

    private static Bitmap createWidgetThumb(Bitmap src) {
        if (src == null) return null;
        try {
            int w = src.getWidth();
            int h = src.getHeight();
            if (w <= 0 || h <= 0) return null;
            int maxDim = Math.max(w, h);
            if (maxDim <= 160) {
                return src.copy(Bitmap.Config.RGB_565, false);
            }
            float scale = 160.0f / (float) maxDim;
            int tw = Math.max(1, Math.round(w * scale));
            int th = Math.max(1, Math.round(h * scale));
            Bitmap scaled = Bitmap.createScaledBitmap(src, tw, th, true);
            Bitmap compact = scaled.copy(Bitmap.Config.RGB_565, false);
            if (scaled != src && scaled != compact) {
                scaled.recycle();
            }
            return compact;
        } catch (Exception e) {
            return null;
        }
    }

    private static String stripExtension(String filename) {
        if (filename == null) return "";
        int dot = filename.lastIndexOf('.');
        return (dot > 0) ? filename.substring(0, dot) : filename;
    }

    @Override
    public void onDestroy() {
        ListeningStatsStore.onPlaybackStopped(this);
        playToken.incrementAndGet();
        mainHandler.removeCallbacksAndMessages(null);
        releaseMediaPlayerAndEq();
        abandonAudioFocus();
        if (noisyReceiverRegistered) {
            try { unregisterReceiver(noisyReceiver); } catch (Exception ignored) {}
            noisyReceiverRegistered = false;
        }
        if (mediaSession != null) {
            try { mediaSession.setActive(false); mediaSession.release(); } catch (Exception ignored) {}
            mediaSession = null;
        }
        isPlaying = false;
        activeService = null;
        CanonicsPlayerWidgetProvider.requestUpdate(this);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
