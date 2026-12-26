package com.eqassistant.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Thread-safe, zero-dependency offline listening history and duration tracker (Canonics v2.7.0).
 * Uses monotonic SystemClock.elapsedRealtime() inside MusicPlayerService so background,
 * lock-screen, and 4x2 home-screen widget playback are accounted accurately without seek inflation.
 */
final class ListeningStatsStore {
    private static final String PREFS_NAME = "eq_listening_stats_prefs";
    private static final String KEY_STATS_JSON = "listening_stats_v1";
    private static final int MAX_RECENT_ITEMS = 100;
    private static final int MAX_TRACK_ENTRIES = 2000;
    private static final int MAX_DAILY_ENTRIES = 365;
    private static final long MIN_HISTORY_RECORD_MS = 5000L;
    private static final long MAX_SINGLE_DELTA_MS = 12L * 3600L * 1000L;

    private static final Object LOCK = new Object();

    private static boolean loaded = false;
    private static long totalListenMs = 0L;
    private static int totalPlays = 0;
    private static final Map<String, Long> dailyMs = new HashMap<String, Long>();
    private static final Map<String, TrackStat> trackStats = new HashMap<String, TrackStat>();
    private static final List<HistoryEntry> recentHistory = new ArrayList<HistoryEntry>();

    // Active playback session state (protected by LOCK)
    private static boolean isSessionPlaying = false;
    private static long playStartElapsedMs = 0L;
    private static String activeUri = "";
    private static String activeTitle = "";
    private static String activeArtist = "";
    private static String activeFormat = "";
    private static int activeDurationMs = 0;
    private static long sessionAccumulatedMs = 0L;
    private static boolean sessionPlayCounted = false;

    static final class TrackStat {
        String uri;
        String title;
        String artist;
        String format;
        long totalListenMs;
        int playCount;
        long lastPlayedAt;

        TrackStat(String uri, String title, String artist, String format, long totalListenMs, int playCount, long lastPlayedAt) {
            this.uri = uri;
            this.title = title;
            this.artist = artist;
            this.format = format;
            this.totalListenMs = totalListenMs;
            this.playCount = playCount;
            this.lastPlayedAt = lastPlayedAt;
        }
    }

    static final class HistoryEntry {
        String uri;
        String title;
        String artist;
        String format;
        long listenedMs;
        long playedAt;

        HistoryEntry(String uri, String title, String artist, String format, long listenedMs, long playedAt) {
            this.uri = uri;
            this.title = title;
            this.artist = artist;
            this.format = format;
            this.listenedMs = listenedMs;
            this.playedAt = playedAt;
        }
    }

    private ListeningStatsStore() {}

    static void onPlaybackStarted(Context ctx, String uri, String title, String artist, String format, int durationMs) {
        if (ctx == null || uri == null || uri.isEmpty()) return;
        final Context appCtx = ctx.getApplicationContext();
        final String snapshotToSave;
        synchronized (LOCK) {
            ensureLoadedLocked(appCtx);
            boolean dirty = flushLocked(true);
            activeUri = uri;
            activeTitle = safeStr(title);
            activeArtist = safeStr(artist);
            activeFormat = safeStr(format);
            activeDurationMs = Math.max(0, durationMs);
            sessionAccumulatedMs = 0L;
            sessionPlayCounted = false;
            isSessionPlaying = true;
            playStartElapsedMs = SystemClock.elapsedRealtime();
            snapshotToSave = dirty ? serializeLocked() : null;
        }
        if (snapshotToSave != null) {
            persistAsync(appCtx, snapshotToSave);
        }
    }

    static void onPlaybackResumed(Context ctx, String uri, String title, String artist, String format, int durationMs) {
        if (ctx == null || uri == null || uri.isEmpty()) return;
        final Context appCtx = ctx.getApplicationContext();
        final String snapshotToSave;
        synchronized (LOCK) {
            ensureLoadedLocked(appCtx);
            boolean dirty = false;
            if (!uri.equals(activeUri)) {
                dirty = flushLocked(true);
                activeUri = uri;
                activeTitle = safeStr(title);
                activeArtist = safeStr(artist);
                activeFormat = safeStr(format);
                activeDurationMs = Math.max(0, durationMs);
                sessionAccumulatedMs = 0L;
                sessionPlayCounted = false;
            } else {
                if (title != null && !title.isEmpty()) activeTitle = title;
                if (artist != null && !artist.isEmpty()) activeArtist = artist;
                if (format != null && !format.isEmpty()) activeFormat = format;
                if (durationMs > 0) activeDurationMs = durationMs;
            }
            isSessionPlaying = true;
            playStartElapsedMs = SystemClock.elapsedRealtime();
            snapshotToSave = dirty ? serializeLocked() : null;
        }
        if (snapshotToSave != null) {
            persistAsync(appCtx, snapshotToSave);
        }
    }

    static void onTrackMetadataUpdated(String uri, String title, String artist, int durationMs) {
        if (uri == null || uri.isEmpty()) return;
        synchronized (LOCK) {
            if (uri.equals(activeUri)) {
                if (title != null && !title.isEmpty()) activeTitle = title;
                if (artist != null && !artist.isEmpty()) activeArtist = artist;
                if (durationMs > 0) activeDurationMs = durationMs;
            }
            TrackStat ts = trackStats.get(uri);
            if (ts != null) {
                if (title != null && !title.isEmpty()) ts.title = title;
                if (artist != null && !artist.isEmpty()) ts.artist = artist;
            }
            for (int i = 0; i < recentHistory.size() && i < 5; i++) {
                HistoryEntry h = recentHistory.get(i);
                if (uri.equals(h.uri)) {
                    if (title != null && !title.isEmpty()) h.title = title;
                    if (artist != null && !artist.isEmpty()) h.artist = artist;
                }
            }
        }
    }

    static void onPlaybackPaused(Context ctx) {
        if (ctx == null) return;
        final Context appCtx = ctx.getApplicationContext();
        final String snapshotToSave;
        synchronized (LOCK) {
            ensureLoadedLocked(appCtx);
            boolean dirty = flushLocked(false);
            isSessionPlaying = false;
            playStartElapsedMs = 0L;
            snapshotToSave = dirty ? serializeLocked() : null;
        }
        if (snapshotToSave != null) {
            persistAsync(appCtx, snapshotToSave);
        }
    }

    static void onPlaybackStopped(Context ctx) {
        if (ctx == null) return;
        final Context appCtx = ctx.getApplicationContext();
        final String snapshotToSave;
        synchronized (LOCK) {
            ensureLoadedLocked(appCtx);
            boolean dirty = flushLocked(true);
            isSessionPlaying = false;
            playStartElapsedMs = 0L;
            activeUri = "";
            activeTitle = "";
            activeArtist = "";
            activeFormat = "";
            activeDurationMs = 0;
            sessionAccumulatedMs = 0L;
            sessionPlayCounted = false;
            snapshotToSave = dirty ? serializeLocked() : null;
        }
        if (snapshotToSave != null) {
            persistAsync(appCtx, snapshotToSave);
        }
    }

    static String getStatsJson(Context ctx) {
        if (ctx == null) return "{}";
        final Context appCtx = ctx.getApplicationContext();
        final String snapshotToSave;
        final String responseJson;
        synchronized (LOCK) {
            ensureLoadedLocked(appCtx);
            boolean dirty = flushLocked(false);
            snapshotToSave = dirty ? serializeLocked() : null;
            responseJson = buildClientResponseLocked();
        }
        if (snapshotToSave != null) {
            persistAsync(appCtx, snapshotToSave);
        }
        return responseJson;
    }

    static boolean clearAll(Context ctx) {
        if (ctx == null) return false;
        final Context appCtx = ctx.getApplicationContext();
        synchronized (LOCK) {
            loaded = true;
            totalListenMs = 0L;
            totalPlays = 0;
            dailyMs.clear();
            trackStats.clear();
            recentHistory.clear();
            sessionAccumulatedMs = 0L;
            sessionPlayCounted = false;
            if (isSessionPlaying) {
                playStartElapsedMs = SystemClock.elapsedRealtime();
            }
        }
        persistAsync(appCtx, "{}");
        return true;
    }

    private static boolean flushLocked(boolean finalizeSession) {
        boolean dirty = false;
        long nowWall = System.currentTimeMillis();

        if (isSessionPlaying && playStartElapsedMs > 0L && !activeUri.isEmpty()) {
            long nowElapsed = SystemClock.elapsedRealtime();
            long delta = nowElapsed - playStartElapsedMs;
            playStartElapsedMs = nowElapsed;
            if (delta > 0L && delta <= MAX_SINGLE_DELTA_MS) {
                totalListenMs += delta;
                sessionAccumulatedMs += delta;
                String todayKey = formatDayKey(nowWall);
                Long prevDay = dailyMs.get(todayKey);
                dailyMs.put(todayKey, (prevDay != null ? prevDay : 0L) + delta);
                pruneDailyLocked();

                TrackStat ts = trackStats.get(activeUri);
                if (ts == null) {
                    ts = new TrackStat(
                        activeUri,
                        activeTitle.isEmpty() ? "未命名音檔" : activeTitle,
                        activeArtist,
                        activeFormat,
                        0L,
                        0,
                        nowWall
                    );
                    trackStats.put(activeUri, ts);
                }
                if (!activeTitle.isEmpty()) ts.title = activeTitle;
                if (!activeArtist.isEmpty()) ts.artist = activeArtist;
                if (!activeFormat.isEmpty()) ts.format = activeFormat;
                ts.totalListenMs += delta;
                ts.lastPlayedAt = nowWall;

                long playThresholdMs = (activeDurationMs > 0)
                    ? Math.max(MIN_HISTORY_RECORD_MS, Math.min(30000L, activeDurationMs / 2L))
                    : 30000L;
                if (!sessionPlayCounted && sessionAccumulatedMs >= playThresholdMs) {
                    sessionPlayCounted = true;
                    totalPlays += 1;
                    ts.playCount += 1;
                }
                pruneTracksLocked();
                dirty = true;
            }
        }

        if (finalizeSession && !activeUri.isEmpty() && sessionAccumulatedMs >= MIN_HISTORY_RECORD_MS) {
            HistoryEntry entry = new HistoryEntry(
                activeUri,
                activeTitle.isEmpty() ? "未命名音檔" : activeTitle,
                activeArtist,
                activeFormat,
                sessionAccumulatedMs,
                nowWall
            );
            for (int i = recentHistory.size() - 1; i >= 0; i--) {
                if (activeUri.equals(recentHistory.get(i).uri)) {
                    recentHistory.remove(i);
                }
            }
            recentHistory.add(0, entry);
            while (recentHistory.size() > MAX_RECENT_ITEMS) {
                recentHistory.remove(recentHistory.size() - 1);
            }
            sessionAccumulatedMs = 0L;
            sessionPlayCounted = false;
            dirty = true;
        }
        return dirty;
    }

    private static void pruneDailyLocked() {
        if (dailyMs.size() <= MAX_DAILY_ENTRIES) return;
        List<String> keys = new ArrayList<String>(dailyMs.keySet());
        Collections.sort(keys);
        int removeCount = keys.size() - MAX_DAILY_ENTRIES;
        for (int i = 0; i < removeCount; i++) {
            dailyMs.remove(keys.get(i));
        }
    }

    private static void pruneTracksLocked() {
        if (trackStats.size() <= MAX_TRACK_ENTRIES) return;
        List<TrackStat> all = new ArrayList<TrackStat>(trackStats.values());
        Collections.sort(all, new Comparator<TrackStat>() {
            @Override
            public int compare(TrackStat a, TrackStat b) {
                return Long.compare(a.lastPlayedAt, b.lastPlayedAt);
            }
        });
        int removeCount = all.size() - MAX_TRACK_ENTRIES;
        for (int i = 0; i < removeCount; i++) {
            trackStats.remove(all.get(i).uri);
        }
    }

    private static void ensureLoadedLocked(Context appCtx) {
        if (loaded) return;
        loaded = true;
        try {
            SharedPreferences sp = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String raw = sp.getString(KEY_STATS_JSON, "");
            if (raw == null || raw.isEmpty()) return;
            JSONObject root = new JSONObject(raw);
            totalListenMs = Math.max(0L, root.optLong("totalListenMs", 0L));
            totalPlays = Math.max(0, root.optInt("totalPlays", 0));

            JSONObject dObj = root.optJSONObject("dailyMs");
            if (dObj != null) {
                Iterator<String> it = dObj.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    long v = Math.max(0L, dObj.optLong(k, 0L));
                    if (v > 0L) dailyMs.put(k, v);
                }
            }

            JSONArray tArr = root.optJSONArray("tracks");
            if (tArr != null) {
                for (int i = 0; i < tArr.length(); i++) {
                    JSONObject o = tArr.optJSONObject(i);
                    if (o == null) continue;
                    String u = o.optString("uri", "");
                    if (u.isEmpty()) continue;
                    trackStats.put(u, new TrackStat(
                        u,
                        o.optString("title", ""),
                        o.optString("artist", ""),
                        o.optString("format", ""),
                        Math.max(0L, o.optLong("totalListenMs", 0L)),
                        Math.max(0, o.optInt("playCount", 0)),
                        Math.max(0L, o.optLong("lastPlayedAt", 0L))
                    ));
                }
            }

            JSONArray rArr = root.optJSONArray("recent");
            if (rArr != null) {
                HashSet<String> seenRecentUris = new HashSet<String>();
                for (int i = 0; i < rArr.length() && recentHistory.size() < MAX_RECENT_ITEMS; i++) {
                    JSONObject o = rArr.optJSONObject(i);
                    if (o == null) continue;
                    String u = o.optString("uri", "");
                    if (u.isEmpty() || !seenRecentUris.add(u)) continue;
                    recentHistory.add(new HistoryEntry(
                        u,
                        o.optString("title", ""),
                        o.optString("artist", ""),
                        o.optString("format", ""),
                        Math.max(0L, o.optLong("listenedMs", 0L)),
                        Math.max(0L, o.optLong("playedAt", 0L))
                    ));
                }
            }
        } catch (Exception ignored) {}
    }

    private static String serializeLocked() {
        try {
            JSONObject root = new JSONObject();
            root.put("totalListenMs", totalListenMs);
            root.put("totalPlays", totalPlays);

            JSONObject dObj = new JSONObject();
            for (Map.Entry<String, Long> e : dailyMs.entrySet()) {
                dObj.put(e.getKey(), e.getValue());
            }
            root.put("dailyMs", dObj);

            JSONArray tArr = new JSONArray();
            for (TrackStat ts : trackStats.values()) {
                JSONObject o = new JSONObject();
                o.put("uri", ts.uri);
                o.put("title", ts.title);
                o.put("artist", ts.artist);
                o.put("format", ts.format);
                o.put("totalListenMs", ts.totalListenMs);
                o.put("playCount", ts.playCount);
                o.put("lastPlayedAt", ts.lastPlayedAt);
                tArr.put(o);
            }
            root.put("tracks", tArr);

            JSONArray rArr = new JSONArray();
            for (HistoryEntry h : recentHistory) {
                JSONObject o = new JSONObject();
                o.put("uri", h.uri);
                o.put("title", h.title);
                o.put("artist", h.artist);
                o.put("format", h.format);
                o.put("listenedMs", h.listenedMs);
                o.put("playedAt", h.playedAt);
                rArr.put(o);
            }
            root.put("recent", rArr);
            return root.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    private static String buildClientResponseLocked() {
        try {
            long now = System.currentTimeMillis();
            String todayKey = formatDayKey(now);
            Long todayVal = dailyMs.get(todayKey);
            long todayListenMs = todayVal != null ? todayVal : 0L;

            long last7DaysMs = 0L;
            Calendar cal = Calendar.getInstance();
            cal.setTimeInMillis(now);
            for (int d = 0; d < 7; d++) {
                String k = formatDayKey(cal.getTimeInMillis());
                Long v = dailyMs.get(k);
                if (v != null) last7DaysMs += v;
                cal.add(Calendar.DAY_OF_YEAR, -1);
            }

            List<TrackStat> byDur = new ArrayList<TrackStat>(trackStats.values());
            Collections.sort(byDur, new Comparator<TrackStat>() {
                @Override
                public int compare(TrackStat a, TrackStat b) {
                    int c = Long.compare(b.totalListenMs, a.totalListenMs);
                    return (c != 0) ? c : Integer.compare(b.playCount, a.playCount);
                }
            });

            List<TrackStat> byPlays = new ArrayList<TrackStat>(trackStats.values());
            Collections.sort(byPlays, new Comparator<TrackStat>() {
                @Override
                public int compare(TrackStat a, TrackStat b) {
                    int c = Integer.compare(b.playCount, a.playCount);
                    return (c != 0) ? c : Long.compare(b.totalListenMs, a.totalListenMs);
                }
            });

            JSONObject out = new JSONObject();
            out.put("totalListenMs", totalListenMs);
            out.put("totalPlays", totalPlays);
            out.put("todayListenMs", todayListenMs);
            out.put("last7DaysListenMs", last7DaysMs);
            out.put("trackCount", trackStats.size());

            JSONArray rArr = new JSONArray();
            for (HistoryEntry h : recentHistory) {
                JSONObject o = new JSONObject();
                o.put("uri", h.uri);
                o.put("title", h.title);
                o.put("artist", h.artist);
                o.put("format", h.format);
                o.put("listenedMs", h.listenedMs);
                o.put("playedAt", h.playedAt);
                rArr.put(o);
            }
            out.put("recent", rArr);

            out.put("topByDuration", trackListToJson(byDur, 50));
            out.put("topByPlays", trackListToJson(byPlays, 50));
            return out.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    private static JSONArray trackListToJson(List<TrackStat> list, int limit) {
        JSONArray arr = new JSONArray();
        int n = Math.min(list.size(), limit);
        for (int i = 0; i < n; i++) {
            TrackStat ts = list.get(i);
            try {
                JSONObject o = new JSONObject();
                o.put("uri", ts.uri);
                o.put("title", ts.title);
                o.put("artist", ts.artist);
                o.put("format", ts.format);
                o.put("totalListenMs", ts.totalListenMs);
                o.put("playCount", ts.playCount);
                o.put("lastPlayedAt", ts.lastPlayedAt);
                arr.put(o);
            } catch (Exception ignored) {}
        }
        return arr;
    }

    private static void persistAsync(Context appCtx, String json) {
        try {
            appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_STATS_JSON, json)
                .apply();
        } catch (Exception ignored) {}
    }

    private static String formatDayKey(long wallMs) {
        SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        return sdf.format(new Date(wallMs));
    }

    private static String safeStr(String s) {
        return s != null ? s : "";
    }
}
