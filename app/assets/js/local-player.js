/* Canonics Standalone Modern OLED Local Music Player & Queue Controller (v2.5.0) */
(function (root) {
  'use strict';
  const Canonics = root.Canonics = root.Canonics || {};

  function create(deps) {
    const {
      state, audio, applyAudioParameters, applySavedPresetToTuner,
      applySingleBandGain, closeBandNumericModal, closeBlindTestIfActive,
      closePresetLibraryModal, closeScreening, drawPlot,
      openPresetLibraryModal, renderSliders, renderTelemetry,
      setPlayingState, showToast, switchStep
    } = deps;
    const { FREQS, FREQ_LABELS, escapeHtml, analyzeEQ } = Canonics.DSP;
    const Bridge = Canonics.Bridge;

// =========================================================================
// 12. STANDALONE MODERN OLED LOCAL MUSIC PLAYER (v1.4.0)
// =========================================================================
let localPlaylistCache = [];
let localPlayerSeeking = false;
let localPlayerEqEnabled = true;
let localPlayerTimer = null;

// Library UI State
let plibTab = 'all';            // 'all' | 'folders' | 'albums' | 'favorites' | 'history'
let historySubTab = 'recent';   // 'recent' | 'top_duration' | 'top_plays'
let clearHistoryConfirmUntil = 0;
let plibFilterSqOnly = false;
const VALID_SORT_MODES = ['name_asc', 'name_desc', 'recent', 'folder', 'size_desc'];
const SORT_MODE_STORAGE_KEY = 'canonics_sort_mode_v1';
function loadSavedSortMode() {
  const m = Bridge ? Bridge.storage.load('sort_mode_v1', SORT_MODE_STORAGE_KEY, '') : '';
  return VALID_SORT_MODES.includes(m) ? m : 'name_asc';
}
function persistSortMode(mode) {
  const valid = VALID_SORT_MODES.includes(mode) ? mode : 'name_asc';
  if (Bridge) Bridge.storage.save('sort_mode_v1', valid, SORT_MODE_STORAGE_KEY);
}
let plibSortMode = loadSavedSortMode();  // 'name_asc' | 'name_desc' | 'recent' | 'folder' | 'size_desc'
let plibSelectedFolder = null;
let plibSelectedAlbumId = null;
let customAlbums = [];          // [{ id, name, trackUris: [] }]
let favoriteUris = new Set();
let sheetTargetTrack = null;
let npActiveTab = 'song';       // 'presets' | 'song' | 'eq'
let lastPlayerStateObj = null;

function stripAudioExt(name) {
  const s = String(name || '');
  const dot = s.lastIndexOf('.');
  return dot > 0 ? s.slice(0, dot) : s;
}

function isLosslessExt(ext) {
  const e = String(ext || '').toLowerCase();
  return e === 'flac' || e === 'wav' || e === 'alac';
}

function formatFileSizeMb(bytes) {
  const b = Number(bytes) || 0;
  if (b <= 0) return '';
  return (b / (1024 * 1024)).toFixed(1) + ' MB';
}

function formatMsToTime(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}

function loadAlbumsAndFavorites() {
  try {
    const aRaw = Bridge.storage.load('custom_albums_json_v1', 'eq_custom_albums_v1', '');
    const parsedA = aRaw ? JSON.parse(aRaw) : [];
    customAlbums = Array.isArray(parsedA) ? parsedA.filter((x) => x && x.id && x.name && Array.isArray(x.trackUris)) : [];
  } catch (e) { customAlbums = []; }

  try {
    const fRaw = Bridge.storage.load('favorites_json_v1', 'eq_favorites_v1', '');
    const parsedF = fRaw ? JSON.parse(fRaw) : [];
    favoriteUris = new Set(Array.isArray(parsedF) ? parsedF : []);
  } catch (e) { favoriteUris = new Set(); }
}

function persistCustomAlbums() {
  const str = JSON.stringify(customAlbums);
  try { localStorage.setItem('eq_custom_albums_v1', str); } catch (e) {}
  Bridge.storage.save('custom_albums_json_v1', str, 'eq_custom_albums_v1');
}

function persistFavorites() {
  const str = JSON.stringify(Array.from(favoriteUris));
  try { localStorage.setItem('eq_favorites_v1', str); } catch (e) {}
  Bridge.storage.save('favorites_json_v1', str, 'eq_favorites_v1');
}

function toggleFavoriteUri(uri) {
  if (!uri) return false;
  let added = false;
  if (favoriteUris.has(uri)) {
    favoriteUris.delete(uri);
  } else {
    favoriteUris.add(uri);
    added = true;
  }
  persistFavorites();
  updateNowPlayingFavIcon();
  if (plibTab === 'favorites') renderLocalPlaylist();
  return added;
}

function syncEqToLocalPlayer() {
  const metrics = analyzeEQ(state.gains);
  const npPreamp = document.getElementById('np-eq-preamp-badge');
  if (npPreamp) npPreamp.textContent = `Preamp ${metrics.safePreampDb.toFixed(1)} dB`;
  if (Bridge.has('playerUpdateEq')) {
    const effectiveOn = localPlayerEqEnabled && state.abMode !== 'bypass';
    Bridge.player.updateEq(state.gains.map((g) => g.toFixed(2)), Number(metrics.safePreampDb.toFixed(2)), effectiveOn);
  }
}

function getFilteredAndSortedTracks(sourceTracks) {
  const q = (document.getElementById('player-search-input')?.value || '').trim().toLowerCase();
  let list = sourceTracks.slice();
  if (plibFilterSqOnly) {
    list = list.filter((t) => isLosslessExt(t.ext));
  }
  if (q) {
    list = list.filter((t) =>
      t.name.toLowerCase().includes(q) ||
      (t.folder || '').toLowerCase().includes(q) ||
      (t.ext || '').toLowerCase().includes(q)
    );
  }
  if (plibSortMode === 'name_asc') {
    list.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
  } else if (plibSortMode === 'name_desc') {
    list.sort((a, b) => b.name.localeCompare(a.name, 'zh-Hant'));
  } else if (plibSortMode === 'recent') {
    list.sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
  } else if (plibSortMode === 'folder') {
    list.sort((a, b) => (a.folder || '').localeCompare(b.folder || '', 'zh-Hant') || a.name.localeCompare(b.name, 'zh-Hant'));
  } else if (plibSortMode === 'size_desc') {
    list.sort((a, b) => (b.size || 0) - (a.size || 0));
  }
  return list;
}

function playTracksAsQueue(trackList, startPos) {
  if (!trackList || trackList.length === 0) return;
  if (!Bridge.has('playerPlayQueue')) {
    showToast('本機音樂播放器需在 Android APK 內使用');
    return;
  }
  if (state.isPlaying) setPlayingState(false);
  syncEqToLocalPlayer();
  Bridge.player.playQueue(trackList.map((t) => t.index), Math.max(0, startPos || 0));
}

function renderTrackRows(listEl, tracks) {
  const curIdx = lastPlayerStateObj ? lastPlayerStateObj.index : -1;
  if (tracks.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'py-16 text-center space-y-2';
    const p1 = document.createElement('p');
    p1.className = 'text-sm text-zinc-400';
    p1.textContent = localPlaylistCache.length === 0 ? '尚未掃描本機音樂資料夾' : '找不到符合條件的歌曲';
    const p2 = document.createElement('p');
    p2.className = 'text-xs text-zinc-600';
    p2.textContent = localPlaylistCache.length === 0 ? '點擊上方「掃描資料夾」即可自動匯入所有子資料夾內的無損與一般音檔' : '試試清除搜尋關鍵字或取消「僅 SQ 無損」篩選';
    empty.appendChild(p1);
    empty.appendChild(p2);
    listEl.appendChild(empty);
    return;
  }

  tracks.forEach((track, pos) => {
    const isCur = track.index === curIdx;
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between gap-3 py-3 cursor-pointer active:bg-white/5 transition';

    const info = document.createElement('div');
    info.className = 'min-w-0 flex-1 space-y-1';
    info.addEventListener('click', () => playTracksAsQueue(tracks, pos));

    const titleEl = document.createElement('p');
    titleEl.className = 'text-[15px] leading-snug truncate ' + (isCur ? 'font-semibold text-rose-400' : 'font-normal text-white');
    titleEl.textContent = stripAudioExt(track.name);

    const subRow = document.createElement('div');
    subRow.className = 'flex items-center gap-1.5 min-w-0';

    const badge = document.createElement('span');
    const sq = isLosslessExt(track.ext);
    badge.className = sq
      ? 'shrink-0 rounded px-1 py-[1px] text-[9px] font-bold tracking-wider border border-rose-500/70 text-rose-400 leading-none'
      : 'shrink-0 rounded px-1 py-[1px] text-[9px] font-semibold border border-zinc-700 text-zinc-400 leading-none uppercase';
    badge.textContent = sq ? 'SQ' : (track.ext || 'HQ');

    const subTxt = document.createElement('span');
    subTxt.className = 'text-xs text-zinc-400 truncate';
    const sizeStr = formatFileSizeMb(track.size);
    subTxt.textContent = (track.folder || '根目錄') + (sizeStr ? ' · ' + sizeStr : '');

    subRow.appendChild(badge);
    subRow.appendChild(subTxt);
    info.appendChild(titleEl);
    info.appendChild(subRow);

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'shrink-0 w-9 h-9 rounded-full flex items-center justify-center text-zinc-500 hover:text-white hover:bg-white/10 transition';
    moreBtn.innerHTML = '<svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>';
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openTrackActionSheet(track, tracks, pos);
    });

    row.appendChild(info);
    row.appendChild(moreBtn);
    listEl.appendChild(row);
  });
}

function renderLocalPlaylist() {
  const listEl = document.getElementById('player-track-list');
  const countEl = document.getElementById('player-playlist-count');
  const subBar = document.getElementById('player-subview-bar');
  const subTitle = document.getElementById('player-subview-title');
  const subPlayAll = document.getElementById('btn-player-subview-playall');
  const createBar = document.getElementById('player-create-album-bar');
  if (!listEl) return;

  listEl.innerHTML = '';
  if (subBar) subBar.classList.add('hidden');
  if (createBar) createBar.classList.add('hidden');

  // Tab 1: ALL SONGS
  if (plibTab === 'all') {
    const tracks = getFilteredAndSortedTracks(localPlaylistCache);
    if (countEl) countEl.textContent = `${tracks.length} / ${localPlaylistCache.length} 首`;
    renderTrackRows(listEl, tracks);
    return;
  }

  // Tab 2: FOLDERS (Auto Albums from Subfolders)
  if (plibTab === 'folders') {
    if (plibSelectedFolder !== null) {
      const folderTracks = getFilteredAndSortedTracks(
        localPlaylistCache.filter((t) => (t.folder || '根目錄') === plibSelectedFolder)
      );
      if (subBar && subTitle) {
        subBar.classList.remove('hidden');
        subTitle.textContent = plibSelectedFolder;
        subPlayAll.onclick = () => playTracksAsQueue(folderTracks, 0);
      }
      if (countEl) countEl.textContent = `${folderTracks.length} 首`;
      renderTrackRows(listEl, folderTracks);
      return;
    }
    const map = new Map();
    localPlaylistCache.forEach((t) => {
      const f = t.folder || '根目錄';
      if (!map.has(f)) map.set(f, { folder: f, total: 0, sq: 0 });
      const item = map.get(f);
      item.total++;
      if (isLosslessExt(t.ext)) item.sq++;
    });
    const folders = Array.from(map.values()).sort((a, b) => a.folder.localeCompare(b.folder, 'zh-Hant'));
    if (countEl) countEl.textContent = `${folders.length} 個資料夾`;
    if (folders.length === 0) {
      renderTrackRows(listEl, []);
      return;
    }
    folders.forEach((f) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'w-full text-left py-3.5 flex items-center justify-between gap-3 active:bg-white/5 transition';
      const left = document.createElement('div');
      left.className = 'min-w-0 flex items-center gap-3';
      const icon = document.createElement('div');
      icon.className = 'w-11 h-11 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-rose-400 shrink-0 text-lg';
      icon.textContent = '♫';
      const txt = document.createElement('div');
      txt.className = 'min-w-0';
      const nm = document.createElement('p');
      nm.className = 'text-[15px] font-medium text-white truncate';
      nm.textContent = f.folder;
      const sub = document.createElement('p');
      sub.className = 'text-xs text-zinc-400';
      sub.textContent = `${f.total} 首歌曲` + (f.sq > 0 ? ` · 含 ${f.sq} 首 SQ 無損` : '');
      txt.appendChild(nm);
      txt.appendChild(sub);
      left.appendChild(icon);
      left.appendChild(txt);
      const chev = document.createElement('span');
      chev.className = 'text-zinc-600 text-lg';
      chev.textContent = '›';
      row.appendChild(left);
      row.appendChild(chev);
      row.addEventListener('click', () => {
        plibSelectedFolder = f.folder;
        renderLocalPlaylist();
      });
      listEl.appendChild(row);
    });
    return;
  }

  // Tab 3: CUSTOM ALBUMS / PLAYLISTS
  if (plibTab === 'albums') {
    if (plibSelectedAlbumId) {
      const alb = customAlbums.find((a) => a.id === plibSelectedAlbumId);
      if (!alb) { plibSelectedAlbumId = null; renderLocalPlaylist(); return; }
      const uriMap = new Map(localPlaylistCache.map((t) => [t.uri, t]));
      const albTracks = getFilteredAndSortedTracks(alb.trackUris.map((u) => uriMap.get(u)).filter(Boolean));
      if (subBar && subTitle) {
        subBar.classList.remove('hidden');
        subTitle.textContent = alb.name;
        subPlayAll.onclick = () => playTracksAsQueue(albTracks, 0);
      }
      if (countEl) countEl.textContent = `${albTracks.length} 首`;
      renderTrackRows(listEl, albTracks);
      return;
    }
    if (createBar) createBar.classList.remove('hidden');
    if (countEl) countEl.textContent = `${customAlbums.length} 張自建專輯`;
    if (customAlbums.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'py-14 text-center text-xs text-zinc-500';
      empty.textContent = '尚未建立自建專輯。在上方輸入名稱點「＋ 新建專輯」，或在任意歌曲右側點「⋮」加入。';
      listEl.appendChild(empty);
      return;
    }
    const uriSet = new Set(localPlaylistCache.map((t) => t.uri));
    customAlbums.forEach((alb) => {
      const validCount = alb.trackUris.filter((u) => uriSet.has(u)).length;
      const row = document.createElement('div');
      row.className = 'py-3.5 flex items-center justify-between gap-3';
      const left = document.createElement('div');
      left.className = 'min-w-0 flex-1 flex items-center gap-3 cursor-pointer';
      left.addEventListener('click', () => {
        plibSelectedAlbumId = alb.id;
        renderLocalPlaylist();
      });
      const cover = document.createElement('div');
      cover.className = 'w-11 h-11 rounded-xl bg-gradient-to-br from-rose-500/30 to-rose-600/30 border border-white/10 flex items-center justify-center text-white font-semibold shrink-0';
      cover.textContent = alb.name.slice(0, 1);
      const txt = document.createElement('div');
      txt.className = 'min-w-0';
      const nm = document.createElement('p');
      nm.className = 'text-[15px] font-medium text-white truncate';
      nm.textContent = alb.name;
      const sub = document.createElement('p');
      sub.className = 'text-xs text-zinc-400';
      sub.textContent = `${validCount} 首歌曲`;
      txt.appendChild(nm);
      txt.appendChild(sub);
      left.appendChild(cover);
      left.appendChild(txt);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'shrink-0 rounded-full bg-zinc-900 hover:bg-rose-500/20 border border-zinc-800 px-2.5 py-1 text-[11px] text-zinc-400 hover:text-rose-300';
      del.textContent = '刪除';
      del.addEventListener('click', () => {
        customAlbums = customAlbums.filter((a) => a.id !== alb.id);
        persistCustomAlbums();
        renderLocalPlaylist();
        showToast(`已刪除專輯「${alb.name}」`);
      });
      row.appendChild(left);
      row.appendChild(del);
      listEl.appendChild(row);
    });
    return;
  }

  // Tab 4: FAVORITES
  if (plibTab === 'favorites') {
    const favTracks = getFilteredAndSortedTracks(localPlaylistCache.filter((t) => favoriteUris.has(t.uri)));
    if (countEl) countEl.textContent = `${favTracks.length} 首最愛`;
    renderTrackRows(listEl, favTracks);
    return;
  }

  // Tab 5: LISTENING HISTORY & DURATION STATS (v2.7.0 Option A)
  if (plibTab === 'history') {
    renderListeningHistoryView(listEl, countEl);
  }
}

function formatListenDuration(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (totalSec < 60) return `${totalSec} 秒`;
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) return `${hrs} 小時 ${mins} 分`;
  return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分`;
}

function formatRelativePlayedAt(ts) {
  const t = Number(ts) || 0;
  if (t <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (diffSec < 60) return '剛剛';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分鐘前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小時前`;
  const d = new Date(t);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

function replayHistoryEntry(uri, title) {
  let target = localPlaylistCache.find((t) => t.uri === uri);
  if (!target && title) {
    const norm = String(title).trim().toLowerCase();
    target = localPlaylistCache.find((t) => stripAudioExt(t.name).trim().toLowerCase() === norm);
  }
  if (!target) {
    showToast('此歌曲目前不在已掃描歌單中，請重新掃描資料夾');
    return;
  }
  playTracksAsQueue(localPlaylistCache, localPlaylistCache.indexOf(target));
}

function renderListeningHistoryView(listEl, countEl) {
  const stats = (Bridge && Bridge.player && typeof Bridge.player.getListeningStats === 'function')
    ? Bridge.player.getListeningStats()
    : { totalListenMs: 0, totalPlays: 0, todayListenMs: 0, last7DaysListenMs: 0, trackCount: 0, recent: [], topByDuration: [], topByPlays: [] };

  const rawRecent = Array.isArray(stats.recent) ? stats.recent : [];
  const seenRecentUris = new Set();
  const recent = rawRecent.filter((h) => {
    const key = h && (h.uri || h.title);
    if (!key || seenRecentUris.has(key)) return false;
    seenRecentUris.add(key);
    return true;
  });
  const topByDur = Array.isArray(stats.topByDuration) ? stats.topByDuration : [];
  const topByPlays = Array.isArray(stats.topByPlays) ? stats.topByPlays : [];
  if (countEl) countEl.textContent = `${stats.totalPlays || 0} 次播放`;

  const wrap = document.createElement('div');
  wrap.className = 'py-3 space-y-3.5';

  // 1. KPI Summary Cards (Today / 7 Days / All-Time)
  const kpiGrid = document.createElement('div');
  kpiGrid.className = 'grid grid-cols-3 gap-2';
  const kpis = [
    { label: '今日聆聽', val: formatListenDuration(stats.todayListenMs), accent: 'text-rose-400' },
    { label: '近 7 天', val: formatListenDuration(stats.last7DaysListenMs), accent: 'text-white' },
    { label: '累計總時長', val: formatListenDuration(stats.totalListenMs), accent: 'text-white' },
  ];
  kpis.forEach((k) => {
    const card = document.createElement('div');
    card.className = 'rounded-xl bg-zinc-950 border border-zinc-800/90 px-2.5 py-2.5';
    const lbl = document.createElement('p');
    lbl.className = 'text-[10px] text-zinc-500';
    lbl.textContent = k.label;
    const v = document.createElement('p');
    v.className = `mt-1 text-xs font-semibold truncate ${k.accent}`;
    v.textContent = k.val;
    card.appendChild(lbl);
    card.appendChild(v);
    kpiGrid.appendChild(card);
  });
  wrap.appendChild(kpiGrid);

  // Meta strip + Clear button
  const metaRow = document.createElement('div');
  metaRow.className = 'flex items-center justify-between gap-2 text-[11px] text-zinc-400';
  const metaText = document.createElement('span');
  metaText.textContent = `有效播放 ${stats.totalPlays || 0} 次 · 收聽過 ${stats.trackCount || 0} 首曲目`;
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'shrink-0 rounded-full bg-zinc-900 hover:bg-rose-500/20 border border-zinc-800 px-2.5 py-1 text-[11px] text-zinc-400 hover:text-rose-300 transition';
  const isConfirming = Date.now() < clearHistoryConfirmUntil;
  clearBtn.textContent = isConfirming ? '再點一次確認清空' : '清空紀錄';
  clearBtn.addEventListener('click', () => {
    if (Date.now() < clearHistoryConfirmUntil) {
      clearHistoryConfirmUntil = 0;
      if (Bridge && Bridge.player && typeof Bridge.player.clearListeningStats === 'function') {
        Bridge.player.clearListeningStats();
      }
      showToast('已清空所有聆聽紀錄與時長統計');
      renderLocalPlaylist();
    } else {
      clearHistoryConfirmUntil = Date.now() + 4000;
      showToast('再點一次「清空紀錄」即可確認重置');
      renderLocalPlaylist();
    }
  });
  metaRow.appendChild(metaText);
  metaRow.appendChild(clearBtn);
  wrap.appendChild(metaRow);

  // 2. Sub-tab pills (Recent / Top Duration / Top Plays)
  const subRow = document.createElement('div');
  subRow.className = 'flex items-center gap-2 overflow-x-auto no-scrollbar';
  const subTabs = [
    { id: 'recent', label: '最近聆聽' },
    { id: 'top_duration', label: '最常聽（時長）' },
    { id: 'top_plays', label: '最常聽（次數）' },
  ];
  subTabs.forEach((st) => {
    const b = document.createElement('button');
    b.type = 'button';
    const active = historySubTab === st.id;
    b.className = active
      ? 'shrink-0 rounded-full bg-rose-500/20 border border-rose-500/50 px-3 py-1 text-xs font-semibold text-rose-300'
      : 'shrink-0 rounded-full bg-zinc-900 border border-zinc-800 px-3 py-1 text-xs text-zinc-400 hover:text-zinc-200';
    b.textContent = st.label;
    b.addEventListener('click', () => {
      historySubTab = st.id;
      renderLocalPlaylist();
    });
    subRow.appendChild(b);
  });
  wrap.appendChild(subRow);

  // 3. List content
  const itemsBox = document.createElement('div');
  itemsBox.className = 'divide-y divide-zinc-900';

  const q = (document.getElementById('player-search-input')?.value || '').trim().toLowerCase();
  const filterItem = (item) => {
    if (!q) return true;
    return String(item.title || '').toLowerCase().includes(q)
      || String(item.artist || '').toLowerCase().includes(q);
  };

  if (historySubTab === 'recent') {
    const filtered = recent.filter(filterItem);
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'py-12 text-center text-xs text-zinc-500';
      empty.textContent = recent.length === 0
        ? '尚無聆聽紀錄。播放任意本機歌曲滿 5 秒後將自動紀錄（鎖屏與小工具播放皆計入）。'
        : '找不到符合搜尋關鍵字的聆聽紀錄。';
      itemsBox.appendChild(empty);
    } else {
      filtered.forEach((h) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'w-full text-left py-3 flex items-center justify-between gap-3 active:bg-white/5 transition';
        const left = document.createElement('div');
        left.className = 'min-w-0 flex-1';
        const titleEl = document.createElement('p');
        titleEl.className = 'text-sm font-medium text-white truncate';
        titleEl.textContent = h.title || '未命名音檔';
        const subEl = document.createElement('p');
        subEl.className = 'text-[11px] text-zinc-400 truncate mt-0.5';
        const parts = [];
        if (h.artist) parts.push(h.artist);
        if (h.format) parts.push(h.format);
        parts.push(`本次 ${formatListenDuration(h.listenedMs)}`);
        subEl.textContent = parts.join(' · ');
        left.appendChild(titleEl);
        left.appendChild(subEl);

        const right = document.createElement('span');
        right.className = 'shrink-0 text-[11px] text-zinc-500';
        right.textContent = formatRelativePlayedAt(h.playedAt);

        row.appendChild(left);
        row.appendChild(right);
        row.addEventListener('click', () => replayHistoryEntry(h.uri, h.title));
        itemsBox.appendChild(row);
      });
    }
  } else {
    const srcList = (historySubTab === 'top_duration' ? topByDur : topByPlays).filter(filterItem);
    if (srcList.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'py-12 text-center text-xs text-zinc-500';
      empty.textContent = '尚無曲目排行資料，開始播放本機音樂後即會自動累計。';
      itemsBox.appendChild(empty);
    } else {
      srcList.forEach((ts, idx) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'w-full text-left py-3 flex items-center justify-between gap-3 active:bg-white/5 transition';
        const rank = document.createElement('span');
        rank.className = idx < 3
          ? 'w-6 text-center text-xs font-bold text-rose-400 shrink-0'
          : 'w-6 text-center text-xs font-medium text-zinc-500 shrink-0';
        rank.textContent = String(idx + 1);

        const mid = document.createElement('div');
        mid.className = 'min-w-0 flex-1';
        const titleEl = document.createElement('p');
        titleEl.className = 'text-sm font-medium text-white truncate';
        titleEl.textContent = ts.title || '未命名音檔';
        const subEl = document.createElement('p');
        subEl.className = 'text-[11px] text-zinc-400 truncate mt-0.5';
        const parts = [];
        if (ts.artist) parts.push(ts.artist);
        if (ts.format) parts.push(ts.format);
        subEl.textContent = parts.join(' · ') || '本機音樂';
        mid.appendChild(titleEl);
        mid.appendChild(subEl);

        const right = document.createElement('div');
        right.className = 'shrink-0 text-right';
        const primary = document.createElement('p');
        primary.className = 'text-xs font-semibold text-zinc-200';
        primary.textContent = historySubTab === 'top_duration'
          ? formatListenDuration(ts.totalListenMs)
          : `${ts.playCount || 0} 次`;
        const secondary = document.createElement('p');
        secondary.className = 'text-[10px] text-zinc-500';
        secondary.textContent = historySubTab === 'top_duration'
          ? `${ts.playCount || 0} 次播放`
          : formatListenDuration(ts.totalListenMs);
        right.appendChild(primary);
        right.appendChild(secondary);

        row.appendChild(rank);
        row.appendChild(mid);
        row.appendChild(right);
        row.addEventListener('click', () => replayHistoryEntry(ts.uri, ts.title));
        itemsBox.appendChild(row);
      });
    }
  }

  wrap.appendChild(itemsBox);
  listEl.appendChild(wrap);
}

function openTrackActionSheet(track, contextTracks, pos) {
  sheetTargetTrack = { track, contextTracks, pos };
  const sheet = document.getElementById('player-track-sheet');
  const titleEl = document.getElementById('track-sheet-title');
  const favBtn = document.getElementById('btn-sheet-fav');
  const albumsBox = document.getElementById('track-sheet-albums');
  if (!sheet || !albumsBox) return;

  if (titleEl) titleEl.textContent = stripAudioExt(track.name);
  if (favBtn) {
    const isFav = favoriteUris.has(track.uri);
    favBtn.textContent = isFav ? '♥ 移出我的最愛' : '♡ 收藏到我的最愛';
  }
  albumsBox.innerHTML = '';
  if (customAlbums.length === 0) {
    const hint = document.createElement('p');
    hint.className = 'text-xs text-zinc-500';
    hint.textContent = '還沒有自建專輯，可在下方直接新建並加入。';
    albumsBox.appendChild(hint);
  } else {
    customAlbums.forEach((alb) => {
      const has = alb.trackUris.includes(track.uri);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'w-full text-left rounded-xl border px-3.5 py-2.5 text-xs flex items-center justify-between transition ' +
        (has ? 'border-rose-500/50 bg-rose-500/15 text-rose-200' : 'border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-200');
      const sp1 = document.createElement('span');
      sp1.textContent = alb.name;
      const sp2 = document.createElement('span');
      sp2.textContent = has ? '✓ 已加入（點擊移除）' : '＋ 加入';
      btn.appendChild(sp1);
      btn.appendChild(sp2);
      btn.addEventListener('click', () => {
        if (has) {
          alb.trackUris = alb.trackUris.filter((u) => u !== track.uri);
          showToast(`已從「${alb.name}」移除`);
        } else {
          alb.trackUris.push(track.uri);
          showToast(`已加入「${alb.name}」`);
        }
        persistCustomAlbums();
        openTrackActionSheet(track, contextTracks, pos);
        if (plibTab === 'albums') renderLocalPlaylist();
      });
      albumsBox.appendChild(btn);
    });
  }
  sheet.classList.remove('hidden');
}

function closeTrackActionSheet() {
  const sheet = document.getElementById('player-track-sheet');
  if (sheet) sheet.classList.add('hidden');
}

function openQueueSheet() {
  const sheet = document.getElementById('player-queue-sheet');
  const listEl = document.getElementById('queue-sheet-list');
  const titleEl = document.getElementById('queue-sheet-title');
  if (!sheet || !listEl) return;
  let qIndices = Bridge.has('getActiveQueueJson') ? Bridge.player.getActiveQueue() : [];
  if (qIndices.length === 0) qIndices = localPlaylistCache.map((t) => t.index);
  if (titleEl) titleEl.textContent = `目前播放佇列（${qIndices.length} 首）`;
  listEl.innerHTML = '';
  const curIdx = lastPlayerStateObj ? lastPlayerStateObj.index : -1;
  qIndices.forEach((tIdx, pos) => {
    const track = localPlaylistCache[tIdx];
    if (!track) return;
    const isCur = tIdx === curIdx;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'w-full text-left rounded-xl px-3 py-2 text-xs flex items-center justify-between gap-2 ' +
      (isCur ? 'bg-rose-500/15 text-rose-300 font-semibold' : 'text-zinc-300 hover:bg-white/5');
    const tSpan = document.createElement('span');
    tSpan.className = 'truncate';
    tSpan.textContent = (pos + 1) + '. ' + stripAudioExt(track.name);
    const fSpan = document.createElement('span');
    fSpan.className = 'shrink-0 text-[10px] text-zinc-500 uppercase';
    fSpan.textContent = track.ext;
    btn.appendChild(tSpan);
    btn.appendChild(fSpan);
    btn.addEventListener('click', () => {
      if (Bridge.has('playerPlayIndex')) {
        if (state.isPlaying) setPlayingState(false);
        syncEqToLocalPlayer();
        Bridge.player.playIndex(tIdx);
      }
      closeQueueSheet();
    });
    listEl.appendChild(btn);
  });
  sheet.classList.remove('hidden');
}

function closeQueueSheet() {
  const sheet = document.getElementById('player-queue-sheet');
  if (sheet) sheet.classList.add('hidden');
}

function updateNowPlayingFavIcon() {
  const svg = document.getElementById('np-fav-svg');
  if (!svg || !lastPlayerStateObj) return;
  const isFav = !!(lastPlayerStateObj.uri && favoriteUris.has(lastPlayerStateObj.uri));
  svg.setAttribute('fill', isFav ? '#f43f5e' : 'none');
  svg.setAttribute('stroke', isFav ? '#f43f5e' : 'currentColor');
}

function renderNowPlayingSubViews() {
  // Quick Presets inside Now Playing
  const pBox = document.getElementById('np-presets-list');
  if (pBox) {
    pBox.innerHTML = '';
    if (deps.getSavedPresets().length === 0) {
      const p = document.createElement('p');
      p.className = 'text-xs text-white/55 text-center py-8';
      p.textContent = '尚未儲存預設，請點右上角「管理預設庫」新增。';
      pBox.appendChild(p);
    } else {
      deps.getSavedPresets().forEach((preset) => {
        const isAct = preset.id === deps.getActivePresetId();
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'w-full text-left rounded-2xl border px-4 py-3 flex items-center justify-between transition ' +
          (isAct ? 'border-rose-400/70 bg-rose-500/20 text-white' : 'border-white/10 bg-white/5 hover:bg-white/10 text-white/85');
        const nm = document.createElement('span');
        nm.className = 'text-sm font-medium truncate';
        nm.textContent = preset.name;
        const pr = document.createElement('span');
        pr.className = 'text-[11px] font-mono text-white/60 shrink-0';
        pr.textContent = `${Number(preset.preampDb || 0).toFixed(1)} dB`;
        btn.appendChild(nm);
        btn.appendChild(pr);
        btn.addEventListener('click', () => {
          applySavedPresetToTuner(preset, false);
          syncEqToLocalPlayer();
          renderNowPlayingSubViews();
        });
        pBox.appendChild(btn);
      });
    }
  }

  // Live 10-Band Mini Sliders inside Now Playing
  const sBox = document.getElementById('np-mini-sliders');
  if (sBox) {
    sBox.innerHTML = '';
    FREQS.forEach((freq, idx) => {
      const row = document.createElement('div');
      row.className = 'flex items-center gap-3';
      const lbl = document.createElement('span');
      lbl.className = 'w-11 text-[11px] font-mono text-white/70 shrink-0';
      lbl.textContent = FREQ_LABELS[idx];
      const inp = document.createElement('input');
      inp.type = 'range';
      inp.min = '-12';
      inp.max = '12';
      inp.step = '0.2';
      inp.value = String(state.gains[idx]);
      inp.className = 'np-range flex-1 cursor-pointer';
      const val = document.createElement('span');
      val.className = 'w-12 text-right text-[11px] font-mono text-white/90 shrink-0';
      val.textContent = (state.gains[idx] >= 0 ? '+' : '') + state.gains[idx].toFixed(1);
      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        state.gains[idx] = v;
        val.textContent = (v >= 0 ? '+' : '') + v.toFixed(1);
        applyAudioParameters();
        renderSliders();
        renderTelemetry();
        drawPlot();
      });
      row.appendChild(lbl);
      row.appendChild(inp);
      row.appendChild(val);
      sBox.appendChild(row);
    });
  }
}

function switchNowPlayingTab(tab) {
  npActiveTab = tab;
  document.querySelectorAll('.np-tab-btn').forEach((b) => {
    const act = b.getAttribute('data-np-tab') === tab;
    b.classList.toggle('text-white', act);
    b.classList.toggle('font-semibold', act);
    b.classList.toggle('text-white/60', !act);
    const bar = b.querySelector('.np-tab-bar');
    if (bar) bar.classList.toggle('hidden', !act);
  });
  document.getElementById('np-view-song')?.classList.toggle('hidden', tab !== 'song');
  document.getElementById('np-view-presets')?.classList.toggle('hidden', tab !== 'presets');
  document.getElementById('np-view-eq')?.classList.toggle('hidden', tab !== 'eq');
  if (tab !== 'song') renderNowPlayingSubViews();
}

function openNowPlayingSheet() {
  const sheet = document.getElementById('player-now-playing-sheet');
  if (sheet) sheet.classList.remove('hidden');
  window.refreshLocalPlayerUI();
  if (npActiveTab !== 'song') renderNowPlayingSubViews();
}

function closeNowPlayingSheet() {
  const sheet = document.getElementById('player-now-playing-sheet');
  if (sheet) sheet.classList.add('hidden');
}

function updateSeekVisuals(posMs, durMs) {
  const ratio = durMs > 0 ? Math.max(0, Math.min(1, posMs / durMs)) : 0;
  const ring = document.getElementById('mini-progress-ring');
  if (ring) ring.setAttribute('stroke-dashoffset', String((97.4 * (1 - ratio)).toFixed(2)));

  const curEl = document.getElementById('np-time-current');
  const totEl = document.getElementById('np-time-total');
  const slider = document.getElementById('np-seek-slider');
  if (curEl) curEl.textContent = formatMsToTime(posMs);
  if (totEl) totEl.textContent = formatMsToTime(durMs);
  if (slider && !localPlayerSeeking) {
    slider.max = Math.max(1000, durMs || 1000);
    slider.value = Math.min(Number(slider.max), Math.max(0, posMs || 0));
    const pct = (ratio * 100).toFixed(1) + '%';
    slider.style.background = `linear-gradient(to right, #f43f5e ${pct}, rgba(255,255,255,0.22) ${pct})`;
  }
}

window.onLocalPlaylistLoaded = function () {
  if (Bridge.has('getPlaylistJson')) {
    localPlaylistCache = Bridge.player.getPlaylist();
  }
  renderLocalPlaylist();
};

window.refreshLocalPlayerUI = function () {
  if (!Bridge.has('getPlayerState')) return;
  const prevUri = lastPlayerStateObj ? lastPlayerStateObj.uri : '';
  const prevPlaying = lastPlayerStateObj ? !!lastPlayerStateObj.playing : false;
  const st = Bridge.player.getState();
  lastPlayerStateObj = st;
  if (plibTab === 'history' && (prevUri !== (st.uri || '') || prevPlaying !== !!st.playing)) {
    renderLocalPlaylist();
  }

  // Mini-player capsule
  const miniText = document.getElementById('mini-track-text');
  const miniPlayGlyph = document.getElementById('mini-play-glyph');
  const miniArtImg = document.getElementById('mini-art-img');
  const miniArtIcon = document.getElementById('mini-art-icon');
  if (miniText) {
    miniText.textContent = st.title ? `${st.title} - ${st.artist || '本機'}` : '尚未播放 · 點擊選擇歌曲';
  }
  if (miniPlayGlyph) miniPlayGlyph.textContent = st.playing ? '❚❚' : '▶';
  if (miniArtImg && miniArtIcon) {
    if (st.art) {
      miniArtImg.src = st.art;
      miniArtImg.classList.remove('hidden');
      miniArtIcon.classList.add('hidden');
    } else {
      miniArtImg.classList.add('hidden');
      miniArtIcon.classList.remove('hidden');
    }
  }

  // Full-Screen Now Playing Sheet
  const npTitle = document.getElementById('np-track-title');
  const npArtist = document.getElementById('np-track-artist');
  const npFmt = document.getElementById('np-format-pill');
  const npFxPill = document.getElementById('np-fx-pill');
  const npWaveBadge = document.getElementById('np-eq-wave-badge');
  const npPlayGlyph = document.getElementById('np-play-glyph');
  const npModeBtn = document.getElementById('btn-np-mode');
  const npArtImg = document.getElementById('np-art-img');
  const npArtFb = document.getElementById('np-art-fallback');
  const npArtFbT = document.getElementById('np-art-fallback-title');
  const npArtFbS = document.getElementById('np-art-fallback-sub');
  const npBgBlur = document.getElementById('np-bg-blur');
  const errEl = document.getElementById('player-error-msg');

  if (npTitle) npTitle.textContent = st.title || '尚未播放';
  if (npArtist) npArtist.textContent = st.artist || '選擇曲目開始聆聽';
  if (npArtFbT) npArtFbT.textContent = st.title || '耳機 EQ 播放器';
  if (npArtFbS) npArtFbS.textContent = st.artist || '24-bit FLAC · 10 段專屬 EQ';
  if (npFmt) npFmt.textContent = isLosslessExt(st.format) ? 'SQ' : (st.format || 'HQ');

  const eqOn = !!st.eqEnabled;
  if (npFxPill) {
    npFxPill.textContent = eqOn ? '音效' : '原聲';
    npFxPill.className = eqOn
      ? 'rounded-full bg-emerald-400/25 border border-emerald-300/40 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 transition'
      : 'rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-semibold text-white/60 transition';
  }
  if (npWaveBadge) {
    npWaveBadge.textContent = eqOn ? 'on' : 'off';
    npWaveBadge.className = 'absolute -top-1.5 -right-1 text-[10px] font-semibold ' + (eqOn ? 'text-emerald-300' : 'text-white/50');
  }
  if (npPlayGlyph) {
    npPlayGlyph.textContent = st.playing ? '❚❚' : '▶';
    npPlayGlyph.className = st.playing ? 'text-xl leading-none' : 'text-2xl leading-none pl-1';
  }
  if (npModeBtn) {
    npModeBtn.textContent = st.playMode === 'one' ? '單曲1' : (st.playMode === 'shuffle' ? '隨機' : '順序');
  }
  if (npArtImg && npArtFb && npBgBlur) {
    if (st.art) {
      npArtImg.src = st.art;
      npArtImg.classList.remove('hidden');
      npArtFb.classList.add('hidden');
      npBgBlur.style.backgroundImage = `url(${st.art})`;
    } else {
      npArtImg.classList.add('hidden');
      npArtFb.classList.remove('hidden');
      npBgBlur.style.backgroundImage = 'none';
    }
  }
  if (errEl) {
    if (st.error) { errEl.textContent = st.error; errEl.classList.remove('hidden'); }
    else errEl.classList.add('hidden');
  }

  updateNowPlayingFavIcon();
  updateSeekVisuals(st.positionMs || 0, st.durationMs || 0);

  if (st.count !== localPlaylistCache.length) {
    window.onLocalPlaylistLoaded();
  } else {
    renderLocalPlaylist();
  }
};

// Live progress ticker while playing on Step 4
localPlayerTimer = setInterval(() => {
  if (document.hidden || state.step !== 4 || localPlayerSeeking) return;
  if (!Bridge.has('getPlayerState')) return;
  try {
    const st = Bridge.player.getState();
    if (!st.playing) return;
    updateSeekVisuals(st.positionMs || 0, st.durationMs || 0);
  } catch (e) {}
}, 500);

// Event Bindings for Standalone Modern Player
document.getElementById('btn-player-back-tuner')?.addEventListener('click', () => switchStep(2));
document.getElementById('btn-player-header-presets')?.addEventListener('click', () => openPresetLibraryModal(true));
document.getElementById('btn-player-search-clear')?.addEventListener('click', () => {
  const inp = document.getElementById('player-search-input');
  if (inp && inp.value) { inp.value = ''; renderLocalPlaylist(); }
  else if (inp) inp.focus();
});
document.getElementById('player-search-input')?.addEventListener('input', renderLocalPlaylist);

document.querySelectorAll('.plib-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    plibTab = btn.getAttribute('data-plib-tab');
    plibSelectedFolder = null;
    plibSelectedAlbumId = null;
    document.querySelectorAll('.plib-tab-btn').forEach((b) => {
      const act = b.getAttribute('data-plib-tab') === plibTab;
      b.classList.toggle('text-white', act);
      b.classList.toggle('font-semibold', act);
      b.classList.toggle('text-zinc-400', !act);
      b.querySelector('.plib-tab-bar')?.classList.toggle('hidden', !act);
    });
    renderLocalPlaylist();
  });
});

document.getElementById('btn-player-subview-back')?.addEventListener('click', () => {
  plibSelectedFolder = null;
  plibSelectedAlbumId = null;
  renderLocalPlaylist();
});

document.getElementById('btn-player-filter-sq')?.addEventListener('click', (e) => {
  plibFilterSqOnly = !plibFilterSqOnly;
  const b = e.currentTarget;
  b.className = plibFilterSqOnly
    ? 'shrink-0 rounded-full bg-rose-500/25 border border-rose-500/60 px-3 py-1 text-xs font-semibold text-rose-200 transition'
    : 'shrink-0 rounded-full bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 px-3 py-1 text-xs text-zinc-300 transition';
  renderLocalPlaylist();
});

const playerSortSelectEl = document.getElementById('player-sort-select');
if (playerSortSelectEl) {
  playerSortSelectEl.value = plibSortMode;
  playerSortSelectEl.addEventListener('change', (e) => {
    plibSortMode = VALID_SORT_MODES.includes(e.target.value) ? e.target.value : 'name_asc';
    persistSortMode(plibSortMode);
    renderLocalPlaylist();
  });
}

document.getElementById('btn-player-pick-folder')?.addEventListener('click', () => {
  if (Bridge.has('pickMusicFolder')) {
    Bridge.player.pickFolder();
  } else showToast('請在 Android APK 內使用本機資料夾掃描');
});

document.getElementById('btn-player-pick-files')?.addEventListener('click', () => {
  if (Bridge.has('pickMusicFiles')) {
    Bridge.player.pickFiles();
  } else showToast('請在 Android APK 內使用本機音檔加入');
});

document.getElementById('btn-player-create-album')?.addEventListener('click', () => {
  const inp = document.getElementById('player-new-album-input');
  const name = (inp ? inp.value : '').trim().slice(0, 40);
  if (!name) { showToast('請輸入專輯／歌單名稱'); return; }
  customAlbums.unshift({ id: 'alb_' + Date.now(), name, trackUris: [] });
  persistCustomAlbums();
  if (inp) inp.value = '';
  renderLocalPlaylist();
  showToast(`已建立自建專輯「${name}」`);
});

// Mini-Player Controls
document.getElementById('player-mini-bar')?.addEventListener('click', openNowPlayingSheet);
document.getElementById('btn-mini-play')?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (Bridge.has('playerTogglePlay')) {
    if (state.isPlaying) setPlayingState(false);
    syncEqToLocalPlayer();
    Bridge.player.togglePlay();
  }
});
document.getElementById('btn-mini-next')?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (Bridge.has('playerNext')) Bridge.player.next();
});
document.getElementById('btn-mini-queue')?.addEventListener('click', (e) => {
  e.stopPropagation();
  openQueueSheet();
});

// Full-Screen Now Playing Controls
document.getElementById('btn-np-collapse')?.addEventListener('click', closeNowPlayingSheet);
document.getElementById('btn-np-goto-tuner')?.addEventListener('click', () => {
  closeNowPlayingSheet();
  switchStep(2);
});
document.getElementById('btn-np-open-full-presets')?.addEventListener('click', () => openPresetLibraryModal(true));
document.getElementById('btn-np-action-presets')?.addEventListener('click', () => openPresetLibraryModal(true));
document.getElementById('btn-np-more')?.addEventListener('click', () => {
  closeNowPlayingSheet();
  switchStep(3);
});
document.getElementById('btn-np-add-album')?.addEventListener('click', () => {
  if (!lastPlayerStateObj || lastPlayerStateObj.index < 0) { showToast('目前沒有正在播放的歌曲'); return; }
  const track = localPlaylistCache[lastPlayerStateObj.index];
  if (track) openTrackActionSheet(track, localPlaylistCache, lastPlayerStateObj.index);
});
document.getElementById('btn-np-fav')?.addEventListener('click', () => {
  if (!lastPlayerStateObj || !lastPlayerStateObj.uri) return;
  const added = toggleFavoriteUri(lastPlayerStateObj.uri);
  showToast(added ? '已加入「我的最愛」' : '已移出「我的最愛」');
});

function toggleLocalPlayerEq() {
  localPlayerEqEnabled = !localPlayerEqEnabled;
  if (localPlayerEqEnabled && state.abMode === 'bypass') state.abMode = 'eq';
  syncEqToLocalPlayer();
  window.refreshLocalPlayerUI();
  showToast(localPlayerEqEnabled ? '已開啟 10 段專屬 EQ 音效' : '已切為原聲對比（音效關閉）');
}
document.getElementById('np-fx-pill')?.addEventListener('click', toggleLocalPlayerEq);
document.getElementById('btn-np-eq-toggle')?.addEventListener('click', toggleLocalPlayerEq);

document.querySelectorAll('.np-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchNowPlayingTab(btn.getAttribute('data-np-tab')));
});

document.getElementById('btn-np-play')?.addEventListener('click', () => {
  if (Bridge.has('playerTogglePlay')) {
    if (state.isPlaying) setPlayingState(false);
    syncEqToLocalPlayer();
    Bridge.player.togglePlay();
  }
});
document.getElementById('btn-np-prev')?.addEventListener('click', () => {
  if (Bridge.has('playerPrev')) Bridge.player.prev();
});
document.getElementById('btn-np-next')?.addEventListener('click', () => {
  if (Bridge.has('playerNext')) Bridge.player.next();
});
document.getElementById('btn-np-mode')?.addEventListener('click', () => {
  if (!Bridge.has('getPlayerState')) return;
  try {
    const st = Bridge.player.getState();
    const next = st.playMode === 'order' ? 'one' : (st.playMode === 'one' ? 'shuffle' : 'order');
    Bridge.player.setMode(next);
    const btn = document.getElementById('btn-np-mode');
    if (btn) btn.textContent = next === 'one' ? '單曲1' : (next === 'shuffle' ? '隨機' : '順序');
  } catch (e) {}
});
document.getElementById('btn-np-queue')?.addEventListener('click', openQueueSheet);

const npSeekSlider = document.getElementById('np-seek-slider');
if (npSeekSlider) {
  npSeekSlider.addEventListener('pointerdown', () => { localPlayerSeeking = true; });
  npSeekSlider.addEventListener('pointercancel', () => { localPlayerSeeking = false; });
  npSeekSlider.addEventListener('pointerup', () => { setTimeout(() => { localPlayerSeeking = false; }, 120); });
  npSeekSlider.addEventListener('input', () => {
    const cur = Number(npSeekSlider.value) || 0;
    const max = Number(npSeekSlider.max) || 1000;
    const pct = (Math.min(1, cur / max) * 100).toFixed(1) + '%';
    npSeekSlider.style.background = `linear-gradient(to right, #f43f5e ${pct}, rgba(255,255,255,0.22) ${pct})`;
    const el = document.getElementById('np-time-current');
    if (el) el.textContent = formatMsToTime(cur);
  });
  npSeekSlider.addEventListener('change', () => {
    localPlayerSeeking = false;
    if (Bridge.has('playerSeek')) {
      Bridge.player.seek(Math.round(Number(npSeekSlider.value) || 0));
    }
  });
}

// Track Action Sheet & Queue Sheet bindings
document.getElementById('btn-close-track-sheet')?.addEventListener('click', closeTrackActionSheet);
document.getElementById('player-track-sheet')?.addEventListener('click', (e) => {
  if (e.target.id === 'player-track-sheet') closeTrackActionSheet();
});
document.getElementById('btn-sheet-fav')?.addEventListener('click', () => {
  if (!sheetTargetTrack) return;
  const added = toggleFavoriteUri(sheetTargetTrack.track.uri);
  showToast(added ? '已加入「我的最愛」' : '已移出「我的最愛」');
  closeTrackActionSheet();
});
document.getElementById('btn-sheet-play')?.addEventListener('click', () => {
  if (!sheetTargetTrack) return;
  playTracksAsQueue(sheetTargetTrack.contextTracks, sheetTargetTrack.pos);
  closeTrackActionSheet();
});
document.getElementById('btn-sheet-create-add')?.addEventListener('click', () => {
  if (!sheetTargetTrack) return;
  const inp = document.getElementById('sheet-new-album-input');
  const name = (inp ? inp.value : '').trim().slice(0, 40);
  if (!name) { showToast('請輸入新專輯名稱'); return; }
  customAlbums.unshift({ id: 'alb_' + Date.now(), name, trackUris: [sheetTargetTrack.track.uri] });
  persistCustomAlbums();
  if (inp) inp.value = '';
  showToast(`已新建專輯「${name}」並加入歌曲`);
  closeTrackActionSheet();
  if (plibTab === 'albums') renderLocalPlaylist();
});

document.getElementById('btn-close-queue-sheet')?.addEventListener('click', closeQueueSheet);
document.getElementById('player-queue-sheet')?.addEventListener('click', (e) => {
  if (e.target.id === 'player-queue-sheet') closeQueueSheet();
});
document.getElementById('btn-queue-stop')?.addEventListener('click', () => {
  if (Bridge.has('playerStop')) {
    Bridge.player.stop();
    closeQueueSheet();
    showToast('已停止本機播放器背景服務');
  }
});

loadAlbumsAndFavorites();

let settingsSubView = 'main';

function syncSettingsStatusUI() {
  const countEl = document.getElementById('settings-track-count-sub');
  if (countEl) {
    countEl.textContent = `目前曲庫：${Array.isArray(localPlaylistCache) ? localPlaylistCache.length : 0} 首`;
  }
  const filterOn = Bridge.has('getScanFilterEnabled') ? Bridge.player.getScanFilterEnabled() : true;
  const toggleBtn = document.getElementById('btn-settings-filter-toggle');
  const knob = document.getElementById('settings-filter-knob');
  if (toggleBtn && knob) {
    toggleBtn.setAttribute('aria-checked', filterOn ? 'true' : 'false');
    toggleBtn.className = 'relative shrink-0 inline-flex h-6 w-11 items-center rounded-full transition-colors ' + (filterOn ? 'bg-rose-500' : 'bg-zinc-700');
    knob.className = 'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ' + (filterOn ? 'translate-x-6' : 'translate-x-1');
  }
  const gPill = document.getElementById('settings-global-eq-pill');
  if (gPill) {
    const running = Bridge.has('getGlobalEqStatus') ? !!Bridge.eq.getStatus().running : false;
    gPill.textContent = running ? '已啟用' : '未啟用';
    gPill.className = running
      ? 'rounded-full bg-emerald-500/20 border border-emerald-400/40 px-2 py-0.5 text-[11px] font-semibold text-emerald-200'
      : 'rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] font-medium text-zinc-400';
  }
}

function setSettingsView(viewName) {
  settingsSubView = viewName;
  const mainV = document.getElementById('settings-view-main');
  const privV = document.getElementById('settings-view-privacy');
  const licV = document.getElementById('settings-view-licenses');
  const title = document.getElementById('settings-page-title');
  if (mainV) mainV.classList.toggle('hidden', viewName !== 'main');
  if (privV) privV.classList.toggle('hidden', viewName !== 'privacy');
  if (licV) licV.classList.toggle('hidden', viewName !== 'licenses');
  if (title) {
    title.textContent = viewName === 'privacy'
      ? '離線隱私與免責聲明'
      : (viewName === 'licenses' ? '開放源代碼許可' : '設定');
  }
  const scroller = document.getElementById('settings-scroll-body');
  if (scroller) scroller.scrollTop = 0;
}

function openSettingsSheet() {
  const sheet = document.getElementById('player-settings-sheet');
  if (!sheet) return;
  setSettingsView('main');
  sheet.classList.remove('hidden');
  try { syncSettingsStatusUI(); } catch (_) {}
}

function closeSettingsSheet() {
  const sheet = document.getElementById('player-settings-sheet');
  if (sheet) sheet.classList.add('hidden');
}

document.getElementById('btn-player-open-settings')?.addEventListener('click', openSettingsSheet);
document.getElementById('btn-settings-back')?.addEventListener('click', () => {
  if (settingsSubView !== 'main') setSettingsView('main');
  else closeSettingsSheet();
});
document.getElementById('btn-settings-open-privacy')?.addEventListener('click', () => setSettingsView('privacy'));
document.getElementById('btn-settings-open-licenses')?.addEventListener('click', () => setSettingsView('licenses'));
document.getElementById('btn-settings-pick-folder')?.addEventListener('click', () => {
  closeSettingsSheet();
  if (Bridge && Bridge.isAvailable()) {
    Bridge.player.pickFolder();
  } else {
    showToast('請於 Android App 中選擇本機資料夾');
  }
});
document.getElementById('btn-settings-rescan')?.addEventListener('click', () => {
  if (Bridge.has('playerRescanSavedFolder')) {
    const ok = Bridge.player.rescanSavedFolder();
    if (ok) {
      showToast('正在背景重新掃描音樂資料夾...');
      closeSettingsSheet();
    } else {
      showToast('尚未選擇資料夾，請先選擇音樂資料夾');
    }
  } else {
    showToast('請於 Android App 中使用重新掃描');
  }
});
document.getElementById('btn-settings-filter-toggle')?.addEventListener('click', () => {
  const cur = Bridge.has('getScanFilterEnabled') ? Bridge.player.getScanFilterEnabled() : true;
  const next = !cur;
  if (Bridge.has('setScanFilterEnabled')) {
    Bridge.player.setScanFilterEnabled(next);
  }
  syncSettingsStatusUI();
  showToast(next ? '已開啟短音訊過濾（重新掃描後生效）' : '已關閉短音訊過濾（重新掃描後生效）');
});
document.getElementById('btn-settings-open-tuner')?.addEventListener('click', () => {
  closeSettingsSheet();
  switchStep(2);
});
document.getElementById('btn-settings-open-presets')?.addEventListener('click', () => {
  openPresetLibraryModal();
});
document.getElementById('btn-settings-open-global-eq')?.addEventListener('click', () => {
  closeSettingsSheet();
  switchStep(3);
});

// Wire v2.0 Tap-to-Edit Numeric Input Popover & Audition Drawer Toggle
document.getElementById('btn-toggle-audition-drawer')?.addEventListener('click', () => {
  const bar = document.getElementById('custom-audio-bar');
  if (bar) bar.classList.toggle('hidden');
});
document.getElementById('btn-band-modal-close')?.addEventListener('click', closeBandNumericModal);
document.getElementById('btn-band-cancel')?.addEventListener('click', closeBandNumericModal);
document.getElementById('band-input-modal')?.addEventListener('click', (e) => {
  if (e.target.id === 'band-input-modal') closeBandNumericModal();
});
document.getElementById('btn-band-zero')?.addEventListener('click', () => {
  const inp = document.getElementById('band-num-input');
  if (inp) inp.value = '0.0';
});
document.querySelectorAll('.band-nudge-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const inp = document.getElementById('band-num-input');
    if (!inp) return;
    const cur = parseFloat(inp.value);
    const next = Math.max(-12, Math.min(12, (Number.isFinite(cur) ? cur : 0) + parseFloat(btn.dataset.nudge)));
    inp.value = (Math.round(next * 10) / 10).toFixed(1);
  });
});
const commitBandModalValue = () => {
  if (deps.getEditingBandIdx() < 0) return;
  const inp = document.getElementById('band-num-input');
  const parsed = parseFloat(inp ? inp.value : '0');
  if (!Number.isFinite(parsed)) {
    showToast('請輸入 -12.0 至 +12.0 之間的有效數字');
    return;
  }
  applySingleBandGain(deps.getEditingBandIdx(), parsed);
  showToast(`${FREQ_LABELS[deps.getEditingBandIdx()]} 已設為 ${state.gains[deps.getEditingBandIdx()] > 0 ? '+' : ''}${state.gains[deps.getEditingBandIdx()].toFixed(1)} dB`);
  closeBandNumericModal();
};
document.getElementById('btn-band-apply')?.addEventListener('click', commitBandModalValue);
document.getElementById('band-num-input')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    commitBandModalValue();
  }
});

window.__applySafeAreaInsets = function (topDp, bottomDp, leftDp, rightDp) {
  const root = document.documentElement;
  if (!root) return;
  root.style.setProperty('--safe-top', Math.max(0, Number(topDp) || 0) + 'px');
  root.style.setProperty('--safe-bottom', Math.max(0, Number(bottomDp) || 0) + 'px');
  root.style.setProperty('--safe-left', Math.max(0, Number(leftDp) || 0) + 'px');
  root.style.setProperty('--safe-right', Math.max(0, Number(rightDp) || 0) + 'px');
};

window.__eqHandleAndroidBack = function () {
  const trackSheet = document.getElementById('player-track-sheet');
  if (trackSheet && !trackSheet.classList.contains('hidden')) {
    closeTrackActionSheet();
    return true;
  }
  const queueSheet = document.getElementById('player-queue-sheet');
  if (queueSheet && !queueSheet.classList.contains('hidden')) {
    closeQueueSheet();
    return true;
  }
  const bandModal = document.getElementById('band-input-modal');
  if (bandModal && !bandModal.classList.contains('hidden')) {
    closeBandNumericModal();
    return true;
  }
  const presetModal = document.getElementById('preset-manager-modal');
  if (presetModal && !presetModal.classList.contains('hidden')) {
    closePresetLibraryModal();
    return true;
  }
  const settingsSheet = document.getElementById('player-settings-sheet');
  if (settingsSheet && !settingsSheet.classList.contains('hidden')) {
    if (settingsSubView !== 'main') {
      setSettingsView('main');
    } else {
      closeSettingsSheet();
    }
    return true;
  }
  const npSheet = document.getElementById('player-now-playing-sheet');
  if (npSheet && !npSheet.classList.contains('hidden')) {
    closeNowPlayingSheet();
    return true;
  }
  if (state.step === 4 && (plibSelectedFolder !== null || plibSelectedAlbumId !== null)) {
    plibSelectedFolder = null;
    plibSelectedAlbumId = null;
    renderLocalPlaylist();
    return true;
  }
  if (state.screening && state.screening.active) {
    closeScreening(true);
    return true;
  }
  if (state.blindTest && state.blindTest.active) {
    closeBlindTestIfActive();
    applyAudioParameters();
    renderTelemetry();
    drawPlot();
    return true;
  }
  if (state.step === 1 || state.step === 2 || state.step === 3) {
    switchStep(4);
    return true;
  }
  return false;
};


    return {
      syncEqToLocalPlayer,
      renderNowPlayingSubViews
    };
  }

  Canonics.LocalPlayer = { create };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Canonics.LocalPlayer;
  }
})(typeof window !== 'undefined' ? window : globalThis);
