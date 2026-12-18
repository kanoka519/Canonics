/* Canonics Multi-Preset Library Controller (Save / Switch / Export / Import) (v2.5.0) */
(function (root) {
  'use strict';
  const Canonics = root.Canonics = root.Canonics || {};

  function create(deps) {
    const {
      state, getActiveStyleMeta, applyAudioParameters, setPlayingState,
      refreshGlobalEqUI, renderAll, renderNowPlayingSubViews,
      scheduleSaveLastActiveEq, showToast
    } = deps;
    const { FREQS, STYLE_PRESETS, HP_COMPENSATION, escapeHtml, analyzeEQ } = Canonics.DSP;
    const { cloneAxisBayes, createFreshAxisBayes, commitProjectedLearning } = Canonics.Bayesian;
    const Bridge = Canonics.Bridge;

// =========================================================================
// 11. PRESET LIBRARY (MULTI-PRESET SAVE / SWITCH / EXPORT / IMPORT)
// =========================================================================
const PRESET_STORAGE_KEY = 'eq_assistant_saved_presets_v1';
let savedPresets = [];
let activePresetId = null;

function sanitizePresetName(name, fallback) {
  const cleaned = String(name || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
  return cleaned || fallback || '未命名預設';
}

function normalizeGainsArray(raw) {
  if (!Array.isArray(raw) || raw.length !== 10) return null;
  const out = [];
  for (let i = 0; i < 10; i++) {
    const v = Number(raw[i]);
    if (!Number.isFinite(v)) return null;
    out.push(Number(Math.max(-12, Math.min(12, v)).toFixed(2)));
  }
  return out;
}

function loadSavedPresetsFromStorage() {
  let rawStr = '';
  rawStr = Bridge.storage.load('presets_json_v1', PRESET_STORAGE_KEY, '');
  if (!rawStr) {
    try {
      rawStr = localStorage.getItem(PRESET_STORAGE_KEY) || '';
    } catch (e) {}
  }
  if (!rawStr) {
    savedPresets = [];
    return;
  }
  try {
    const parsed = JSON.parse(rawStr);
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.presets) ? parsed.presets : []);
    savedPresets = list.map((item, idx) => {
      const g = normalizeGainsArray(item && item.gains);
      if (!g) return null;
      const hp = (item.hpType && HP_COMPENSATION[item.hpType]) ? item.hpType : 'none';
      return {
        id: (typeof item.id === 'string' && item.id.replace(/[<>&"'`]/g, '').trim()) ? item.id.replace(/[<>&"'`]/g, '').trim() : ('preset_' + Date.now() + '_' + idx),
        name: sanitizePresetName(item.name, '預設 ' + (idx + 1)),
        hpType: hp,
        gains: g,
        preampDb: Number(analyzeEQ(g).safePreampDb.toFixed(2)),
        createdAt: item.createdAt || new Date().toISOString(),
        updatedAt: item.updatedAt || new Date().toISOString()
      };
    }).filter(Boolean);
  } catch (e) {
    savedPresets = [];
  }
}

function persistSavedPresets() {
  const serialized = JSON.stringify(savedPresets);
  try {
    localStorage.setItem(PRESET_STORAGE_KEY, serialized);
  } catch (e) {}
  Bridge.storage.save('presets_json_v1', serialized, PRESET_STORAGE_KEY);
  updatePresetCountBadges();
}

function updatePresetCountBadges() {
  const badge = document.getElementById('preset-count-badge');
  const countTxt = document.getElementById('preset-list-count-text');
  if (badge) badge.textContent = String(savedPresets.length);
  if (countTxt) countTxt.textContent = `共 ${savedPresets.length} 組`;
}

function buildSuggestedPresetName() {
  const styleObj = getActiveStyleMeta(state.selectedStyleId);
  const hpObj = HP_COMPENSATION[state.hpType];
  const parts = [];
  if (hpObj && state.hpType !== 'none') parts.push(hpObj.name.split(' ')[0]);
  if (styleObj) parts.push(styleObj.name);
  return parts.length ? parts.join(' · ') : '我的自訂 EQ';
}

function triggerJsonDownloadOrSave(filename, jsonText) {
  if (Bridge.has('saveExportFile')) {
    Bridge.system.saveExportFile(filename, jsonText);
    showToast(`請選擇儲存位置：${filename}`);
    return;
  }
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`已匯出 ${filename}`);
}

function buildExportBundleJson(presetArray) {
  return JSON.stringify({
    schemaVersion: 1,
    app: 'EQ調音助手',
    frequenciesHz: FREQS,
    exportedAt: new Date().toISOString(),
    presets: presetArray.map((p) => ({
      id: p.id,
      name: p.name,
      hpType: p.hpType,
      gains: p.gains,
      preampDb: p.preampDb,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt
    }))
  }, null, 2);
}

function parseAndValidatePresetImport(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(String(rawText || '').trim());
  } catch (e) {
    throw new Error('JSON 格式無效，請確認檔案完整未被截斷');
  }
  const imported = [];
  const extractOne = (obj, fallbackName) => {
    if (!obj || typeof obj !== 'object') return;
    let g = normalizeGainsArray(obj.gains);
    // Compatibility with Step-3 Raw JSON export format: { baseStyle, bands: [{ frequencyHz, gainDb }, ...] }
    if (!g && Array.isArray(obj.bands) && obj.bands.length === 10) {
      g = normalizeGainsArray(obj.bands.map((b) => {
        if (b && typeof b === 'object') {
          if (b.gainDb !== undefined) return b.gainDb;
          if (b.gain !== undefined) return b.gain;
          if (b.gain_db !== undefined) return b.gain_db;
        }
        return b;
      }));
    }
    if (!g) return;
    const hp = (obj.hpType && HP_COMPENSATION[obj.hpType]) ? obj.hpType : 'none';
    const nowIso = new Date().toISOString();
    imported.push({
      id: 'preset_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      name: sanitizePresetName(obj.name || obj.title || obj.baseStyle, fallbackName),
      hpType: hp,
      gains: g,
      preampDb: Number(analyzeEQ(g).safePreampDb.toFixed(2)),
      createdAt: obj.createdAt || nowIso,
      updatedAt: nowIso
    });
  };

  if (Array.isArray(parsed)) {
    parsed.forEach((item, idx) => extractOne(item, '匯入預設 ' + (idx + 1)));
  } else if (parsed && Array.isArray(parsed.presets)) {
    parsed.presets.forEach((item, idx) => extractOne(item, '匯入預設 ' + (idx + 1)));
  } else {
    extractOne(parsed, '匯入的 EQ 預設');
  }

  if (imported.length === 0) {
    throw new Error('找不到有效的 10 段 EQ 預設資料（需要 10 個 -12 至 +12 dB 數值）');
  }
  return imported;
}

function mergeImportedPresets(importedList) {
  let added = 0;
  let updated = 0;
  importedList.forEach((item) => {
    const existing = savedPresets.find((p) => p.name === item.name);
    if (existing) {
      existing.gains = [...item.gains];
      existing.hpType = item.hpType;
      existing.preampDb = item.preampDb;
      existing.updatedAt = new Date().toISOString();
      updated++;
    } else {
      savedPresets.unshift(item);
      added++;
    }
  });
  persistSavedPresets();
  renderPresetLibraryModal();
  showToast(`匯入完成：新增 ${added} 組` + (updated > 0 ? `、更新 ${updated} 組同名預設` : ''));
}

function applySavedPresetToTuner(preset, alsoApplyGlobal) {
  if (!preset) return;
  // Push Undo snapshot so user can always revert
  state.history.push({
    gains: [...state.gains],
    round: state.round,
    axisScale: { ...state.axisScale },
    lastOptionId: state.lastOptionId,
    axisDir: { ...state.axisDir },
    axisReversals: { ...state.axisReversals },
    axisBayes: cloneAxisBayes(state.axisBayes),
    label: '載入預設：' + preset.name,
    axisName: '預設切換',
    eta: 1.0,
    reversed: false
  });
  state.gains = [...preset.gains];
  state.hpType = (preset.hpType && HP_COMPENSATION[preset.hpType]) ? preset.hpType : 'none';
  state.abMode = 'eq';
  state.axisBayes = createFreshAxisBayes();
  activePresetId = preset.id;
  // Update Step-1 headphone type pill UI if present
  document.querySelectorAll('.hp-type-btn').forEach((btn) => {
    const active = btn.getAttribute('data-hp-type') === state.hpType;
    btn.classList.toggle('bg-rose-500', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('font-semibold', active);
    btn.classList.toggle('bg-[#141418]', !active);
    btn.classList.toggle('text-zinc-300', !active);
  });
  applyAudioParameters();
  renderAll();
  if (typeof scheduleSaveLastActiveEq === 'function') scheduleSaveLastActiveEq(true);

  if (alsoApplyGlobal && Bridge.has('applyGlobalEq')) {
    if (state.isPlaying) setPlayingState(false);
    const metrics = analyzeEQ(state.gains);
    const ok = Bridge.eq.apply(state.gains.map((g) => g.toFixed(2)), Number(metrics.safePreampDb.toFixed(2)), deps.getGlobalEqMode());
    if (ok) {
      showToast(`已載入「${preset.name}」並直接套用至手機全域 EQ！`);
      setTimeout(refreshGlobalEqUI, 450);
    } else {
      showToast(`已載入「${preset.name}」（全域 EQ 需 Android 9+）`);
    }
  } else {
    showToast(`已載入預設「${preset.name}」`);
  }
  renderPresetLibraryModal();
}

function renderPresetLibraryModal() {
  updatePresetCountBadges();
  const metrics = analyzeEQ(state.gains);
  const summaryEl = document.getElementById('preset-current-summary');
  if (summaryEl) {
    summaryEl.textContent = `Preamp ${metrics.safePreampDb.toFixed(1)} dB · 峰值 ${metrics.maxPeak >= 0 ? '+' : ''}${metrics.maxPeak.toFixed(1)} dB`;
  }
  const updateBtn = document.getElementById('btn-update-active-preset');
  const activeObj = savedPresets.find((p) => p.id === activePresetId);
  if (updateBtn) {
    if (activeObj) {
      updateBtn.classList.remove('hidden');
      updateBtn.textContent = `覆蓋「${activeObj.name.slice(0, 10)}${activeObj.name.length > 10 ? '…' : ''}」`;
    } else {
      updateBtn.classList.add('hidden');
    }
  }

  const listEl = document.getElementById('preset-list-container');
  if (!listEl) return;
  listEl.innerHTML = '';

  if (savedPresets.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'rounded-xl border border-dashed border-zinc-800 bg-black/40 p-6 text-center text-xs text-zinc-400';
    emptyDiv.textContent = '尚未儲存任何預設。在上方輸入名稱並點擊「儲存為新預設」，或匯入現有的 .json 預設檔。';
    listEl.appendChild(emptyDiv);
    return;
  }

  const hasAndroidGlobal = Bridge.has('applyGlobalEq');

  savedPresets.forEach((preset) => {
    const isActive = preset.id === activePresetId;
    const card = document.createElement('div');
    card.className = 'rounded-xl border p-3.5 space-y-2.5 transition ' +
      (isActive ? 'border-rose-400/70 bg-rose-950/30' : 'border-white/10 bg-black/70 hover:border-zinc-800');

    // Top row: Name + badges
    const topRow = document.createElement('div');
    topRow.className = 'flex flex-wrap items-center justify-between gap-2';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'flex flex-wrap items-center gap-2 min-w-0';
    const nameEl = document.createElement('span');
    nameEl.className = 'text-sm font-semibold text-white truncate';
    nameEl.textContent = preset.name;
    titleWrap.appendChild(nameEl);

    if (isActive) {
      const curBadge = document.createElement('span');
      curBadge.className = 'rounded-full bg-rose-500/25 border border-rose-400/40 px-2 py-0.5 text-[10px] font-semibold text-rose-200';
      curBadge.textContent = '目前使用中';
      titleWrap.appendChild(curBadge);
    }

    const hpInfo = HP_COMPENSATION[preset.hpType];
    if (hpInfo && preset.hpType !== 'none') {
      const hpBadge = document.createElement('span');
      hpBadge.className = 'rounded-full bg-zinc-900 border border-zinc-800 px-2 py-0.5 text-[10px] text-zinc-300';
      hpBadge.textContent = hpInfo.name;
      titleWrap.appendChild(hpBadge);
    }

    const metaEl = document.createElement('span');
    metaEl.className = 'text-[11px] font-mono text-zinc-400';
    metaEl.textContent = `Preamp ${Number(preset.preampDb || 0).toFixed(1)} dB`;

    topRow.appendChild(titleWrap);
    topRow.appendChild(metaEl);
    card.appendChild(topRow);

    // Mini 10-band EQ bar visualizer
    const barsRow = document.createElement('div');
    barsRow.className = 'grid grid-cols-10 gap-1 h-9 items-center rounded-lg bg-[#141418]/95 px-2 py-1 border border-white/10';
    preset.gains.forEach((g, idx) => {
      const cell = document.createElement('div');
      cell.className = 'relative h-full flex items-center justify-center';
      cell.title = `${FREQS[idx]} Hz: ${g >= 0 ? '+' : ''}${g.toFixed(1)} dB`;
      const pct = Math.min(100, Math.round((Math.abs(g) / 12) * 50));
      const bar = document.createElement('div');
      bar.className = 'w-full rounded-sm ' + (g >= 0 ? 'bg-rose-400/80' : 'bg-amber-400/80');
      bar.style.position = 'absolute';
      bar.style.height = Math.max(2, pct) + '%';
      if (g >= 0) {
        bar.style.bottom = '50%';
      } else {
        bar.style.top = '50%';
      }
      cell.appendChild(bar);
      barsRow.appendChild(cell);
    });
    card.appendChild(barsRow);

    // Action buttons row
    const btnRow = document.createElement('div');
    btnRow.className = 'flex flex-wrap items-center justify-between gap-2 pt-0.5';

    const leftBtns = document.createElement('div');
    leftBtns.className = 'flex flex-wrap items-center gap-1.5';

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'rounded-lg bg-rose-500 hover:bg-rose-400 px-3 py-1 text-xs font-semibold text-white transition';
    loadBtn.textContent = '載入調音';
    loadBtn.addEventListener('click', () => {
      applySavedPresetToTuner(preset, false);
      closePresetLibraryModal();
    });
    leftBtns.appendChild(loadBtn);

    if (hasAndroidGlobal) {
      const globalBtn = document.createElement('button');
      globalBtn.type = 'button';
      globalBtn.className = 'rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 px-2.5 py-1 text-xs font-medium text-emerald-200 transition';
      globalBtn.textContent = '套用全域 EQ';
      globalBtn.addEventListener('click', () => {
        applySavedPresetToTuner(preset, true);
        closePresetLibraryModal();
      });
      leftBtns.appendChild(globalBtn);
    }

    const rightBtns = document.createElement('div');
    rightBtns.className = 'flex items-center gap-1.5';

    const expBtn = document.createElement('button');
    expBtn.type = 'button';
    expBtn.className = 'rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 px-2.5 py-1 text-xs text-zinc-100 transition';
    expBtn.textContent = '匯出';
    expBtn.addEventListener('click', () => {
      const safeFile = preset.name.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 32) || 'eq_preset';
      triggerJsonDownloadOrSave(`EQ_${safeFile}.json`, buildExportBundleJson([preset]));
    });
    rightBtns.appendChild(expBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 px-2.5 py-1 text-xs text-rose-200 transition';
    delBtn.textContent = '刪除';
    delBtn.addEventListener('click', () => {
      savedPresets = savedPresets.filter((p) => p.id !== preset.id);
      if (activePresetId === preset.id) activePresetId = null;
      persistSavedPresets();
      renderPresetLibraryModal();
      showToast(`已刪除預設「${preset.name}」`);
    });
    rightBtns.appendChild(delBtn);

    btnRow.appendChild(leftBtns);
    btnRow.appendChild(rightBtns);
    card.appendChild(btnRow);
    listEl.appendChild(card);
  });
  if (typeof renderNowPlayingSubViews === 'function') renderNowPlayingSubViews();
}

function openPresetLibraryModal(prefillName) {
  const modal = document.getElementById('preset-manager-modal');
  const input = document.getElementById('preset-name-input');
  if (!modal) return;
  modal.classList.remove('hidden');
  renderPresetLibraryModal();
  if (input) {
    if (prefillName !== false) {
      input.value = buildSuggestedPresetName();
    }
    setTimeout(() => input.focus(), 60);
  }
}

function closePresetLibraryModal() {
  const modal = document.getElementById('preset-manager-modal');
  const pastePanel = document.getElementById('preset-paste-panel');
  if (modal) modal.classList.add('hidden');
  if (pastePanel) pastePanel.classList.add('hidden');
}

const btnOpenPresets = document.getElementById('btn-open-presets');
const btnQuickSavePreset = document.getElementById('btn-quick-save-preset');
const btnClosePresets = document.getElementById('btn-close-presets');
const presetModalOverlay = document.getElementById('preset-manager-modal');
const btnSaveNewPreset = document.getElementById('btn-save-new-preset');
const btnUpdateActivePreset = document.getElementById('btn-update-active-preset');
const btnExportAllPresets = document.getElementById('btn-export-all-presets');
const btnCopyAllPresets = document.getElementById('btn-copy-all-presets');
const btnImportPresetsFile = document.getElementById('btn-import-presets-file');
const presetImportFileInput = document.getElementById('preset-import-file-input');
const btnTogglePasteJson = document.getElementById('btn-toggle-paste-json');
const btnCancelPasteImport = document.getElementById('btn-cancel-paste-import');
const btnConfirmPasteImport = document.getElementById('btn-confirm-paste-import');

if (btnOpenPresets) btnOpenPresets.addEventListener('click', () => openPresetLibraryModal(true));
if (btnQuickSavePreset) btnQuickSavePreset.addEventListener('click', () => openPresetLibraryModal(true));
if (btnClosePresets) btnClosePresets.addEventListener('click', closePresetLibraryModal);
if (presetModalOverlay) {
  presetModalOverlay.addEventListener('click', (e) => {
    if (e.target === presetModalOverlay) closePresetLibraryModal();
  });
}

if (btnSaveNewPreset) {
  btnSaveNewPreset.addEventListener('click', () => {
    const input = document.getElementById('preset-name-input');
    const name = sanitizePresetName(input ? input.value : '', buildSuggestedPresetName());
    const metrics = analyzeEQ(state.gains);
    const nowIso = new Date().toISOString();
    const existing = savedPresets.find((p) => p.name === name);
    if (existing) {
      existing.gains = state.gains.map((g) => Number(g.toFixed(2)));
      existing.hpType = state.hpType;
      existing.preampDb = Number(metrics.safePreampDb.toFixed(2));
      existing.updatedAt = nowIso;
      activePresetId = existing.id;
      persistSavedPresets();
      renderPresetLibraryModal();
      showToast(`已更新同名預設「${name}」`);
      return;
    }
    const newPreset = {
      id: 'preset_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name,
      hpType: state.hpType,
      gains: state.gains.map((g) => Number(g.toFixed(2))),
      preampDb: Number(metrics.safePreampDb.toFixed(2)),
      createdAt: nowIso,
      updatedAt: nowIso
    };
    savedPresets.unshift(newPreset);
    activePresetId = newPreset.id;
    persistSavedPresets();
    renderPresetLibraryModal();
    const learnCb = document.getElementById('preset-learn-checkbox');
    if (learnCb && learnCb.checked) {
      const deltaG = state.gains.map((g, i) => g - (state.baseGains[i] || 0));
      commitProjectedLearning(deltaG, 0.25, '手動存檔');
      learnCb.checked = false;
    } else {
      showToast(`已儲存新預設「${name}」`);
    }
  });
}

if (btnUpdateActivePreset) {
  btnUpdateActivePreset.addEventListener('click', () => {
    const target = savedPresets.find((p) => p.id === activePresetId);
    if (!target) return;
    const metrics = analyzeEQ(state.gains);
    target.gains = state.gains.map((g) => Number(g.toFixed(2)));
    target.hpType = state.hpType;
    target.preampDb = Number(metrics.safePreampDb.toFixed(2));
    target.updatedAt = new Date().toISOString();
    persistSavedPresets();
    renderPresetLibraryModal();
    const learnCb = document.getElementById('preset-learn-checkbox');
    if (learnCb && learnCb.checked) {
      const deltaG = state.gains.map((g, i) => g - (state.baseGains[i] || 0));
      commitProjectedLearning(deltaG, 0.25, '手動存檔');
      learnCb.checked = false;
    } else {
      showToast(`已覆蓋更新「${target.name}」`);
    }
  });
}

if (btnExportAllPresets) {
  btnExportAllPresets.addEventListener('click', () => {
    if (savedPresets.length === 0) {
      showToast('目前預設庫是空的，請先儲存至少一組預設');
      return;
    }
    const d = new Date().toISOString().slice(0, 10);
    triggerJsonDownloadOrSave(`EQ_Presets_${d}.json`, buildExportBundleJson(savedPresets));
  });
}

if (btnCopyAllPresets) {
  btnCopyAllPresets.addEventListener('click', () => {
    if (savedPresets.length === 0) {
      showToast('目前預設庫是空的，請先儲存至少一組預設');
      return;
    }
    const jsonText = buildExportBundleJson(savedPresets);
    if (Bridge.has('copyText')) {
      Bridge.system.copyText(jsonText);
      showToast(`已複製全部 ${savedPresets.length} 組預設 JSON 至剪貼簿`);
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(jsonText).then(() => showToast('已複製預設 JSON 至剪貼簿')).catch(() => showToast('複製失敗'));
    }
  });
}

if (btnImportPresetsFile && presetImportFileInput) {
  btnImportPresetsFile.addEventListener('click', () => {
    presetImportFileInput.value = '';
    presetImportFileInput.click();
  });
  presetImportFileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = parseAndValidatePresetImport(reader.result);
        mergeImportedPresets(imported);
      } catch (err) {
        showToast('匯入失敗：' + err.message);
      }
    };
    reader.onerror = () => showToast('無法讀取所選檔案');
    reader.readAsText(file, 'utf-8');
  });
}

if (btnTogglePasteJson) {
  btnTogglePasteJson.addEventListener('click', () => {
    const panel = document.getElementById('preset-paste-panel');
    if (!panel) return;
    panel.classList.toggle('hidden');
    if (!panel.classList.contains('hidden')) {
      const ta = document.getElementById('preset-paste-textarea');
      if (ta) ta.focus();
    }
  });
}

if (btnCancelPasteImport) {
  btnCancelPasteImport.addEventListener('click', () => {
    const panel = document.getElementById('preset-paste-panel');
    if (panel) panel.classList.add('hidden');
  });
}

if (btnConfirmPasteImport) {
  btnConfirmPasteImport.addEventListener('click', () => {
    const ta = document.getElementById('preset-paste-textarea');
    if (!ta || !ta.value.trim()) {
      showToast('請先貼上預設 JSON 內容');
      return;
    }
    try {
      const imported = parseAndValidatePresetImport(ta.value);
      mergeImportedPresets(imported);
      ta.value = '';
      const panel = document.getElementById('preset-paste-panel');
      if (panel) panel.classList.add('hidden');
    } catch (err) {
      showToast('匯入失敗：' + err.message);
    }
  });
}

loadSavedPresetsFromStorage();
updatePresetCountBadges();


    return {
      getSavedPresets: () => savedPresets,
      getActivePresetId: () => activePresetId,
      applySavedPresetToTuner,
      openPresetLibraryModal,
      closePresetLibraryModal
    };
  }

  Canonics.PresetLibrary = { create };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Canonics.PresetLibrary;
  }
})(typeof window !== 'undefined' ? window : globalThis);
