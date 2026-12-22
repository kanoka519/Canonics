package com.eqassistant.app;

import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.widget.Toast;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Managed off-main-thread SAF music library scanner, file importer, and export writer.
 * Uses a single serialized background executor and generation tokens so overlapping scans
 * cleanly cancel stale work without racing on MusicPlayerService.playlist.
 */
final class MusicLibraryScanner {
    private static final long MIN_MUSIC_SIZE_BYTES = 400L * 1024L;          // Filter out < 400 KB chimes/voice clips
    private static final long DURATION_CHECK_CEILING_BYTES = 1536L * 1024L; // Fast duration check for 400 KB - 1.5 MB clips
    private static final long MIN_MUSIC_DURATION_MS = 45000L;               // Filter out clips shorter than 45 seconds
    private static final int MAX_SCAN_DEPTH = 6;
    private static final int MAX_SCAN_TRACKS = 5000;

    private final MainActivity host;
    private final ExecutorService ioExecutor;
    private final AtomicInteger scanGeneration = new AtomicInteger(0);

    MusicLibraryScanner(MainActivity host) {
        this.host = host;
        this.ioExecutor = Executors.newSingleThreadExecutor(new ThreadFactory() {
            @Override
            public Thread newThread(Runnable r) {
                Thread t = new Thread(r, "Canonics-IO-Worker");
                t.setDaemon(true);
                return t;
            }
        });
    }

    boolean isScanFilterEnabled() {
        try {
            return host.getSharedPreferences(MainActivity.PLAYER_PREFS, Context.MODE_PRIVATE)
                .getBoolean(MainActivity.KEY_SCAN_FILTER_ENABLED, true);
        } catch (Exception e) {
            return true;
        }
    }

    static String extractAudioExt(String displayName) {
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
            mmr.setDataSource(host.getApplicationContext(), docUri);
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

    void scanAsync(final Uri treeUri, final boolean notifyToast) {
        if (treeUri == null || ioExecutor.isShutdown()) return;
        final int gen = scanGeneration.incrementAndGet();
        final boolean filterOn = isScanFilterEnabled();
        try {
            ioExecutor.execute(new Runnable() {
                @Override
                public void run() {
                    scanMusicTreeInternal(treeUri, notifyToast, filterOn, gen);
                }
            });
        } catch (Exception ignored) {}
    }

    private void scanMusicTreeInternal(Uri treeUri, final boolean notifyToast, boolean filterOn, int gen) {
        if (isScanCancelled(gen)) return;
        final List<MusicPlayerService.TrackItem> found = new ArrayList<MusicPlayerService.TrackItem>();
        final int[] skippedCount = new int[] { 0 };
        try {
            String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
            scanFolderDocId(treeUri, rootDocId, "", found, skippedCount, 0, filterOn, gen);
            if (isScanCancelled(gen)) return;
            Collections.sort(found, new Comparator<MusicPlayerService.TrackItem>() {
                @Override
                public int compare(MusicPlayerService.TrackItem a, MusicPlayerService.TrackItem b) {
                    return a.name.compareToIgnoreCase(b.name);
                }
            });
        } catch (Exception e) {
            if (notifyToast && !isScanCancelled(gen)) {
                host.runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (!host.isFinishing() && !host.isDestroyed()) {
                            Toast.makeText(host, "讀取音樂資料夾失敗", Toast.LENGTH_SHORT).show();
                        }
                    }
                });
            }
            return;
        }

        if (isScanCancelled(gen)) return;
        synchronized (MusicPlayerService.playlist) {
            MusicPlayerService.playlist.clear();
            MusicPlayerService.playlist.addAll(found);
            if (MusicPlayerService.currentIndex >= found.size()) {
                MusicPlayerService.currentIndex = -1;
            }
        }
        final int newSize = found.size();
        synchronized (MusicPlayerService.activeQueue) {
            if (newSize == 0) {
                MusicPlayerService.activeQueue.clear();
                MusicPlayerService.queuePosition = -1;
            } else {
                boolean hasOutOfBounds = false;
                for (int qIdx : MusicPlayerService.activeQueue) {
                    if (qIdx < 0 || qIdx >= newSize) {
                        hasOutOfBounds = true;
                        break;
                    }
                }
                if (hasOutOfBounds || MusicPlayerService.activeQueue.isEmpty()) {
                    MusicPlayerService.activeQueue.clear();
                    for (int i = 0; i < newSize; i++) MusicPlayerService.activeQueue.add(i);
                    int cur = MusicPlayerService.currentIndex;
                    MusicPlayerService.queuePosition = (cur >= 0 && cur < newSize) ? cur : -1;
                }
            }
        }
        MusicPlayerService.restoreLastTrackIfIdle(host);
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (host.isFinishing() || host.isDestroyed()) return;
                if (notifyToast) {
                    String msg = "已載入 " + found.size() + " 首音樂";
                    if (skippedCount[0] > 0) {
                        msg += "（已自動過濾 " + skippedCount[0] + " 個過小／過短音檔）";
                    }
                    Toast.makeText(host, msg, Toast.LENGTH_LONG).show();
                }
                host.evalJs("if (typeof window.onLocalPlaylistLoaded === 'function') window.onLocalPlaylistLoaded();");
                CanonicsPlayerWidgetProvider.requestUpdate(host);
            }
        });
    }

    private boolean isScanCancelled(int gen) {
        return gen != scanGeneration.get() || Thread.currentThread().isInterrupted();
    }

    private void scanFolderDocId(
        Uri treeUri,
        String parentDocId,
        String relFolder,
        List<MusicPlayerService.TrackItem> out,
        int[] skippedCount,
        int depth,
        boolean filterOn,
        int gen
    ) {
        if (depth > MAX_SCAN_DEPTH || out.size() >= MAX_SCAN_TRACKS || isScanCancelled(gen)) return;
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        Cursor c = null;
        try {
            c = host.getContentResolver().query(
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
            while (c.moveToNext() && out.size() < MAX_SCAN_TRACKS) {
                if (isScanCancelled(gen)) return;
                String docId = c.getString(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                long size = c.isNull(3) ? 0L : c.getLong(3);
                long mod = c.isNull(4) ? 0L : c.getLong(4);
                if (name == null || name.startsWith(".")) continue;
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if (isExcludedNonMusicFolder(name)) continue;
                    String nextRel = relFolder.isEmpty() ? name : (relFolder + " / " + name);
                    scanFolderDocId(treeUri, docId, nextRel, out, skippedCount, depth + 1, filterOn, gen);
                } else {
                    String ext = extractAudioExt(name);
                    if (!ext.isEmpty()) {
                        if (filterOn && size > 0L && size < MIN_MUSIC_SIZE_BYTES) {
                            skippedCount[0]++;
                            continue;
                        }
                        Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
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

    void importFilesAsync(final List<Uri> picked) {
        if (picked == null || picked.isEmpty() || ioExecutor.isShutdown()) return;
        try {
            ioExecutor.execute(new Runnable() {
                @Override
                public void run() {
                    final List<MusicPlayerService.TrackItem> items = new ArrayList<MusicPlayerService.TrackItem>(picked.size());
                    long now = System.currentTimeMillis();
                    for (Uri u : picked) {
                        if (Thread.currentThread().isInterrupted()) return;
                        try {
                            host.getContentResolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        } catch (Exception ignored) {}
                        String name = queryDisplayName(u);
                        String ext = extractAudioExt(name);
                        if (ext.isEmpty()) ext = "audio";
                        items.add(new MusicPlayerService.TrackItem(u.toString(), name, ext, "手動加入", 0L, now));
                    }
                    if (items.isEmpty()) return;
                    synchronized (MusicPlayerService.playlist) {
                        MusicPlayerService.playlist.addAll(items);
                    }
                    final int added = items.size();
                    host.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (host.isFinishing() || host.isDestroyed()) return;
                            Toast.makeText(host, "已加入 " + added + " 首音檔至歌單", Toast.LENGTH_SHORT).show();
                            host.evalJs("if (typeof window.onLocalPlaylistLoaded === 'function') window.onLocalPlaylistLoaded();");
                            CanonicsPlayerWidgetProvider.requestUpdate(host);
                        }
                    });
                }
            });
        } catch (Exception ignored) {}
    }

    void writeExportAsync(final Uri uri, final String filename, final String content) {
        if (uri == null || content == null || ioExecutor.isShutdown()) return;
        final String displayName = (filename != null && !filename.isEmpty()) ? filename : "headphone_eq.txt";
        try {
            ioExecutor.execute(new Runnable() {
                @Override
                public void run() {
                    try (OutputStream os = host.getContentResolver().openOutputStream(uri)) {
                        if (os != null) {
                            os.write(content.getBytes(StandardCharsets.UTF_8));
                            os.flush();
                            host.runOnUiThread(new Runnable() {
                                @Override
                                public void run() {
                                    if (!host.isFinishing() && !host.isDestroyed()) {
                                        Toast.makeText(host, "已儲存 " + displayName, Toast.LENGTH_SHORT).show();
                                    }
                                }
                            });
                        }
                    } catch (final Exception e) {
                        host.runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                if (!host.isFinishing() && !host.isDestroyed()) {
                                    Toast.makeText(host, "儲存失敗：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                                }
                            }
                        });
                    }
                }
            });
        } catch (Exception ignored) {}
    }

    private String queryDisplayName(Uri uri) {
        Cursor c = null;
        try {
            c = host.getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null);
            if (c != null && c.moveToFirst()) {
                String dn = c.getString(0);
                if (dn != null && !dn.trim().isEmpty()) {
                    return dn;
                }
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

    void shutdown() {
        scanGeneration.incrementAndGet();
        ioExecutor.shutdownNow();
    }
}
