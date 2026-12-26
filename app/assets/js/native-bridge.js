/* Canonics Unified Native Bridge Facade & Callback Hub (v2.4.10, Browser + Node.js UMD) */
(function (root) {
  'use strict';

  const Canonics = root.Canonics = root.Canonics || {};

  const LEGACY_STORAGE_MAP = {
    presets_json_v1: { save: 'savePresetsJson', load: 'loadPresetsJson' },
    last_active_eq_v1: { save: 'saveLastEqJson', load: 'loadLastEqJson' },
    custom_albums_json_v1: { save: 'saveCustomAlbumsJson', load: 'loadCustomAlbumsJson' },
    favorites_json_v1: { save: 'saveFavoritesJson', load: 'loadFavoritesJson' },
    sort_mode_v1: { save: 'saveSortMode', load: 'loadSortMode' },
    personal_prior_v1: { save: 'savePersonalPriorJson', load: 'loadPersonalPriorJson' },
  };

  function getRawBridge() {
    if (typeof root !== 'undefined' && root && root.AndroidBridge) {
      return root.AndroidBridge;
    }
    if (typeof window !== 'undefined' && window && window.AndroidBridge) {
      return window.AndroidBridge;
    }
    return null;
  }

  function isAvailable() {
    return !!getRawBridge();
  }

  function has(methodName) {
    const b = getRawBridge();
    return !!(b && typeof b[methodName] === 'function');
  }

  function safeCall(methodName, args, fallback) {
    try {
      const b = getRawBridge();
      if (b && typeof b[methodName] === 'function') {
        return b[methodName].apply(b, args || []);
      }
    } catch (_) {}
    return fallback;
  }

  function safeJsonParse(raw, fallback) {
    if (!raw || typeof raw !== 'string') return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed !== undefined && parsed !== null ? parsed : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function toCsv(arr) {
    return Array.isArray(arr) ? arr.join(',') : String(arr || '');
  }

  function getLocalStorage() {
    try {
      if (typeof localStorage !== 'undefined') return localStorage;
      if (typeof root !== 'undefined' && root && root.localStorage) return root.localStorage;
    } catch (_) {}
    return null;
  }

  // === Domain 1: Global EQ ===
  const eq = {
    getSdkInt() {
      return Number(safeCall('getSdkInt', [], 0)) || 0;
    },
    getStatus() {
      const raw = safeCall('getGlobalEqStatus', [], '');
      return safeJsonParse(raw, { running: false, mode: 'global', sessions: 0, sdk: 0, error: '' });
    },
    apply(gains, preampDb, mode) {
      return !!safeCall('applyGlobalEq', [toCsv(gains), Number(preampDb) || 0, String(mode || 'global')], false);
    },
    stop() {
      safeCall('stopGlobalEq', [], undefined);
    },
    setInAppAuditionPlaying(playing) {
      safeCall('setInAppAuditionPlaying', [!!playing], undefined);
    },
  };

  // === Domain 2: Local Music Player ===
  const player = {
    pickFolder() { safeCall('pickMusicFolder', [], undefined); },
    pickFiles() { safeCall('pickMusicFiles', [], undefined); },
    getPlaylist() {
      return safeJsonParse(safeCall('getPlaylistJson', [], '[]'), []);
    },
    getActiveQueue() {
      return safeJsonParse(safeCall('getActiveQueueJson', [], '[]'), []);
    },
    getState() {
      return safeJsonParse(safeCall('getPlayerState', [], '{}'), {});
    },
    playIndex(index) { safeCall('playerPlayIndex', [index | 0], undefined); },
    playQueue(indices, startPos) { safeCall('playerPlayQueue', [toCsv(indices), startPos | 0], undefined); },
    togglePlay() { safeCall('playerTogglePlay', [], undefined); },
    next() { safeCall('playerNext', [], undefined); },
    prev() { safeCall('playerPrev', [], undefined); },
    seek(ms) { safeCall('playerSeek', [ms | 0], undefined); },
    setMode(mode) { safeCall('playerSetMode', [String(mode || 'order')], undefined); },
    updateEq(gains, preampDb, eqEnabled) {
      safeCall('playerUpdateEq', [toCsv(gains), Number(preampDb) || 0, !!eqEnabled], undefined);
    },
    stop() { safeCall('playerStop', [], undefined); },
    getScanFilterEnabled() { return !!safeCall('getScanFilterEnabled', [], false); },
    setScanFilterEnabled(enabled) { return !!safeCall('setScanFilterEnabled', [!!enabled], false); },
    rescanSavedFolder() { return !!safeCall('playerRescanSavedFolder', [], false); },
    getListeningStats() {
      return safeJsonParse(safeCall('getListeningStatsJson', [], '{}'), {
        totalListenMs: 0,
        totalPlays: 0,
        todayListenMs: 0,
        last7DaysListenMs: 0,
        trackCount: 0,
        recent: [],
        topByDuration: [],
        topByPlays: [],
      });
    },
    clearListeningStats() {
      return !!safeCall('clearListeningStats', [], false);
    },
  };

  // === Domain 3: Unified Persistence (Whitelisted KV Store -> Legacy Fallback -> localStorage) ===
  const storage = {
    load(storeKey, localStorageKey, fallbackVal) {
      const defVal = fallbackVal !== undefined ? fallbackVal : '';
      let raw = '';
      const b = getRawBridge();
      if (b) {
        if (typeof b.loadStore === 'function') {
          raw = safeCall('loadStore', [storeKey], '') || '';
        } else if (LEGACY_STORAGE_MAP[storeKey]) {
          raw = safeCall(LEGACY_STORAGE_MAP[storeKey].load, [], '') || '';
        }
      }
      if (!raw && localStorageKey) {
        try {
          const ls = getLocalStorage();
          if (ls) raw = ls.getItem(localStorageKey) || '';
        } catch (_) {}
      }
      return raw || defVal;
    },
    save(storeKey, value, localStorageKey) {
      const strVal = value !== undefined && value !== null ? String(value) : '';
      if (localStorageKey) {
        try {
          const ls = getLocalStorage();
          if (ls) ls.setItem(localStorageKey, strVal);
        } catch (_) {}
      }
      const b = getRawBridge();
      if (b) {
        if (typeof b.saveStore === 'function') {
          return !!safeCall('saveStore', [storeKey, strVal], false);
        }
        if (LEGACY_STORAGE_MAP[storeKey]) {
          return !!safeCall(LEGACY_STORAGE_MAP[storeKey].save, [strVal], false);
        }
      }
      return false;
    },
    loadJson(storeKey, localStorageKey, fallbackObj) {
      const raw = storage.load(storeKey, localStorageKey, '');
      return safeJsonParse(raw, fallbackObj);
    },
    saveJson(storeKey, obj, localStorageKey) {
      let json = '';
      try { json = JSON.stringify(obj); } catch (_) { return false; }
      return storage.save(storeKey, json, localStorageKey);
    },
  };

  // === Domain 4: System & Device ===
  const system = {
    copyText(text) {
      return !!safeCall('copyText', [String(text || '')], false);
    },
    getAudioOutputDevice() {
      const raw = safeCall('getAudioOutputDeviceJson', [], '');
      const parsed = safeJsonParse(raw, null);
      return parsed && parsed.key ? parsed : null;
    },
    saveExportFile(filename, content) {
      safeCall('saveExportFile', [String(filename || 'headphone_eq.txt'), String(content || '')], undefined);
    },
    loadBuiltinAudioBase64(trackId) {
      return safeCall('loadBuiltinAudioBase64', [String(trackId || '')], '');
    },
  };

  // === Domain 5: Native -> JS Callback Registry ===
  const _registeredCallbacks = Object.create(null);
  const callbacks = {
    register(name, fn) {
      if (typeof name !== 'string' || typeof fn !== 'function') return;
      _registeredCallbacks[name] = fn;
      if (typeof root !== 'undefined' && root) {
        root[name] = fn;
      }
    },
    list() {
      return Object.keys(_registeredCallbacks);
    },
  };

  const Bridge = {
    isAvailable,
    has,
    raw: getRawBridge,
    eq,
    player,
    storage,
    system,
    callbacks,
    LEGACY_STORAGE_MAP,
  };

  Canonics.Bridge = Bridge;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Bridge;
  }
})(typeof window !== 'undefined' ? window : globalThis);
