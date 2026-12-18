/* Canonics Built-in Reference Audio Tracks (v2.5.2 — Lazy Binary Asset Loader)
 * CC-licensed reference excerpts excluded from GPLv3 — see THIRD_PARTY_NOTICES.md
 */
(function (root) {
  'use strict';
  const Canonics = root.Canonics = root.Canonics || {};

  const BUILTIN_TRACKS = {
    pop: {
      id: 'pop',
      title: 'All Comes to Life — Madam Snowflake（流行人聲節奏）',
      trimDb: 0.00,
      assetPath: 'audio/pop.mp3',
      license: 'CC BY-NC 3.0'
    },
    bass: {
      id: 'bass',
      title: 'Dummy — Ghost_k（深沉低音電音）',
      trimDb: 0.00,
      assetPath: 'audio/bass.mp3',
      license: 'CC BY 2.5'
    },
    acoustic: {
      id: 'acoustic',
      title: 'Vivaldi《春》第一樂章 — John Harrison（原聲弦樂解析）',
      trimDb: 5.39,
      assetPath: 'audio/acoustic.mp3',
      license: 'CC BY-SA 3.0 / 4.0'
    }
  };

  const _blobUrlCache = Object.create(null);

  function base64ToUint8Array(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    if (!clean) return null;
    if (typeof atob === 'function') {
      const binStr = atob(clean);
      const len = binStr.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binStr.charCodeAt(i);
      }
      return bytes;
    }
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(clean, 'base64'));
    }
    return null;
  }

  function isBuiltinTrack(trackId) {
    return !!(trackId && Object.prototype.hasOwnProperty.call(BUILTIN_TRACKS, trackId));
  }

  function getTrackMeta(trackId) {
    return isBuiltinTrack(trackId) ? BUILTIN_TRACKS[trackId] : null;
  }

  /**
   * Resolves a CORS-safe, same-origin playable URL for a built-in track on demand.
   * On Android WebView (file:///android_asset/), loads binary MP3 via whitelisted
   * CanonicsBridge.loadBuiltinAudioBase64() and wraps it in a same-origin Blob URL
   * so Web Audio createMediaElementSource() never outputs CORS-tainted silence.
   * Falls back to relative assetPath on HTTP/web environments.
   */
  function resolveTrackSrc(trackId) {
    if (!isBuiltinTrack(trackId)) return '';
    if (_blobUrlCache[trackId]) return _blobUrlCache[trackId];

    const meta = BUILTIN_TRACKS[trackId];
    if (meta.src) return meta.src;

    const Bridge = Canonics.Bridge;
    if (Bridge && Bridge.system && typeof Bridge.system.loadBuiltinAudioBase64 === 'function' && Bridge.has && Bridge.has('loadBuiltinAudioBase64')) {
      try {
        const b64 = Bridge.system.loadBuiltinAudioBase64(trackId);
        if (b64 && typeof b64 === 'string' && b64.length > 0) {
          const bytes = base64ToUint8Array(b64);
          if (bytes && bytes.length > 0 && typeof Blob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            const blob = new Blob([bytes], { type: 'audio/mpeg' });
            const blobUrl = URL.createObjectURL(blob);
            _blobUrlCache[trackId] = blobUrl;
            return blobUrl;
          }
          return 'data:audio/mpeg;base64,' + b64;
        }
      } catch (e) {}
    }

    return meta.assetPath || '';
  }

  function revokeAll() {
    const keys = Object.keys(_blobUrlCache);
    for (let i = 0; i < keys.length; i++) {
      const url = _blobUrlCache[keys[i]];
      delete _blobUrlCache[keys[i]];
      try {
        if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      } catch (e) {}
    }
  }

  const DemoTracks = {
    BUILTIN_TRACKS,
    isBuiltinTrack,
    getTrackMeta,
    resolveTrackSrc,
    revokeAll
  };

  Canonics.BUILTIN_TRACKS = BUILTIN_TRACKS;
  Canonics.DemoTracks = DemoTracks;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = DemoTracks;
  }
})(typeof window !== 'undefined' ? window : globalThis);
