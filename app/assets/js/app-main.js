/* Canonics Main Application Controller (UI, Web Audio, Canvas, Local Player, Android/Desktop Bridge) */
(function () {
  'use strict';
  const Canonics = window.Canonics || {};
  const Bridge = Canonics.Bridge;
  const {
    FREQS, FREQ_LABELS, Q_OCTAVE, SAMPLE_RATE, DAMPING_GAMMA,
    STYLE_PRESETS, SCREENING_QUESTIONS, ORTHO_AXIS_VECTORS, FEEDBACK_OPTIONS,
    AXIS_META, WAVELET_FREQS, PLOT_GRID,
    K_WEIGHTS, K_WEIGHT_SUM, A_WEIGHTS, A_WEIGHT_SUM,
    HP_COMPENSATION, escapeHtml,
    setActiveAudioProvider, getActiveSampleRate,
    biquadPeakingDb, computeCascadeCurve, analyzeEQ
  } = Canonics.DSP;
  const {
    BAYES_GRID, BAYES_PRIOR, BAYES_DRIFT, BAYES_BETA, BAYES_LAPSE, ORTHO_PINV,
    PP_AXES, PP_FACTORY_SIGMA, PP_TAU0, PP_SIGMA_MIN, PP_TAU_MAX, PP_STORAGE_KEY,
    bindStateProvider,
    makeGaussianOnBayesGrid, makeHybridDriftAnchor,
    createDefaultPersonalPriorState, loadPersonalPriorState, savePersonalPriorState,
    refreshNativeAudioDevice, getActiveHeadphoneContext, ensureSlotEntry,
    getSlotAxisPrior, computeWarmStartOffset,
    createFreshAxisBayes, cloneAxisBayes, stepAxisBayes, previewAxisBayesStep,
    robustConjugateUpdateAxis, commitPerceptualSessionLearning, commitProjectedLearning
  } = Canonics.Bayesian;
  const {
    FR_PROFILE_STORAGE_KEY, FR_TARGET_KNOTS, FR_LOG2_GRID, FR_CONFIDENCE_WEIGHTS,
    getFrUnitBasis, resampleLogLinear, getTargetCurveOnGrid,
    smoothVariableLogGaussian, applyBidirectionalSlopeLimiter,
    solveLinearSystem, parseFrText, fitHeadphoneFrTo10Band
  } = Canonics.FRFitting;
  const BUILTIN_TRACKS = Canonics.BUILTIN_TRACKS;
  const buildExportContent = (tab) => Canonics.Export.buildExportContent(tab, state, getActiveStyleMeta);


const state = {
  step: 4,
  hpType: 'none',
  frTargetId: 'harman_ie',
  frProfile: null,
  blindTest: { active: false, bypassSlot: 'B', selectedSlot: 'A', revealed: false, trials: 0, eqWins: 0, sameCount: 0 },
  screening: {
    active: false,
    completed: false,
    qIndex: 0,
    slots: [],
    selectedSlot: 'A',
    answers: [null, null, null],
    profileGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    summaryText: ''
  },
  selectedStyleId: 'balanced',
  baseGains: [...STYLE_PRESETS[0].gains],
  gains: [...STYLE_PRESETS[0].gains],
  round: 0,
  fatigueDismissedRound: 0,
  axisScale: { bass: 1.0, vocal: 1.0, treble: 1.0, comfort: 1.0 }, // Per-axis sensitivity multiplier (no cross-axis pollution)
  lastOptionId: null,
  axisDir: {},       // { bass: +1, ... }
  axisReversals: {}, // { bass: 0, ... }
  axisBayes: createFreshAxisBayes(),
  history: [],       // stack of snapshots for Undo
  isPlaying: false,
  abMode: 'eq',      // 'eq' | 'bypass'
  loudnessMatch: true,
  track: 'pop',
  customAudioUrl: null,
  customAudioName: '',
  exportTab: 'card'
};

// =========================================================================
// 4. WEB AUDIO API ENGINE (Real-Time 10-Band EQ + Synthesized Demo Loops)
// =========================================================================

// Built-in audition excerpts: real recordings (40 s, loudness-matched to
// about -16 LUFS; acoustic keeps peak headroom and uses trimDb instead).


const audio = {
  ctx: null,
  masterGain: null,
  preampGain: null,
  filters: [],
  limiter: null,
  analyser: null,
  rawAnalyser: null,
  rawSilentSink: null,
  rawFreqBuf: null,
  rawTimeBuf: null,
  sourceGain: null,
  currentBuiltin: null,
  pinkNode: null,
  mediaEl: null,
  mediaSrc: null,
  isSeeking: false,
  loadSeq: 0,
  playSeq: 0,
};
  bindStateProvider(() => state);
  setActiveAudioProvider(() => audio);


function initAudioContext() {
  if (audio.ctx) return;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  audio.ctx = new AudioCtx();

  audio.sourceGain = audio.ctx.createGain();
  audio.sourceGain.gain.value = 0.65;

  audio.preampGain = audio.ctx.createGain();
  audio.preampGain.gain.value = 1.0;

  // 10-band peaking cascade
  audio.filters = FREQS.map((f) => {
    const node = audio.ctx.createBiquadFilter();
    node.type = 'peaking';
    node.frequency.value = f;
    node.Q.value = Q_OCTAVE;
    node.gain.value = 0;
    return node;
  });

  // Safety soft limiter
  audio.limiter = audio.ctx.createDynamicsCompressor();
  audio.limiter.threshold.value = -1.5;
  audio.limiter.knee.value = 6;
  audio.limiter.ratio.value = 12;
  audio.limiter.attack.value = 0.003;
  audio.limiter.release.value = 0.1;

  audio.analyser = audio.ctx.createAnalyser();
  audio.analyser.fftSize = 1024;
  audio.analyser.smoothingTimeConstant = 0.82;

  // Pre-EQ, pre-gain, pre-limiter raw analyser tap for local track suitability check
  audio.rawAnalyser = audio.ctx.createAnalyser();
  audio.rawAnalyser.fftSize = 2048;
  audio.rawAnalyser.smoothingTimeConstant = 0.0;
  audio.rawFreqBuf = new Float32Array(audio.rawAnalyser.frequencyBinCount);
  audio.rawTimeBuf = new Float32Array(audio.rawAnalyser.fftSize);
  audio.rawSilentSink = audio.ctx.createGain();
  audio.rawSilentSink.gain.value = 0;
  audio.rawAnalyser.connect(audio.rawSilentSink);
  audio.rawSilentSink.connect(audio.ctx.destination);

  audio.masterGain = audio.ctx.createGain();
  audio.masterGain.gain.value = 0.9;

  // Connect chain: sourceGain -> preampGain -> filters[0..9] -> limiter -> analyser -> masterGain -> destination
  audio.sourceGain.connect(audio.preampGain);
  let prev = audio.preampGain;
  for (const flt of audio.filters) {
    prev.connect(flt);
    prev = flt;
  }
  prev.connect(audio.limiter);
  audio.limiter.connect(audio.analyser);
  audio.analyser.connect(audio.masterGain);
  audio.masterGain.connect(audio.ctx.destination);

  applyAudioParameters();
}

function getActiveStyleMeta(styleId) {
  if (styleId === 'screened' && state.screening.completed) {
    return {
      id: 'screened',
      name: '聽感快篩個人化',
      en: 'Screened Custom',
      gains: [...state.screening.profileGains]
    };
  }
  return STYLE_PRESETS.find((p) => p.id === styleId) || STYLE_PRESETS[0];
}

function computeScreeningAccumulatedGains(upToExclusive) {
  const hp = HP_COMPENSATION[state.hpType] || HP_COMPENSATION.none;
  const acc = [...hp.gains];
  for (let q = 0; q < upToExclusive; q++) {
    const ans = state.screening.answers[q];
    const qDef = SCREENING_QUESTIONS[q];
    if (!qDef || !ans || ans === 'neutral') continue;
    const vec = ans === 'left' ? qDef.left.vector : qDef.right.vector;
    for (let i = 0; i < FREQS.length; i++) {
      acc[i] += vec[i];
    }
  }
  return acc;
}

function computeScreeningSlotGains(qIndex, slot) {
  const base = computeScreeningAccumulatedGains(qIndex);
  const qDef = SCREENING_QUESTIONS[qIndex];
  const map = state.screening.slots[qIndex];
  if (!qDef || !map) {
    return base.map((g) => Math.round(Math.max(-12, Math.min(12, g)) * 10) / 10);
  }
  const side = map[slot];
  const vec = side === 'left' ? qDef.left.vector : qDef.right.vector;
  return base.map((g, i) => Math.round(Math.max(-12, Math.min(12, g + vec[i])) * 10) / 10);
}

function smoothParam(param, value, now, tc = 0.015) {
  if (!param) return;
  try {
    if (typeof param.cancelAndHoldAtTime === 'function') {
      param.cancelAndHoldAtTime(now);
    } else {
      param.cancelScheduledValues(now);
    }
  } catch (_) {
    try { param.cancelScheduledValues(now); } catch (__) {}
  }
  param.setTargetAtTime(value, now, tc);
}

function applyAudioParameters() {
  if (!audio.ctx) return;
  if (audio.ctx.state === 'suspended' && state.isPlaying) {
    audio.ctx.resume().catch(() => {});
  }
  const now = audio.ctx.currentTime;

  // Mode 1: Active 3-Question Blind Quick Screening (strict 0.00 dB equal-loudness A vs B)
  if (state.screening && state.screening.active) {
    const gainsA = computeScreeningSlotGains(state.screening.qIndex, 'A');
    const gainsB = computeScreeningSlotGains(state.screening.qIndex, 'B');
    const metricsA = analyzeEQ(gainsA);
    const metricsB = analyzeEQ(gainsB);
    const trimA = metricsA.loudnessTrimDb;
    const trimB = metricsB.loudnessTrimDb;
    const commonRefDb = Math.min(-4.0, metricsA.safePreampDb - trimA, metricsB.safePreampDb - trimB);
    const isA = state.screening.selectedSlot === 'A';
    const activeGains = isA ? gainsA : gainsB;
    const activePreampDb = commonRefDb + (isA ? trimA : trimB);

    for (let i = 0; i < audio.filters.length; i++) {
      smoothParam(audio.filters[i].gain, activeGains[i], now, 0.015);
    }
    smoothParam(audio.preampGain.gain, Math.pow(10, activePreampDb / 20), now, 0.015);
    return;
  }

  const metrics = analyzeEQ(state.gains);

  // Mode 2: Active Step-2 Blind A/B Test (strict 0.00 dB K-weighted equal-loudness: EQ vs Bypass OR Preset 1 vs Preset 2)
  if (state.blindTest && state.blindTest.active) {
    if (state.blindTest.mode === 'presets' && Array.isArray(state.blindTest.gains1) && Array.isArray(state.blindTest.gains2)) {
      const m1 = analyzeEQ(state.blindTest.gains1);
      const m2 = analyzeEQ(state.blindTest.gains2);
      const commonRefDb = Math.min(-4.0, m1.safePreampDb - m1.loudnessTrimDb, m2.safePreampDb - m2.loudnessTrimDb);
      const useFirst = state.blindTest.selectedSlot === state.blindTest.firstSlot;
      const targetGains = useFirst ? state.blindTest.gains1 : state.blindTest.gains2;
      const targetTrim = useFirst ? m1.loudnessTrimDb : m2.loudnessTrimDb;
      for (let i = 0; i < audio.filters.length; i++) {
        smoothParam(audio.filters[i].gain, targetGains[i], now, 0.015);
      }
      smoothParam(audio.preampGain.gain, Math.pow(10, (commonRefDb + targetTrim) / 20), now, 0.015);
      return;
    }
    const trimDb = metrics.loudnessTrimDb;
    const commonRefDb = Math.min(-4.0, metrics.safePreampDb - trimDb);
    const useBypass = state.blindTest.selectedSlot === state.blindTest.bypassSlot;
    if (useBypass) {
      for (let i = 0; i < audio.filters.length; i++) {
        smoothParam(audio.filters[i].gain, 0, now, 0.015);
      }
      smoothParam(audio.preampGain.gain, Math.pow(10, commonRefDb / 20), now, 0.015);
    } else {
      for (let i = 0; i < audio.filters.length; i++) {
        smoothParam(audio.filters[i].gain, state.gains[i], now, 0.015);
      }
      smoothParam(audio.preampGain.gain, Math.pow(10, (commonRefDb + trimDb) / 20), now, 0.015);
    }
    return;
  }

  // Mode 3: Normal Audition Mode (respects user's loudnessMatch toggle & A/B button)
  const trimDb = state.loudnessMatch ? metrics.loudnessTrimDb : 0;
  // Shared headroom reference guarantees 0.00 dB A/B loudness error AND zero clipping even under extreme boosts
  const commonRefDb = Math.min(-4.0, metrics.safePreampDb - trimDb);

  if (state.abMode === 'bypass') {
    for (let i = 0; i < audio.filters.length; i++) {
      smoothParam(audio.filters[i].gain, 0, now, 0.015);
    }
    smoothParam(audio.preampGain.gain, Math.pow(10, commonRefDb / 20), now, 0.015);
  } else {
    for (let i = 0; i < audio.filters.length; i++) {
      smoothParam(audio.filters[i].gain, state.gains[i], now, 0.015);
    }
    const finalEqDb = commonRefDb + trimDb;
    smoothParam(audio.preampGain.gain, Math.pow(10, finalEqDb / 20), now, 0.015);
  }
}

function stopAllSources() {
  if (audio.pinkNode) {
    try { audio.pinkNode.stop(); audio.pinkNode.disconnect(); } catch (_) {}
    audio.pinkNode = null;
  }
  if (audio.mediaEl) {
    audio.mediaEl.pause();
  }
}

function createPinkNoiseBuffer(ctx, seconds = 12) {
  // Paul Kellet pink-noise filter; 1 s equal-power tail crossfade makes
  // the loop seamless, then RMS is normalised so pink noise matches the
  // -16 LUFS audition excerpts (pink LUFS is about RMS - 0.5 dB).
  const xfSec = 1;
  const len = Math.floor(ctx.sampleRate * seconds);
  const xf = Math.floor(ctx.sampleRate * xfSec);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  const targetRms = 0.168; // about -15.5 dBFS RMS, i.e. about -16 LUFS
  for (let ch = 0; ch < 2; ch++) {
    const raw = new Float32Array(len + xf);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < raw.length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.045;
      b6 = white * 0.115926;
    }
    const out = buf.getChannelData(ch);
    out.set(raw.subarray(0, len));
    for (let i = 0; i < xf; i++) {
      const t = i / xf;
      out[i] = out[i] * Math.sin(t * Math.PI / 2) + raw[len + i] * Math.cos(t * Math.PI / 2);
    }
    let sum = 0;
    for (let i = 0; i < len; i++) sum += out[i] * out[i];
    const scale = targetRms / Math.sqrt(sum / len);
    for (let i = 0; i < len; i++) out[i] *= scale;
  }
  return buf;
}

function ensureMediaElement() {
  if (audio.mediaEl) return audio.mediaEl;
  const el = document.createElement('audio');
  el.loop = true;
  el.preload = 'auto';
  el.playsInline = true;
  el.className = 'hidden';
  document.body.appendChild(el);
  audio.mediaEl = el;
  audio.mediaEl.addEventListener('error', () => {
    const err = audio.mediaEl.error;
    if (!err || err.code === 1) return;
    clearSegmentLoop(false);
    if (state.track === 'custom') {
      const ext = (state.customAudioName.split('.').pop() || '').toUpperCase();
      const mb = state.customAudioSizeMb || '?';
      if (err.code === 3 || err.code === 4) {
        const errMsg = `瀏覽器無法解碼此 ${ext || '音訊'} 檔（${mb} MB，錯誤碼 ${err.code}）：若為 24-bit/Hi-Res 或 ALAC，建議改用標準 MP3/AAC 或 16-bit FLAC`;
        showToast(errMsg);
        trackHealth.status = 'error';
        trackHealth.summaryText = errMsg;
        renderTrackHealthUI();
      } else {
        const errMsg = `本地音檔讀取中斷（錯誤碼 ${err.code}），請重新選取檔案`;
        showToast(errMsg);
        trackHealth.status = 'error';
        trackHealth.summaryText = errMsg;
        renderTrackHealthUI();
      }
    }
  });
  audio.mediaEl.addEventListener('loadedmetadata', syncSeekUI);
  audio.mediaEl.addEventListener('timeupdate', syncSeekUI);
  audio.mediaSrc = audio.ctx.createMediaElementSource(audio.mediaEl);
  audio.mediaSrc.connect(audio.sourceGain);
  if (audio.rawAnalyser) {
    audio.mediaSrc.connect(audio.rawAnalyser);
  }
  return el;
}

function setSourceTrimDb(trimDb) {
  if (!audio.ctx || !audio.sourceGain) return;
  const gain = 0.65 * Math.pow(10, (trimDb || 0) / 20);
  smoothParam(audio.sourceGain.gain, gain, audio.ctx.currentTime, 0.015);
}

function safePlayMedia(el) {
  const seq = ++audio.playSeq;
  const attempt = () => {
    if (seq !== audio.playSeq || !state.isPlaying) return;
    if (audio.ctx && audio.ctx.state === 'suspended') {
      audio.ctx.resume().then(() => applyAudioParameters()).catch(() => {});
    } else {
      applyAudioParameters();
    }
    const p = el.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        if (seq !== audio.playSeq || !state.isPlaying) return;
        const onReady = () => {
          el.removeEventListener('canplay', onReady);
          if (seq === audio.playSeq && state.isPlaying) {
            el.play().catch(() => {});
            applyAudioParameters();
          }
        };
        el.addEventListener('canplay', onReady, { once: true });
      });
    }
  };
  attempt();
}

function startSelectedTrack() {
  initAudioContext();
  if (audio.ctx.state === 'suspended') {
    audio.ctx.resume().then(() => applyAudioParameters()).catch(() => {});
  }
  stopAllSources();
  applyAudioParameters();

  if (state.track === 'pink') {
    setSourceTrimDb(0);
    const src = audio.ctx.createBufferSource();
    src.buffer = createPinkNoiseBuffer(audio.ctx, 12);
    src.loop = true;
    src.connect(audio.sourceGain);
    src.start();
    audio.pinkNode = src;
    return;
  }

  const builtin = BUILTIN_TRACKS[state.track];
  if (builtin) {
    const el = ensureMediaElement();
    setSourceTrimDb(builtin.trimDb);
    if (audio.currentBuiltin !== state.track) {
      const resolvedSrc = (Canonics.DemoTracks && typeof Canonics.DemoTracks.resolveTrackSrc === 'function')
        ? Canonics.DemoTracks.resolveTrackSrc(state.track)
        : (builtin.src || builtin.assetPath || '');
      if (!resolvedSrc) {
        showToast('無法載入內建試聽音軌');
        return;
      }
      el.pause();
      el.src = resolvedSrc;
      el.load();
      audio.currentBuiltin = state.track;
    }
    document.getElementById('custom-audio-title').textContent = builtin.title;
    updateCustomAudioBarVisibility();
    safePlayMedia(el);
    return;
  }

  if (state.track === 'custom' && state.customAudioUrl) {
    const el = ensureMediaElement();
    setSourceTrimDb(0);
    if (audio.currentBuiltin !== 'custom') {
      el.pause();
      el.src = state.customAudioUrl;
      el.load();
      audio.currentBuiltin = 'custom';
    }
    safePlayMedia(el);
  }
}

// =========================================================================
// 5. CORE ITERATIVE ALGORITHM (Style -> Feedback -> Reversal Damping)
// =========================================================================
function closeBlindTestIfActive() {
  if (!state.blindTest || !state.blindTest.active) return;
  state.blindTest.active = false;
  state.blindTest.revealed = false;
  document.getElementById('blind-test-panel').classList.add('hidden');
}

function selectStyle(styleId) {
  if (state.screening.active) {
    closeScreening(false);
  }
  closeBlindTestIfActive();
  const preset = getActiveStyleMeta(styleId);
  const hp = HP_COMPENSATION[state.hpType] || HP_COMPENSATION.none;
  state.selectedStyleId = preset.id;
  const combined = preset.gains.map((g, i) => Math.round(Math.max(-12, Math.min(12, g + hp.gains[i])) * 10) / 10);
  state.baseGains = [...combined];
  state.gains = [...combined];
  state.round = 0;
  state.fatigueDismissedRound = 0;
  state.axisScale = { bass: 1.0, vocal: 1.0, treble: 1.0, comfort: 1.0 };
  state.lastOptionId = null;
  state.axisDir = {};
  state.axisReversals = {};
  state.axisBayes = createFreshAxisBayes();
  state.history = [];
  if (Canonics.Bayesian.getPersonalPriorState().enabled && Canonics.Bayesian.getPersonalPriorState().warmStart) {
    const ctxW = getActiveHeadphoneContext();
    if (!ctxW.isSpeaker) {
      PP_AXES.forEach((ax) => {
        const infoW = getSlotAxisPrior(ctxW.key, ax);
        const x0W = computeWarmStartOffset(infoW);
        if (Math.abs(x0W) >= 0.15) {
          const vecW = ORTHO_AXIS_VECTORS[ax];
          for (let j = 0; j < 10; j++) {
            state.gains[j] = Number(Math.max(-12, Math.min(12, state.gains[j] + x0W * vecW[j])).toFixed(2));
          }
          if (state.axisBayes[ax]) { state.axisBayes[ax].x = x0W; state.axisBayes[ax].eqX = x0W; }
        }
      });
    }
  }
  if (state.abMode === 'bypass') {
    setAbMode('eq');
  } else {
    applyAudioParameters();
  }
  renderAll();
  if (typeof scheduleSaveLastActiveEq === 'function') scheduleSaveLastActiveEq(true);
  showToast(`已載入「${preset.name}」初始建議 EQ`);
}

function applyFeedback(optionId) {
  const opt = FEEDBACK_OPTIONS.find((o) => o.id === optionId);
  if (!opt) return;

  // Save snapshot for Undo (including exact Bayesian posterior)
  state.history.push({
    gains: [...state.gains],
    round: state.round,
    axisScale: { ...state.axisScale },
    lastOptionId: state.lastOptionId,
    axisDir: { ...state.axisDir },
    axisReversals: { ...state.axisReversals },
    axisBayes: cloneAxisBayes(state.axisBayes),
    label: opt.label,
    axisName: opt.axisName,
    eta: 1.0,
    reversed: false
  });

  let reversed = false;
  if (state.axisDir[opt.axis] !== undefined && state.axisDir[opt.axis] !== opt.dir) {
    state.axisReversals[opt.axis] = (state.axisReversals[opt.axis] || 0) + 1;
    reversed = true;
  }
  state.axisDir[opt.axis] = opt.dir;
  state.lastOptionId = opt.id;

  const bayesStep = stepAxisBayes(opt.axis, opt.dir);
  const axisMult = state.axisScale[opt.axis] || 1.0;
  const eta = Math.min(2.0, bayesStep * axisMult);
  if (state.axisBayes && state.axisBayes[opt.axis]) {
    state.axisBayes[opt.axis].eqX = Math.max(-7.5, Math.min(7.5, (state.axisBayes[opt.axis].eqX || 0) + opt.dir * eta));
  }

  // Update history entry metadata for display
  state.history[state.history.length - 1].eta = eta;
  state.history[state.history.length - 1].reversed = reversed;

  state.gains = state.gains.map((g, idx) => {
    const updated = g + eta * opt.vector[idx];
    return Math.round(Math.max(-12, Math.min(12, updated)) * 10) / 10;
  });
  state.round += 1;

  closeBlindTestIfActive();
  // Auto-switch back to EQ mode (updating button highlights too) if user was in bypass
  if (state.abMode === 'bypass') {
    setAbMode('eq');
  } else {
    applyAudioParameters();
  }
  renderAll();
  if (typeof scheduleSaveLastActiveEq === 'function') scheduleSaveLastActiveEq(true);

  if (reversed) {
    showToast(`偵測到「${opt.axisName}」方向反轉，步長自動縮小至 ${Math.round(eta * 100)}% 精修`);
  } else {
    showToast(`已依「${opt.label}」更新第 ${state.round} 輪建議 EQ`);
  }
}

function boostDifference() {
  const MAX_SCALE = 2.25;
  const MULTIPLIER = 1.5;
  const lastOpt = state.lastOptionId ? FEEDBACK_OPTIONS.find((o) => o.id === state.lastOptionId) : null;

  if (lastOpt) {
    const axis = lastOpt.axis;
    const prevScale = state.axisScale[axis] || 1.0;
    if (prevScale >= MAX_SCALE - 0.01) {
      showToast(`「${lastOpt.axisName}」軸已達安全靈敏度上限 ${MAX_SCALE.toFixed(2)}×，請改試反向回饋或手動拖動滑桿`);
      return;
    }
    const nextScale = Math.min(MAX_SCALE, Math.round(prevScale * MULTIPLIER * 100) / 100);
    const revCount = state.axisReversals[axis] || 0;
    // Exact incremental delta: only add (nextScale - prevScale) * damping * vector
    const deltaEta = Math.pow(DAMPING_GAMMA, revCount) * (nextScale - prevScale);
    const candidateGains = state.gains.map((g, idx) => {
      const updated = g + deltaEta * lastOpt.vector[idx];
      return Math.round(Math.max(-12, Math.min(12, updated)) * 10) / 10;
    });

    // Saturation guard: abort if all bands are pinned at ±12 dB
    const maxDelta = candidateGains.reduce((m, g, idx) => Math.max(m, Math.abs(g - state.gains[idx])), 0);
    if (maxDelta < 0.05) {
      showToast('相關頻段已達 ±12 dB 安全上限，無法再加大差異');
      return;
    }

    state.history.push({
      gains: [...state.gains],
      round: state.round,
      axisScale: { ...state.axisScale },
      lastOptionId: state.lastOptionId,
      axisDir: { ...state.axisDir },
      axisReversals: { ...state.axisReversals },
      axisBayes: cloneAxisBayes(state.axisBayes),
      label: `加大「${lastOpt.axisName}」差異 (+50%)`,
      axisName: lastOpt.axisName,
      eta: nextScale,
      reversed: false
    });

    state.axisScale[axis] = nextScale;
    state.gains = candidateGains;
    state.round += 1;
    closeBlindTestIfActive();
    if (state.abMode === 'bypass') setAbMode('eq');
    else applyAudioParameters();
    renderAll();
    showToast(`已精準放大「${lastOpt.axisName}」至 ${nextScale.toFixed(2)}×（其他軸不受影響）`);
    return;
  }

  // No prior feedback yet (or reset by manual slider): amplify current non-flat style curve by 1.5x
  const isFlat = state.gains.every((g) => Math.abs(g) < 0.05);
  if (isFlat) {
    showToast('目前為全平基準曲線，請先點選任一聽感方向再使用加大差異');
    return;
  }
  const candidateGains = state.gains.map((g) => Math.round(Math.max(-12, Math.min(12, g * MULTIPLIER)) * 10) / 10);
  const maxDelta = candidateGains.reduce((m, g, idx) => Math.max(m, Math.abs(g - state.gains[idx])), 0);
  if (maxDelta < 0.05) {
    showToast('目前曲線頻段已達 ±12 dB 安全上限，無法再放大');
    return;
  }

  state.history.push({
    gains: [...state.gains],
    round: state.round,
    axisScale: { ...state.axisScale },
    lastOptionId: state.lastOptionId,
    axisDir: { ...state.axisDir },
    axisReversals: { ...state.axisReversals },
    label: '放大初始風格曲線 (+50%)',
    axisName: '起始曲線',
    eta: MULTIPLIER,
    reversed: false
  });

  state.gains = candidateGains;
  state.round += 1;
  closeBlindTestIfActive();
  if (state.abMode === 'bypass') setAbMode('eq');
  else applyAudioParameters();
  renderAll();
  showToast('已將目前曲線幅度精準放大至 1.50×');
}

function undoLastStep() {
  if (state.history.length === 0) return;
  const prev = state.history.pop();
  state.gains = [...prev.gains];
  state.round = prev.round;
  state.axisScale = prev.axisScale ? { ...prev.axisScale } : { bass: 1.0, vocal: 1.0, treble: 1.0, comfort: 1.0 };
  state.lastOptionId = prev.lastOptionId !== undefined ? prev.lastOptionId : null;
  state.axisDir = { ...prev.axisDir };
  state.axisReversals = { ...prev.axisReversals };
  if (prev.axisBayes) state.axisBayes = cloneAxisBayes(prev.axisBayes);
  if (state.fatigueDismissedRound > state.round) {
    state.fatigueDismissedRound = 0;
  }
  closeBlindTestIfActive();
  if (state.abMode === 'bypass') {
    setAbMode('eq');
  } else {
    applyAudioParameters();
  }
  renderAll();
  if (typeof scheduleSaveLastActiveEq === 'function') scheduleSaveLastActiveEq(true);
  showToast('已撤銷上一步調整');
}

// =========================================================================
// 6. CANVAS PLOTTER & ANALYZER (delegated to js/canvas-plotter.js)
// =========================================================================
const canvasPlotter = Canonics.CanvasPlotter.create({
  state,
  audio,
  formatTime: (sec) => formatTime(sec),
  showToast: (msg) => showToast(msg),
});
const {
  resizeCanvas, drawPlot,
  trackHealth, resetTrackHealth, renderTrackHealthUI,
  segmentLoop, computeQuick15sRange, computeCustomABRange,
  renderSegmentLoopUI, clearSegmentLoop, startRenderLoop
} = canvasPlotter;

// =========================================================================
// 8. UI RENDERING
// =========================================================================
function showToast(msg) {
  const el = document.getElementById('toast');
  document.getElementById('toast-msg').textContent = msg;
  el.classList.remove('hidden');
  el.classList.add('flex');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => {
    el.classList.add('hidden');
    el.classList.remove('flex');
  }, 2400);
}

function switchStep(stepNum) {
  if (stepNum !== 1 && state.screening.active) {
    closeScreening(false);
  }
  if (stepNum !== 2 && state.blindTest.active) {
    state.blindTest.active = false;
    state.blindTest.revealed = false;
    document.getElementById('blind-test-panel').classList.add('hidden');
    applyAudioParameters();
  }
  if (state.step === 2 && stepNum === 3) {
    commitPerceptualSessionLearning(false);
  }
  state.step = stepNum;
  [1, 2, 3, 4].forEach((n) => {
    const view = document.getElementById(`view-step-${n}`);
    const nav = document.getElementById(`nav-step-${n}`);
    if (n === stepNum) {
      if (view) view.classList.remove('hidden');
      if (nav && n !== 4) {
        nav.className = 'step-nav-btn rounded-full py-1.5 text-xs font-semibold text-center transition-colors bg-rose-500 text-white shadow-sm shadow-rose-500/30';
      }
    } else {
      if (view) view.classList.add('hidden');
      if (nav && n !== 4) {
        nav.className = 'step-nav-btn rounded-full py-1.5 text-xs font-medium text-center transition-colors text-zinc-400 hover:text-white';
      }
    }
  });
  if (stepNum === 3) { renderExportView(); refreshGlobalEqUI(); }
  const tHeader = document.getElementById('tuner-header');
  const tStrip = document.getElementById('tuner-monitor-strip');
  if (tHeader) tHeader.classList.toggle('hidden', stepNum === 4);
  if (tStrip) tStrip.classList.toggle('hidden', stepNum === 4);
  if (stepNum === 4) {
    syncEqToLocalPlayer();
    window.onLocalPlaylistLoaded();
    window.refreshLocalPlayerUI();
  } else {
    resizeCanvas();
    drawPlot();
    requestAnimationFrame(() => { resizeCanvas(); drawPlot(); });
  }
}

function renderStyleGrid() {
  const container = document.getElementById('style-grid');
  container.innerHTML = STYLE_PRESETS.map((p) => {
    const active = p.id === state.selectedStyleId;
    return `
      <button type="button" data-style-id="${p.id}" class="style-card text-left rounded-2xl p-4 transition border ${
        active
          ? 'bg-rose-500/15 border-rose-400 shadow-lg shadow-rose-500/10'
          : 'bg-[#141418]/90 border-white/10 hover:border-zinc-700'
      }">
        <div class="flex items-center justify-between gap-2">
          <div>
            <div class="text-sm font-semibold text-white">${p.name}</div>
            <div class="text-[11px] text-zinc-400">${p.en}</div>
          </div>
          <span class="rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
            active ? 'bg-rose-400/20 text-rose-200' : 'bg-zinc-900 text-zinc-300'
          }">${p.tag}</span>
        </div>
        <p class="mt-2.5 text-xs text-zinc-300 leading-relaxed">${p.desc}</p>
      </button>
    `;
  }).join('');

  container.querySelectorAll('.style-card').forEach((btn) => {
    btn.addEventListener('click', () => selectStyle(btn.dataset.styleId));
  });
}

function renderFeedbackGrid() {
  const container = document.getElementById('feedback-grid');
  container.innerHTML = FEEDBACK_OPTIONS.map((opt) => {
    const previewStep = previewAxisBayesStep(opt.axis, opt.dir);
    const etaPct = Math.round(Math.min(2.0, previewStep * (state.axisScale[opt.axis] || 1.0)) * 100);
    return `
      <button type="button" data-feedback-id="${opt.id}" class="fb-btn group text-left rounded-xl bg-[#141418]/90 hover:bg-[#1c1c22]/90 border border-white/10 hover:border-rose-500/50 p-3.5 transition active:scale-[0.99]">
        <div class="flex items-center justify-between gap-2">
          <span class="text-sm font-medium text-white group-hover:text-rose-200 transition">${opt.label}</span>
          <span class="shrink-0 rounded-md bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400">步長 ${etaPct}%</span>
        </div>
        <div class="mt-1 text-xs text-zinc-400">${opt.hint}</div>
      </button>
    `;
  }).join('');

  container.querySelectorAll('.fb-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyFeedback(btn.dataset.feedbackId));
  });
}

let editingBandIdx = -1;

function createUndoSnapshot(label, axisName, eta, manual) {
  return {
    gains: [...state.gains],
    round: state.round,
    axisScale: { ...state.axisScale },
    lastOptionId: state.lastOptionId,
    axisDir: { ...state.axisDir },
    axisReversals: { ...state.axisReversals },
    axisBayes: cloneAxisBayes(state.axisBayes),
    label: label,
    axisName: axisName,
    eta: eta === undefined ? 1.0 : eta,
    reversed: false,
    manual: !!manual
  };
}

function pushUndoSnapshot(snap) {
  state.history.push(snap);
  if (state.history.length > 60) {
    state.history.shift();
  }
}

function fmtDb(v) {
  return (v > 0 ? '+' : '') + Number(v).toFixed(1) + ' dB';
}

function applySingleBandGain(idx, rawVal, recordHistory = true) {
  const oldVal = state.gains[idx];
  const v = Math.round(Math.max(-12, Math.min(12, Number(rawVal) || 0)) * 10) / 10;
  if (recordHistory && Math.abs(v - oldVal) >= 0.05) {
    pushUndoSnapshot(
      createUndoSnapshot(`輸入 ${FREQ_LABELS[idx]}（${fmtDb(oldVal)} → ${fmtDb(v)}）`, '精準輸入', 1.0, true)
    );
  }
  state.gains[idx] = v;
  state.lastOptionId = null;
  closeBlindTestIfActive();
  updateSingleFaderVisual(idx, v);
  if (state.abMode === 'bypass') {
    setAbMode('eq');
  } else {
    applyAudioParameters();
    drawPlot();
  }
  renderTelemetry();
  if (recordHistory) renderHistoryAndAxes();
  if (typeof syncEqToLocalPlayer === 'function') syncEqToLocalPlayer();
  if (typeof scheduleSaveLastActiveEq === 'function') scheduleSaveLastActiveEq(false);
}

function updateSingleFaderVisual(idx, v) {
  const pct = ((v + 12) / 24) * 100;
  const label = document.getElementById(`slider-val-${idx}`);
  const fill = document.getElementById(`vfader-fill-${idx}`);
  const thumb = document.getElementById(`vfader-thumb-${idx}`);
  if (label) {
    label.textContent = (v > 0 ? '+' : '') + v.toFixed(1);
    label.className = `band-val-btn w-full rounded-md py-0.5 text-center font-mono text-[10px] font-semibold transition hover:bg-white/10 active:scale-95 ${
      v > 0 ? 'text-rose-300' : v < 0 ? 'text-amber-300' : 'text-zinc-400'
    }`;
  }
  if (fill) fill.style.height = `${pct}%`;
  if (thumb) thumb.style.bottom = `${pct}%`;
}

function openBandNumericModal(idx) {
  editingBandIdx = idx;
  const modal = document.getElementById('band-input-modal');
  const title = document.getElementById('band-modal-title');
  const inp = document.getElementById('band-num-input');
  if (!modal || !inp) return;
  if (title) title.textContent = `調整 ${FREQ_LABELS[idx]} 增益`;
  inp.value = state.gains[idx].toFixed(1);
  modal.classList.remove('hidden');
  setTimeout(() => { inp.focus(); inp.select(); }, 30);
}

function closeBandNumericModal() {
  editingBandIdx = -1;
  const modal = document.getElementById('band-input-modal');
  if (modal) modal.classList.add('hidden');
}

function renderSliders() {
  const container = document.getElementById('sliders-grid');
  const shortLabels = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
  container.innerHTML = FREQS.map((f, idx) => {
    const val = state.gains[idx];
    const pct = ((val + 12) / 24) * 100;
    const sign = val > 0 ? '+' : '';
    return `
      <div class="flex flex-col items-center gap-1.5 min-w-0">
        <button type="button" id="slider-val-${idx}" data-band-idx="${idx}" title="點擊輸入精準 dB 數值"
          class="band-val-btn w-full rounded-md py-0.5 text-center font-mono text-[10px] font-semibold transition hover:bg-white/10 active:scale-95 ${
            val > 0 ? 'text-rose-300' : val < 0 ? 'text-amber-300' : 'text-zinc-400'
          }">${sign}${val.toFixed(1)}</button>
        <div class="vfader-rail" data-band-idx="${idx}" role="slider" aria-label="${FREQ_LABELS[idx]} 增益" aria-valuemin="-12" aria-valuemax="12" aria-valuenow="${val}">
          <div class="vfader-track">
            <div class="vfader-zero-tick"></div>
            <div id="vfader-fill-${idx}" class="vfader-fill" style="height:${pct}%;"></div>
            <div id="vfader-thumb-${idx}" class="vfader-thumb" style="bottom:${pct}%;"></div>
          </div>
        </div>
        <span class="text-[10px] font-mono text-zinc-400">${shortLabels[idx]}</span>
      </div>
    `;
  }).join('');

  // Tap-to-edit numeric value buttons
  container.querySelectorAll('.band-val-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      openBandNumericModal(Number(btn.dataset.bandIdx));
    });
  });

  // Smooth touch & mouse vertical fader drag (1 undo entry per drag gesture)
  container.querySelectorAll('.vfader-rail').forEach((rail) => {
    const idx = Number(rail.dataset.bandIdx);
    let dragging = false;
    let dragStartSnap = null;
    let dragStartVal = 0;
    const updateFromClientY = (clientY) => {
      const rect = rail.getBoundingClientRect();
      if (rect.height <= 0) return;
      const ratio = Math.max(0, Math.min(1, (rect.bottom - clientY) / rect.height));
      const db = Math.round((-12 + ratio * 24) * 10) / 10;
      applySingleBandGain(idx, db, false);
    };
    rail.addEventListener('pointerdown', (e) => {
      dragging = true;
      dragStartVal = state.gains[idx];
      dragStartSnap = createUndoSnapshot(`調整 ${FREQ_LABELS[idx]}`, '手動推桿', 1.0, true);
      try { rail.setPointerCapture(e.pointerId); } catch (_) {}
      updateFromClientY(e.clientY);
    });
    rail.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      updateFromClientY(e.clientY);
    });
    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      try { rail.releasePointerCapture(e.pointerId); } catch (_) {}
      const endVal = state.gains[idx];
      if (dragStartSnap && Math.abs(endVal - dragStartVal) >= 0.05) {
        dragStartSnap.label = `調整 ${FREQ_LABELS[idx]}（${fmtDb(dragStartVal)} → ${fmtDb(endVal)}）`;
        pushUndoSnapshot(dragStartSnap);
        renderHistoryAndAxes();
        if (typeof scheduleSaveLastActiveEq === 'function') scheduleSaveLastActiveEq(true);
      }
      dragStartSnap = null;
    };
    rail.addEventListener('pointerup', endDrag);
    rail.addEventListener('pointercancel', endDrag);
  });
}

function renderHistoryAndAxes() {
  const list = document.getElementById('history-list');
  const totalReversals = Object.values(state.axisReversals).reduce((a, b) => a + b, 0);
  document.getElementById('badge-reversals').textContent = `反轉精修：${totalReversals} 次`;
  document.getElementById('btn-undo').disabled = state.history.length === 0;

  if (state.history.length === 0) {
    list.innerHTML = `<div class="rounded-lg bg-[#141418]/85 border border-white/10 p-2.5 text-zinc-400">點擊左側任一感覺選項後，這裡會記錄每輪的阻尼步長與調整方向。</div>`;
    document.getElementById('damping-status').textContent = '尚未開始迭代：所有聽感軸步長為初始 100%。';
  } else {
    list.innerHTML = [...state.history].reverse().map((item, idx) => {
      const roundNo = state.history.length - idx;
      return `
        <div class="rounded-lg bg-[#141418]/90 border border-white/10 px-3 py-2 flex items-center justify-between gap-2">
          <div>
            <div class="text-zinc-100 font-medium">#${roundNo} ${escapeHtml(item.label)}</div>
            <div class="text-[11px] text-zinc-400">${item.manual ? `類型：${escapeHtml(item.axisName)}` : `軸向：${escapeHtml(item.axisName)} · 步長 ${Math.round(item.eta * 100)}%`}</div>
          </div>
          ${item.reversed ? '<span class="shrink-0 rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] text-amber-300">反轉縮步</span>' : ''}
        </div>
      `;
    }).join('');
    const last = state.history[state.history.length - 1];
    document.getElementById('damping-status').textContent = `已完成 ${state.round} 輪回饋，最近一次「${last.axisName}」步長為 ${Math.round(last.eta * 100)}%。`;
  }

  const scaleHint = document.getElementById('scale-hint-text');
  const boostBtn = document.getElementById('btn-boost-diff');
  if (scaleHint && boostBtn) {
    const lastOpt = state.lastOptionId ? FEEDBACK_OPTIONS.find((o) => o.id === state.lastOptionId) : null;
    if (lastOpt) {
      const curScale = state.axisScale[lastOpt.axis] || 1.0;
      if (curScale >= 2.24) {
        scaleHint.textContent = `「${lastOpt.axisName}」軸已達安全上限 ${curScale.toFixed(2)}×（其他軸維持獨立倍率）。`;
        boostBtn.textContent = `已達「${lastOpt.axisName}」上限`;
        boostBtn.disabled = true;
        boostBtn.classList.add('opacity-50', 'cursor-not-allowed');
      } else {
        scaleHint.textContent = `僅放大「${lastOpt.axisName}」軸（目前 ${curScale.toFixed(2)}×），不影響其他頻段。`;
        boostBtn.textContent = '聽不出分別，加大差異 (+50%)';
        boostBtn.disabled = false;
        boostBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      }
    } else {
      scaleHint.textContent = '可放大目前非平直曲線 (+50%)；點選回饋後則僅針對該軸向放大。';
      boostBtn.textContent = '聽不出分別，加大差異 (+50%)';
      boostBtn.disabled = false;
      boostBtn.classList.remove('opacity-50', 'cursor-not-allowed');
    }
  }

  // Axis convergence meters
  const meters = document.getElementById('axis-meters');
  meters.innerHTML = Object.entries(AXIS_META).map(([key, name]) => {
    const avgStep = 0.5 * (previewAxisBayesStep(key, 1) + previewAxisBayesStep(key, -1));
    const pct = Math.max(10, Math.min(100, Math.round((avgStep / 1.65) * 100)));
    return `
      <div class="rounded-lg bg-[#141418]/85 border border-white/10 p-2">
        <div class="flex justify-between text-zinc-300">
          <span>${name}</span>
          <span class="font-mono text-rose-300">${pct}%</span>
        </div>
        <div class="mt-1.5 h-1.5 w-full rounded-full bg-zinc-900 overflow-hidden">
          <div class="h-full rounded-full bg-rose-400 transition-all" style="width:${pct}%"></div>
        </div>
      </div>
    `;
  }).join('');

  // Anti-fatigue reminder every 3 rounds (auto-dismisses once user switches to Bypass)
  const fatigueBanner = document.getElementById('fatigue-banner');
  if (state.round > 0 && state.round % 3 === 0 && state.fatigueDismissedRound !== state.round) {
    document.getElementById('fatigue-round-num').textContent = String(state.round);
    fatigueBanner.classList.remove('hidden');
  } else {
    fatigueBanner.classList.add('hidden');
  }
}

function renderTelemetry() {
  const metrics = analyzeEQ(state.gains);
  if (typeof syncEqToLocalPlayer === 'function') syncEqToLocalPlayer();
  if (typeof scheduleSaveLastActiveEq === 'function') scheduleSaveLastActiveEq(false);
  const preset = getActiveStyleMeta(state.selectedStyleId);
  const isBlindMask = (state.screening && state.screening.active) || (state.blindTest && state.blindTest.active && !state.blindTest.revealed);

  document.getElementById('kpi-style').textContent = state.screening && state.screening.active
    ? `聽感快篩 (${state.screening.qIndex + 1}/3)`
    : preset.name;
  document.getElementById('kpi-round').textContent = state.screening && state.screening.active
    ? '盲選驗光中'
    : `第 ${state.round} 輪`;

  const peakEl = document.getElementById('kpi-peak');
  const preampEl = document.getElementById('kpi-preamp');
  const loudEl = document.getElementById('kpi-loudness');

  if (isBlindMask) {
    peakEl.textContent = '盲選隱藏中';
    peakEl.className = 'mt-0.5 text-sm font-semibold text-rose-300';
    preampEl.textContent = '自動防削波中';
    loudEl.textContent = '0.00 dB（強制等響度）';
    loudEl.className = 'mt-0.5 text-sm font-semibold text-emerald-300';
    return;
  }

  peakEl.textContent = (metrics.maxPeak >= 0 ? '+' : '') + metrics.maxPeak.toFixed(2) + ' dB';
  peakEl.className = `mt-0.5 text-sm font-semibold ${metrics.maxPeak > 0.1 ? 'text-rose-300' : 'text-slate-100'}`;

  preampEl.textContent = `${metrics.safePreampDb.toFixed(2)} dB`;

  if (state.loudnessMatch) {
    loudEl.textContent = '0.00 dB（已等響度補償）';
    loudEl.className = 'mt-0.5 text-sm font-semibold text-emerald-300';
  } else {
    const raw = metrics.rawLoudnessShiftDb;
    loudEl.textContent = `${raw >= 0 ? '+' : ''}${raw.toFixed(2)} dB（未補償）`;
    loudEl.className = `mt-0.5 text-sm font-semibold ${Math.abs(raw) > 0.6 ? 'text-amber-300' : 'text-zinc-100'}`;
  }
}

function renderExportView() {
  const metrics = analyzeEQ(state.gains);
  document.getElementById('card-preamp-badge').textContent = `建議 Preamp: ${metrics.safePreampDb.toFixed(1)} dB`;

  // 10-band visual card
  document.getElementById('export-10band-table').innerHTML = FREQS.map((f, i) => {
    const v = state.gains[i];
    return `
      <div class="rounded-lg bg-black border border-white/10 py-2 px-1">
        <div class="text-[10px] text-zinc-400">${FREQ_LABELS[i]}</div>
        <div class="mt-0.5 text-xs font-mono font-semibold ${v > 0 ? 'text-rose-300' : v < 0 ? 'text-amber-300' : 'text-zinc-300'}">${v > 0 ? '+' : ''}${v.toFixed(1)}</div>
      </div>
    `;
  }).join('');

  // 5-band simplified mapping (60, 230, 910, 3600, 14000 Hz sampled from true cascaded curve)
  const fiveFreqs = [60, 230, 910, 3600, 14000];
  const fiveLabels = ['60Hz', '230Hz', '910Hz', '3.6kHz', '14kHz'];
  const fiveVals = computeCascadeCurve(state.gains, fiveFreqs);
  document.getElementById('export-5band-table').innerHTML = fiveFreqs.map((_, i) => {
    const v = Math.round(fiveVals[i] * 10) / 10;
    return `
      <div class="rounded-lg bg-black border border-white/10 py-2 px-1">
        <div class="text-[10px] text-zinc-400">${fiveLabels[i]}</div>
        <div class="mt-0.5 text-xs font-mono font-semibold ${v > 0 ? 'text-emerald-300' : v < 0 ? 'text-amber-300' : 'text-zinc-300'}">${v > 0 ? '+' : ''}${v.toFixed(1)}</div>
      </div>
    `;
  }).join('');

  // Tab visibility
  const cardPanel = document.getElementById('export-panel-card');
  const textPanel = document.getElementById('export-panel-text');
  if (state.exportTab === 'card') {
    cardPanel.classList.remove('hidden');
    textPanel.classList.add('hidden');
  } else {
    cardPanel.classList.add('hidden');
    textPanel.classList.remove('hidden');
    const data = buildExportContent(state.exportTab);
    document.getElementById('export-text-desc').textContent = data.desc;
    document.getElementById('export-code-box').textContent = data.content;
  }
}

function renderScreeningStatus() {
  const entryDesc = document.getElementById('screening-entry-desc');
  const openBtn = document.getElementById('btn-open-screening');
  const useBtn = document.getElementById('btn-use-screened');
  const clearBtn = document.getElementById('btn-clear-screened');
  const appliedBanner = document.getElementById('screening-applied-banner');
  const appliedText = document.getElementById('screening-applied-text');

  if (state.screening.completed) {
    entryDesc.textContent = `已完成快篩（${state.screening.summaryText}）。你可以直接進入微調，或隨時重新測試與清除。`;
    openBtn.textContent = '重新進行快篩';
    useBtn.classList.remove('hidden');
    if (clearBtn) clearBtn.classList.remove('hidden');
  } else {
    entryDesc.textContent = '像配眼鏡驗光一樣，用真實音樂做 3 題等響度 A/B 盲選（低頻、人聲、高頻，每題皆可選「聽不出分別」），自動合成你的個人化初始 EQ。';
    openBtn.textContent = '開始 30 秒聽感快篩';
    useBtn.classList.add('hidden');
    if (clearBtn) clearBtn.classList.add('hidden');
  }

  if (state.screening.completed && state.selectedStyleId === 'screened') {
    appliedText.textContent = state.screening.summaryText;
    appliedBanner.classList.remove('hidden');
  } else {
    appliedBanner.classList.add('hidden');
  }
}

function renderAll() {
  renderStyleGrid();
  renderScreeningStatus();
  if (typeof renderPersonalPriorPanel === 'function') renderPersonalPriorPanel();
  renderFeedbackGrid();
  renderSliders();
  renderHistoryAndAxes();
  renderTelemetry();
  if (state.step === 3) renderExportView();
  drawPlot();
}

// =========================================================================
// 9. EVENT BINDINGS
// =========================================================================
document.getElementById('nav-step-1').addEventListener('click', () => switchStep(1));
document.getElementById('nav-step-2').addEventListener('click', () => switchStep(2));
document.getElementById('nav-step-3').addEventListener('click', () => switchStep(3));
document.getElementById('nav-step-4').addEventListener('click', () => switchStep(4));
document.getElementById('btn-goto-step-2').addEventListener('click', () => switchStep(2));
document.getElementById('btn-satisfied').addEventListener('click', () => switchStep(3));
document.getElementById('btn-back-to-tune').addEventListener('click', () => switchStep(2));
document.getElementById('btn-undo').addEventListener('click', undoLastStep);
document.getElementById('btn-boost-diff').addEventListener('click', boostDifference);
document.getElementById('btn-reset-style').addEventListener('click', () => selectStyle(state.selectedStyleId));

function setPlayingState(shouldPlay) {
  if (state.isPlaying === shouldPlay) return;
  state.isPlaying = shouldPlay;
  Bridge.eq.setInAppAuditionPlaying(shouldPlay);
  const iconPlay = document.getElementById('icon-play');
  const iconPause = document.getElementById('icon-pause');
  const label = document.getElementById('play-label');
  const statusText = document.getElementById('status-text');

  if (state.isPlaying) {
    iconPlay.classList.add('hidden');
    iconPause.classList.remove('hidden');
    label.textContent = '暫停試聽';
    statusText.textContent = 'Web Audio 10段濾波即時運作中';
    startSelectedTrack();
    startRenderLoop();
  } else {
    iconPlay.classList.remove('hidden');
    iconPause.classList.add('hidden');
    label.textContent = '開始試聽';
    statusText.textContent = '已暫停試聽';
    trackHealth.lastTs = 0;
    stopAllSources();
    drawPlot();
  }
}

// Play / Pause Toggle
document.getElementById('btn-play-toggle').addEventListener('click', () => {
  setPlayingState(!state.isPlaying);
});

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const sVal = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(sVal).padStart(2, '0')}`;
}

function updateCustomAudioBarVisibility() {
  const bar = document.getElementById('custom-audio-bar');
  if (BUILTIN_TRACKS[state.track] || (state.track === 'custom' && state.customAudioUrl)) {
    bar.classList.remove('hidden');
  } else {
    bar.classList.add('hidden');
  }
  renderTrackHealthUI();
}

function syncSeekUI() {
  if (!audio.mediaEl || audio.isSeeking) return;
  const dur = audio.mediaEl.duration;
  const cur = audio.mediaEl.currentTime || 0;
  document.getElementById('audio-time-current').textContent = formatTime(cur);
  if (Number.isFinite(dur) && dur > 0) {
    document.getElementById('audio-time-duration').textContent = formatTime(dur);
    document.getElementById('input-seek').value = String(Math.round((cur / dur) * 1000));
  } else {
    document.getElementById('audio-time-duration').textContent = '00:00';
    document.getElementById('input-seek').value = '0';
  }
}

const seekInput = document.getElementById('input-seek');
seekInput.addEventListener('pointerdown', () => { audio.isSeeking = true; });
seekInput.addEventListener('pointerup', () => { audio.isSeeking = false; });
seekInput.addEventListener('input', (e) => {
  if (!audio.mediaEl || !Number.isFinite(audio.mediaEl.duration) || audio.mediaEl.duration <= 0) return;
  const ratio = Number(e.target.value) / 1000;
  const targetSec = ratio * audio.mediaEl.duration;
  document.getElementById('audio-time-current').textContent = formatTime(targetSec);
  audio.mediaEl.currentTime = targetSec;
});
function checkManualSeekOutsideLoop(targetSec) {
  if (segmentLoop.mode === 'active' && (targetSec < segmentLoop.start - 0.5 || targetSec > segmentLoop.end + 0.5)) {
    clearSegmentLoop(false);
    showToast('已手動跳離循環區間，自動解除段落循環');
  }
}

seekInput.addEventListener('change', () => {
  audio.isSeeking = false;
  syncSeekUI();
  if (audio.mediaEl && Number.isFinite(audio.mediaEl.currentTime)) {
    checkManualSeekOutsideLoop(audio.mediaEl.currentTime);
  }
  if (state.track === 'custom') {
    resetTrackHealth('已跳轉播放位置，正在重新偵測此段落的頻段與動態…');
  }
});

function jumpAudioBy(deltaSec) {
  if (!audio.mediaEl || !Number.isFinite(audio.mediaEl.duration) || audio.mediaEl.duration <= 0) return;
  const target = Math.max(0, Math.min(audio.mediaEl.duration - 0.1, (audio.mediaEl.currentTime || 0) + deltaSec));
  audio.mediaEl.currentTime = target;
  syncSeekUI();
  checkManualSeekOutsideLoop(target);
  if (state.track === 'custom') {
    resetTrackHealth('已跳轉播放位置，正在重新偵測此段落的頻段與動態…');
  }
}
document.getElementById('btn-seek-back').addEventListener('click', () => jumpAudioBy(-10));
document.getElementById('btn-seek-fwd').addEventListener('click', () => jumpAudioBy(10));
document.getElementById('btn-loop-15s').addEventListener('click', () => {
  if (segmentLoop.mode === 'active') {
    clearSegmentLoop(true);
    return;
  }
  if (!audio.mediaEl || audio.currentBuiltin !== state.track || !Number.isFinite(audio.mediaEl.duration) || audio.mediaEl.duration < 2.5) {
    if (!state.isPlaying) setPlayingState(true);
    showToast('正在載入目前曲目，請於開始播放後再點擊「鎖定 15s」');
    return;
  }
  const range = computeQuick15sRange(audio.mediaEl.currentTime || 0, audio.mediaEl.duration);
  if (!range) {
    showToast('曲目過短，無法建立循環區間');
    return;
  }
  segmentLoop.mode = 'active';
  segmentLoop.start = range.start;
  segmentLoop.end = range.end;
  segmentLoop.lastJumpTs = 0;
  if (!state.isPlaying) setPlayingState(true);
  renderSegmentLoopUI();
  showToast(`已鎖定段落循環：${formatTime(range.start)} – ${formatTime(range.end)}`);
});

document.getElementById('btn-loop-ab').addEventListener('click', () => {
  if (segmentLoop.mode === 'active') {
    clearSegmentLoop(true);
    return;
  }
  if (!audio.mediaEl || audio.currentBuiltin !== state.track || !Number.isFinite(audio.mediaEl.duration) || audio.mediaEl.duration < 2.5) {
    if (!state.isPlaying) setPlayingState(true);
    showToast('正在載入目前曲目，請於開始播放後再設定 A / B 點');
    return;
  }
  const cur = audio.mediaEl.currentTime || 0;
  if (segmentLoop.mode === 'idle') {
    segmentLoop.mode = 'markA';
    segmentLoop.start = cur;
    segmentLoop.end = 0;
    if (!state.isPlaying) setPlayingState(true);
    renderSegmentLoopUI();
    showToast(`已設定起點 A（${formatTime(cur)}），播到結尾處再點「設 B 點」`);
  } else {
    const range = computeCustomABRange(segmentLoop.start, cur, audio.mediaEl.duration);
    if (!range) {
      showToast('循環區間至少需 1.5 秒，請稍等片刻再設 B 點');
      return;
    }
    segmentLoop.mode = 'active';
    segmentLoop.start = range.start;
    segmentLoop.end = range.end;
    segmentLoop.lastJumpTs = 0;
    audio.mediaEl.currentTime = range.start;
    if (!state.isPlaying) setPlayingState(true);
    renderSegmentLoopUI();
    showToast(`已開始循環區間：${formatTime(range.start)} – ${formatTime(range.end)}`);
  }
});

document.getElementById('btn-recheck-health').addEventListener('click', () => {
  if (state.track !== 'custom') return;
  resetTrackHealth('正在重新偵測此段落（5 秒）…');
  if (!state.isPlaying) {
    setPlayingState(true);
  }
});

// Track selection
document.getElementById('select-track').addEventListener('change', (e) => {
  trackHealth.lastTs = 0;
  clearSegmentLoop(false);
  state.track = e.target.value;
  const builtin = BUILTIN_TRACKS[state.track];
  if (builtin) {
    document.getElementById('custom-audio-title').textContent = builtin.title;
  } else if (state.track === 'custom' && state.customAudioName) {
    document.getElementById('custom-audio-title').textContent = `${state.customAudioName} (${state.customAudioSizeMb || '?'} MB)`;
  }
  updateCustomAudioBarVisibility();
  if (state.isPlaying) {
    startSelectedTrack();
  } else if (audio.currentBuiltin !== state.track) {
    document.getElementById('audio-time-current').textContent = '00:00';
    document.getElementById('audio-time-duration').textContent = '00:00';
    document.getElementById('input-seek').value = '0';
  }
});

// Local audio file upload (streaming-safe for large files on mobile/Android)
document.getElementById('input-audio-file').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  initAudioContext();

  const prevUrl = state.customAudioUrl;
  const newUrl = URL.createObjectURL(file);
  audio.loadSeq += 1;
  state.customAudioUrl = newUrl;
  state.customAudioName = file.name;
  const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
  state.customAudioSizeMb = sizeMb;

  ensureMediaElement();
  audio.currentBuiltin = 'custom';

  // Pause cleanly before swapping src to prevent race-condition error events on large blobs
  audio.mediaEl.pause();
  audio.mediaEl.src = newUrl;
  audio.mediaEl.load();
  e.target.value = '';

  // Revoke previous blob URL only after the new src is attached
  if (prevUrl) {
    setTimeout(() => {
      try { URL.revokeObjectURL(prevUrl); } catch (_) {}
    }, 1200);
  }

  const opt = document.getElementById('opt-custom-audio');
  opt.disabled = false;
  opt.textContent = `本地歌曲：${file.name.slice(0, 18)}`;
  document.getElementById('custom-audio-title').textContent = `${file.name} (${sizeMb} MB)`;
  document.getElementById('select-track').value = 'custom';
  state.track = 'custom';
  clearSegmentLoop(false);
  resetTrackHealth('已載入新檔案，按下「開始試聽」後即時分析 5 秒原曲頻段與動態。');
  updateCustomAudioBarVisibility();
  syncSeekUI();

  if (state.isPlaying) {
    startSelectedTrack();
  }
  showToast(`已載入「${file.name}」(${sizeMb} MB)，可拖動進度條試聽`);
});

// A/B Toggle
function setAbMode(mode) {
  if ((state.screening && state.screening.active) || (state.blindTest && state.blindTest.active)) {
    showToast('盲選對比進行中，請使用面板內的選項 A / B 切換試聽');
    return;
  }
  state.abMode = mode;
  const btnEq = document.getElementById('btn-mode-eq');
  const btnBp = document.getElementById('btn-mode-bypass');
  if (mode === 'eq') {
    btnEq.className = 'ab-btn rounded-full px-2.5 py-0.5 text-[11px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 transition';
    btnBp.className = 'ab-btn rounded-full px-2 py-0.5 text-[11px] font-medium text-zinc-400 hover:text-white border border-transparent transition';
  } else {
    btnBp.className = 'ab-btn rounded-full px-2.5 py-0.5 text-[11px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40 transition';
    btnEq.className = 'ab-btn rounded-full px-2 py-0.5 text-[11px] font-medium text-zinc-400 hover:text-white border border-transparent transition';
    if (state.round > 0 && state.round % 3 === 0) {
      state.fatigueDismissedRound = state.round;
      const fb = document.getElementById('fatigue-banner');
      if (fb) fb.classList.add('hidden');
    }
  }
  applyAudioParameters();
  drawPlot();
}
document.getElementById('btn-mode-eq').addEventListener('click', () => setAbMode('eq'));
document.getElementById('btn-mode-bypass').addEventListener('click', () => setAbMode('bypass'));
document.getElementById('btn-quick-bypass').addEventListener('click', () => {
  closeBlindTestIfActive();
  state.fatigueDismissedRound = state.round;
  document.getElementById('fatigue-banner').classList.add('hidden');
  setAbMode('bypass');
  if (!state.isPlaying) setPlayingState(true);
  showToast('已切換至原聲 Bypass（聽 5 秒後再點「當前 EQ」或直接微調即可恢復 EQ）');
});

// Loudness Match Toggle
document.getElementById('btn-loudness-match').addEventListener('click', () => {
  state.loudnessMatch = !state.loudnessMatch;
  const btn = document.getElementById('btn-loudness-match');
  if (state.loudnessMatch) {
    btn.className = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium border border-rose-500/40 bg-rose-500/15 text-rose-200 transition';
    btn.innerHTML = '<span class="h-1.5 w-1.5 rounded-full bg-rose-400"></span><span>等響度：開</span>';
  } else {
    btn.className = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium border border-zinc-800 bg-[#141418] text-zinc-400 transition';
    btn.innerHTML = '<span class="h-1.5 w-1.5 rounded-full bg-zinc-500"></span><span>等響度：關</span>';
  }
  if (typeof scheduleSaveLastActiveEq === 'function') scheduleSaveLastActiveEq(true);
  applyAudioParameters();
  renderTelemetry();
});

// Export Tabs
document.querySelectorAll('.export-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.exportTab = btn.dataset.exportTab;
    document.querySelectorAll('.export-tab-btn').forEach((b) => {
      if (b.dataset.exportTab === state.exportTab) {
        b.className = 'export-tab-btn rounded-lg px-3.5 py-1.5 text-xs sm:text-sm font-semibold bg-rose-500 text-white transition';
      } else {
        b.className = 'export-tab-btn rounded-lg px-3.5 py-1.5 text-xs sm:text-sm font-medium bg-[#141418] text-zinc-300 hover:text-white border border-white/10 transition';
      }
    });
    renderExportView();
  });
});

// Copy & Download Export
document.getElementById('btn-copy-export').addEventListener('click', () => {
  const text = document.getElementById('export-code-box').textContent;
  if (Bridge.has('copyText')) {
    Bridge.system.copyText(text);
    showToast('已複製 EQ 設定內容');
  } else if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => showToast('已複製 EQ 設定內容')).catch(() => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
});

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    showToast('已複製 EQ 設定內容');
  } catch (_) {
    showToast('複製失敗，請手動選取文字框複製');
  }
  document.body.removeChild(ta);
}

document.getElementById('btn-download-export').addEventListener('click', () => {
  const data = buildExportContent(state.exportTab);
  if (Bridge.has('saveExportFile')) {
    Bridge.system.saveExportFile(data.filename, data.content);
    showToast(`請選擇儲存位置：${data.filename}`);
    return;
  }
  const blob = new Blob([data.content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = data.filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`已開始下載 ${data.filename}`);
});

// Headphone Form-Factor Compensation Buttons
document.querySelectorAll('.hp-type-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.hpType = btn.dataset.hpType;
    document.querySelectorAll('.hp-type-btn').forEach((b) => {
      if (b.dataset.hpType === state.hpType) {
        b.className = 'hp-type-btn rounded-lg px-2.5 py-1 text-xs font-semibold bg-rose-500/20 text-rose-200 border border-rose-500/40 transition';
      } else {
        b.className = 'hp-type-btn rounded-lg px-2.5 py-1 text-xs font-medium bg-[#141418] text-zinc-400 border border-white/10 hover:text-white transition';
      }
    });
    if (state.screening.active) {
      applyAudioParameters();
      showToast(`已即時套用「${HP_COMPENSATION[state.hpType].name}」補償並繼續快篩`);
    } else {
      selectStyle(state.selectedStyleId);
    }
  });
});

// =========================================================================
// 9A-FR. HEADPHONE FR IMPORT & AUTO-FIT CONTROLLER (v2.2.0)
// =========================================================================
function saveFrProfileLocal() {
  try {
    if (state.frProfile) {
      localStorage.setItem(FR_PROFILE_STORAGE_KEY, JSON.stringify({
        name: state.frProfile.name,
        targetId: state.frTargetId,
        parsed: state.frProfile.parsed,
        fit: state.frProfile.fit
      }));
    } else {
      localStorage.removeItem(FR_PROFILE_STORAGE_KEY);
    }
  } catch (e) {}
}

function renderFrCardUI() {
  const bar = document.getElementById('fr-status-bar');
  const titleEl = document.getElementById('fr-status-title');
  const metricsEl = document.getElementById('fr-status-metrics');
  document.querySelectorAll('.fr-target-btn').forEach((b) => {
    if (b.dataset.frTarget === state.frTargetId) {
      b.className = 'fr-target-btn rounded-lg px-2.5 py-1 text-[11px] font-semibold bg-sky-500/20 text-sky-200 border border-sky-400/40 transition';
    } else {
      b.className = 'fr-target-btn rounded-lg px-2.5 py-1 text-[11px] font-medium bg-[#141418] text-zinc-400 border border-white/10 hover:text-white transition';
    }
  });
  if (!bar || !titleEl || !metricsEl) return;
  if (!state.frProfile || !state.frProfile.fit) {
    bar.classList.add('hidden');
    return;
  }
  const f = state.frProfile.fit;
  const modeTag = state.frProfile.parsed.mode === 'graphiceq' ? 'GraphicEQ' : '原始 FR';
  titleEl.textContent = `${state.frProfile.name}（${modeTag} · ${state.frProfile.parsed.pointCount} 點 → ${f.targetName}）`;
  metricsEl.textContent = `40 Hz–6 kHz 均方根誤差：${f.rmseBefore.toFixed(2)} dB → ${f.rmseAfter.toFixed(2)} dB`;
  bar.classList.remove('hidden');
}

function loadAndFitFrText(rawText, labelName, autoApply) {
  const parsed = parseFrText(rawText);
  if (!parsed.ok) {
    showToast(parsed.error);
    return false;
  }
  const fit = fitHeadphoneFrTo10Band(parsed, state.frTargetId);
  state.frProfile = {
    name: labelName || '自訂耳機頻響',
    parsed: parsed,
    fit: fit,
    rawMinusTarget: fit.rawMinusTarget
  };
  saveFrProfileLocal();
  renderFrCardUI();
  drawPlot();
  if (autoApply) {
    applyFittedFrToEq();
  } else {
    showToast(`已解析「${state.frProfile.name}」並完成擬合（誤差 ${fit.rmseBefore.toFixed(2)} → ${fit.rmseAfter.toFixed(2)} dB）`);
  }
  return true;
}

function applyFittedFrToEq() {
  if (!state.frProfile || !state.frProfile.fit) return;
  const fit = state.frProfile.fit;
  pushUndoSnapshot(createUndoSnapshot(`FR 自動擬合：${state.frProfile.name}`, 'FR 擬合', 1.0, false));
  state.baseGains = [...fit.gains];
  state.gains = [...fit.gains];
  state.round = 0;
  state.axisScale = {};
  state.lastOptionId = null;
  state.axisDir = {};
  state.axisReversals = {};
  state.axisBayes = createFreshAxisBayes();
  closeBlindTestIfActive();
  if (state.abMode === 'bypass') {
    setAbMode('eq');
  } else {
    applyAudioParameters();
  }
  renderAll();
  if (typeof scheduleSaveLastActiveEq === 'function') scheduleSaveLastActiveEq(true);
  showToast(`已套用「${state.frProfile.name}」10 段擬合 EQ，可繼續進入個人化微調`);
}

const frFileInput = document.getElementById('fr-file-input');
const btnFrUpload = document.getElementById('btn-fr-upload');
if (btnFrUpload && frFileInput) {
  btnFrUpload.addEventListener('click', () => {
    frFileInput.value = '';
    frFileInput.click();
  });
  frFileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const cleanName = (file.name || '耳機頻響').replace(/\.(txt|csv)$/i, '');
      loadAndFitFrText(String(reader.result || ''), cleanName, true);
    };
    reader.onerror = () => showToast('讀取頻響檔案失敗，請確認檔案格式為純文字 (.txt / .csv)');
    reader.readAsText(file);
  });
}

const frPasteDrawer = document.getElementById('fr-paste-drawer');
const frPasteTextarea = document.getElementById('fr-paste-textarea');
const btnFrPasteToggle = document.getElementById('btn-fr-paste-toggle');
const btnFrPasteCancel = document.getElementById('btn-fr-paste-cancel');
const btnFrPasteParse = document.getElementById('btn-fr-paste-parse');
if (btnFrPasteToggle && frPasteDrawer) {
  btnFrPasteToggle.addEventListener('click', () => frPasteDrawer.classList.toggle('hidden'));
}
if (btnFrPasteCancel && frPasteDrawer) {
  btnFrPasteCancel.addEventListener('click', () => frPasteDrawer.classList.add('hidden'));
}
if (btnFrPasteParse && frPasteTextarea) {
  btnFrPasteParse.addEventListener('click', () => {
    if (loadAndFitFrText(frPasteTextarea.value, '手動貼上頻響', true)) {
      frPasteDrawer.classList.add('hidden');
    }
  });
}

document.querySelectorAll('.fr-target-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.frTargetId = btn.dataset.frTarget;
    if (state.frProfile && state.frProfile.parsed) {
      const fit = fitHeadphoneFrTo10Band(state.frProfile.parsed, state.frTargetId);
      state.frProfile.fit = fit;
      state.frProfile.rawMinusTarget = fit.rawMinusTarget;
      saveFrProfileLocal();
      renderFrCardUI();
      drawPlot();
      showToast(`已切換目標為「${fit.targetName}」（誤差 ${fit.rmseBefore.toFixed(2)} → ${fit.rmseAfter.toFixed(2)} dB），可按「套用擬合 EQ」更新`);
    } else {
      renderFrCardUI();
    }
  });
});

const btnFrApply = document.getElementById('btn-fr-apply');
if (btnFrApply) btnFrApply.addEventListener('click', applyFittedFrToEq);

const btnFrClear = document.getElementById('btn-fr-clear');
if (btnFrClear) {
  btnFrClear.addEventListener('click', () => {
    state.frProfile = null;
    saveFrProfileLocal();
    renderFrCardUI();
    drawPlot();
    showToast('已清除匯入的耳機頻響曲線');
  });
}

// Restore saved FR overlay silently on startup
try {
  const savedFrRaw = localStorage.getItem(FR_PROFILE_STORAGE_KEY);
  if (savedFrRaw) {
    const obj = JSON.parse(savedFrRaw);
    if (obj && obj.parsed && obj.parsed.ok) {
      state.frTargetId = (obj.targetId && FR_TARGET_KNOTS[obj.targetId]) ? obj.targetId : 'harman_ie';
      const refit = fitHeadphoneFrTo10Band(obj.parsed, state.frTargetId);
      state.frProfile = {
        name: obj.name || '已儲存耳機頻響',
        parsed: obj.parsed,
        fit: refit,
        rawMinusTarget: refit.rawMinusTarget
      };
    }
  }
} catch (e) {}
renderFrCardUI();

// =========================================================================
// 9B. 3-QUESTION PERCEPTUAL QUICK SCREENING CONTROLLER
// =========================================================================
function renderScreeningPanel() {
  const panel = document.getElementById('screening-panel');
  if (!state.screening.active) {
    panel.classList.add('hidden');
    return;
  }
  panel.classList.remove('hidden');
  const qIdx = state.screening.qIndex;
  const qDef = SCREENING_QUESTIONS[qIdx];
  document.getElementById('screen-step-badge').textContent = `第 ${qIdx + 1} / ${SCREENING_QUESTIONS.length} 題`;
  document.getElementById('screen-dim-label').textContent = qDef.dimLabel;
  document.getElementById('screen-question-title').textContent = qDef.title;
  document.getElementById('screen-question-desc').textContent = qDef.desc;
  document.getElementById('screen-track-hint').textContent = qDef.trackHint;

  for (let i = 0; i < SCREENING_QUESTIONS.length; i++) {
    const bar = document.getElementById(`screen-prog-${i}`);
    if (bar) {
      bar.className = i <= qIdx
        ? 'h-1.5 rounded-full bg-rose-400 transition-all'
        : 'h-1.5 rounded-full bg-zinc-900 transition-all';
    }
  }

  const isA = state.screening.selectedSlot === 'A';
  const btnA = document.getElementById('btn-screen-a');
  const btnB = document.getElementById('btn-screen-b');
  btnA.textContent = isA ? '正在試聽：選項 A' : '切換試聽：選項 A';
  btnB.textContent = !isA ? '正在試聽：選項 B' : '切換試聽：選項 B';
  btnA.className = isA
    ? 'rounded-xl py-3 px-4 text-sm font-semibold bg-rose-500 text-white transition shadow-md shadow-rose-500/20'
    : 'rounded-xl py-3 px-4 text-sm font-medium bg-zinc-900 text-zinc-100 border border-zinc-800 hover:border-rose-400 transition';
  btnB.className = !isA
    ? 'rounded-xl py-3 px-4 text-sm font-semibold bg-rose-500 text-white transition shadow-md shadow-rose-500/20'
    : 'rounded-xl py-3 px-4 text-sm font-medium bg-zinc-900 text-zinc-100 border border-zinc-800 hover:border-rose-400 transition';

  const prevBtn = document.getElementById('btn-screen-prev');
  if (qIdx > 0) prevBtn.classList.remove('hidden');
  else prevBtn.classList.add('hidden');
}

function startScreening() {
  if (state.blindTest.active) {
    state.blindTest.active = false;
    state.blindTest.revealed = false;
    document.getElementById('blind-test-panel').classList.add('hidden');
  }
  state.screening.active = true;
  state.screening.qIndex = 0;
  state.screening.selectedSlot = 'A';
  state.screening.answers = [null, null, null];
  state.screening.slots = SCREENING_QUESTIONS.map(() => (
    randomBool() ? { A: 'left', B: 'right' } : { A: 'right', B: 'left' }
  ));
  if (state.step !== 1) switchStep(1);
  setPlayingState(true);
  renderScreeningPanel();
  applyAudioParameters();
  renderTelemetry();
  drawPlot();
  document.getElementById('screening-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  showToast('聽感快篩已啟動：曲線已暫時隱藏，請反覆切換 A / B 後選出偏好');
}

function closeScreening(notify = true) {
  state.screening.active = false;
  document.getElementById('screening-panel').classList.add('hidden');
  applyAudioParameters();
  renderTelemetry();
  drawPlot();
  if (notify) showToast('已結束聽感快篩，恢復一般曲線顯示');
}

function switchScreeningSlot(slot) {
  if (!state.screening.active) return;
  state.screening.selectedSlot = slot;
  if (!state.isPlaying) setPlayingState(true);
  renderScreeningPanel();
  applyAudioParameters();
}

function finalizeScreening() {
  const profile = new Array(FREQS.length).fill(0);
  const labels = [];
  for (let q = 0; q < SCREENING_QUESTIONS.length; q++) {
    const qDef = SCREENING_QUESTIONS[q];
    const ans = state.screening.answers[q];
    if (ans === 'left') {
      labels.push(qDef.left.label);
      for (let i = 0; i < FREQS.length; i++) profile[i] += qDef.left.vector[i];
    } else if (ans === 'right') {
      labels.push(qDef.right.label);
      for (let i = 0; i < FREQS.length; i++) profile[i] += qDef.right.vector[i];
    } else {
      labels.push(qDef.neutralLabel);
    }
  }
  state.screening.profileGains = profile.map((g) => Math.round(Math.max(-12, Math.min(12, g)) * 10) / 10);
  state.screening.summaryText = labels.join(' · ');
  state.screening.completed = true;
  state.screening.active = false;
  document.getElementById('screening-panel').classList.add('hidden');

  selectStyle('screened');
  switchStep(2);
  showToast(`快篩完成（${state.screening.summaryText}），已自動生成個人化初始 EQ！`);
}

function pickScreeningAnswer(choice) {
  if (!state.screening.active) return;
  const qIdx = state.screening.qIndex;
  const slotMap = state.screening.slots[qIdx];
  if (choice === 'neutral') {
    state.screening.answers[qIdx] = 'neutral';
  } else {
    state.screening.answers[qIdx] = slotMap[choice];
  }

  if (qIdx + 1 < SCREENING_QUESTIONS.length) {
    state.screening.qIndex += 1;
    state.screening.selectedSlot = 'A';
    renderScreeningPanel();
    applyAudioParameters();
    renderTelemetry();
    drawPlot();
    showToast(`已記錄第 ${qIdx + 1} 題偏好，進入第 ${qIdx + 2} 題`);
  } else {
    finalizeScreening();
  }
}

document.getElementById('btn-open-screening').addEventListener('click', startScreening);
document.getElementById('btn-redo-screening').addEventListener('click', () => {
  switchStep(1);
  startScreening();
});
document.getElementById('btn-use-screened').addEventListener('click', () => {
  if (!state.screening.completed) return;
  selectStyle('screened');
  switchStep(2);
});

function clearScreeningResult() {
  const wasUsingScreened = state.selectedStyleId === 'screened';
  state.screening.completed = false;
  state.screening.active = false;
  state.screening.qIndex = 0;
  state.screening.answers = [null, null, null];
  state.screening.profileGains = new Array(FREQS.length).fill(0);
  state.screening.summaryText = '';
  document.getElementById('screening-panel').classList.add('hidden');
  if (wasUsingScreened) {
    selectStyle('balanced');
  } else {
    renderAll();
  }
  showToast('已清除聽感快篩初始 EQ');
}

const btnClearScreened = document.getElementById('btn-clear-screened');
if (btnClearScreened) btnClearScreened.addEventListener('click', clearScreeningResult);
const btnClearScreenedBanner = document.getElementById('btn-clear-screened-banner');
if (btnClearScreenedBanner) btnClearScreenedBanner.addEventListener('click', clearScreeningResult);
document.getElementById('btn-screen-cancel').addEventListener('click', () => closeScreening(true));
document.getElementById('btn-screen-a').addEventListener('click', () => switchScreeningSlot('A'));
document.getElementById('btn-screen-b').addEventListener('click', () => switchScreeningSlot('B'));
document.getElementById('btn-screen-pick-a').addEventListener('click', () => pickScreeningAnswer('A'));
document.getElementById('btn-screen-pick-b').addEventListener('click', () => pickScreeningAnswer('B'));
document.getElementById('btn-screen-pick-neutral').addEventListener('click', () => pickScreeningAnswer('neutral'));
document.getElementById('btn-screen-prev').addEventListener('click', () => {
  if (!state.screening.active || state.screening.qIndex <= 0) return;
  state.screening.qIndex -= 1;
  state.screening.selectedSlot = 'A';
  renderScreeningPanel();
  applyAudioParameters();
  renderTelemetry();
  drawPlot();
});

function randomBool() {
  if (window.crypto && window.crypto.getRandomValues) {
    const buf = new Uint32Array(1);
    window.crypto.getRandomValues(buf);
    return (buf[0] & 1) === 1;
  }
  return Math.random() < 0.5;
}

// Blind A/B Test Controls
function updateBlindButtons() {
  const aBtn = document.getElementById('btn-blind-a');
  const bBtn = document.getElementById('btn-blind-b');
  const isA = state.blindTest.selectedSlot === 'A';
  aBtn.className = isA
    ? 'rounded-xl px-4 py-2 text-xs font-semibold bg-rose-500 text-white transition'
    : 'rounded-xl px-4 py-2 text-xs font-medium bg-zinc-900 text-zinc-100 border border-zinc-800 hover:border-rose-400 transition';
  bBtn.className = !isA
    ? 'rounded-xl px-4 py-2 text-xs font-semibold bg-rose-500 text-white transition'
    : 'rounded-xl px-4 py-2 text-xs font-medium bg-zinc-900 text-zinc-100 border border-zinc-800 hover:border-rose-400 transition';
}

function resolveBlindCandidate(candId) {
  if (candId === '__current__') {
    return { id: '__current__', name: '目前調音台 EQ', gains: [...state.gains], presetObj: null };
  }
  if (candId === '__bypass__') {
    return { id: '__bypass__', name: '原聲 Bypass', gains: new Array(FREQS.length).fill(0), presetObj: null };
  }
  const list = Array.isArray(presetLibrary.getSavedPresets()) ? presetLibrary.getSavedPresets() : [];
  const found = list.find((p) => p.id === candId);
  if (found && Array.isArray(found.gains)) {
    return { id: found.id, name: found.name, gains: [...found.gains], presetObj: found };
  }
  return { id: '__current__', name: '目前調音台 EQ', gains: [...state.gains], presetObj: null };
}

function populateBlindPresetSelectors(preserveSelection) {
  const sel1 = document.getElementById('blind-preset-1');
  const sel2 = document.getElementById('blind-preset-2');
  if (!sel1 || !sel2) return;
  const prev1 = preserveSelection ? sel1.value : '';
  const prev2 = preserveSelection ? sel2.value : '';
  const list = Array.isArray(presetLibrary.getSavedPresets()) ? presetLibrary.getSavedPresets() : [];
  const options = [
    { id: '__current__', label: '目前調音台 EQ' },
    { id: '__bypass__', label: '原聲 Bypass（平直）' },
    ...list.map((p) => ({ id: p.id, label: p.name }))
  ];
  const buildHtml = (selectedId) => options.map((o) => {
    const safeLabel = String(o.label).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<option value="${escapeHtml(o.id)}" ${o.id === selectedId ? 'selected' : ''}>${safeLabel}</option>`;
  }).join('');

  let def1 = prev1 && options.some((o) => o.id === prev1) ? prev1 : (list.length >= 2 ? list[0].id : '__current__');
  let def2 = prev2 && options.some((o) => o.id === prev2) ? prev2 : (list.length >= 2 ? list[1].id : (list.length === 1 ? list[0].id : '__bypass__'));
  if (def1 === def2) {
    def2 = options.find((o) => o.id !== def1)?.id || '__bypass__';
  }
  sel1.innerHTML = buildHtml(def1);
  sel2.innerHTML = buildHtml(def2);
}

function syncBlindModeUI() {
  const isPresets = state.blindTest.mode === 'presets';
  const btnBp = document.getElementById('btn-blind-mode-bypass');
  const btnPr = document.getElementById('btn-blind-mode-presets');
  const picker = document.getElementById('blind-preset-picker');
  if (btnBp && btnPr) {
    btnBp.className = !isPresets
      ? 'rounded-lg py-1.5 text-[11px] font-semibold bg-rose-500/25 text-rose-200 border border-rose-400/40 transition'
      : 'rounded-lg py-1.5 text-[11px] font-medium text-zinc-400 hover:text-zinc-200 border border-transparent transition';
    btnPr.className = isPresets
      ? 'rounded-lg py-1.5 text-[11px] font-semibold bg-rose-500/25 text-rose-200 border border-rose-400/40 transition'
      : 'rounded-lg py-1.5 text-[11px] font-medium text-zinc-400 hover:text-zinc-200 border border-transparent transition';
  }
  if (picker) picker.classList.toggle('hidden', !isPresets);
}

function resetBlindSession(mode) {
  const targetMode = mode || state.blindTest.mode || 'bypass';
  if (targetMode === 'presets') {
    populateBlindPresetSelectors(true);
    const sel1 = document.getElementById('blind-preset-1');
    const sel2 = document.getElementById('blind-preset-2');
    const c1 = resolveBlindCandidate(sel1 ? sel1.value : '__current__');
    const c2 = resolveBlindCandidate(sel2 ? sel2.value : '__bypass__');
    state.blindTest = {
      active: true,
      mode: 'presets',
      bypassSlot: 'B',
      firstSlot: randomBool() ? 'A' : 'B',
      selectedSlot: 'A',
      revealed: false,
      trials: 0,
      eqWins: 0,
      wins1: 0,
      wins2: 0,
      sameCount: 0,
      id1: c1.id,
      name1: c1.name,
      gains1: c1.gains,
      id2: c2.id,
      name2: c2.name,
      gains2: c2.gains
    };
  } else {
    state.blindTest = {
      active: true,
      mode: 'bypass',
      bypassSlot: randomBool() ? 'A' : 'B',
      firstSlot: 'A',
      selectedSlot: 'A',
      revealed: false,
      trials: 0,
      eqWins: 0,
      wins1: 0,
      wins2: 0,
      sameCount: 0
    };
  }
  document.getElementById('blind-test-panel').classList.remove('hidden');
  document.getElementById('blind-result').classList.add('hidden');
  syncBlindModeUI();
  updateBlindButtons();
  applyAudioParameters();
  renderTelemetry();
  drawPlot();
}

document.getElementById('btn-start-blind').addEventListener('click', () => {
  if (state.screening.active) closeScreening(false);
  populateBlindPresetSelectors(false);
  resetBlindSession('bypass');
  showToast('盲測已啟動：曲線已暫時隱藏，可切換「雙預設對比」比較兩組預設');
});

const btnBlindModeBypass = document.getElementById('btn-blind-mode-bypass');
const btnBlindModePresets = document.getElementById('btn-blind-mode-presets');
if (btnBlindModeBypass) {
  btnBlindModeBypass.addEventListener('click', () => {
    resetBlindSession('bypass');
    showToast('已切換為「目前 EQ vs 原聲」等響度盲測');
  });
}
if (btnBlindModePresets) {
  btnBlindModePresets.addEventListener('click', () => {
    populateBlindPresetSelectors(false);
    resetBlindSession('presets');
    showToast('已切換為「雙預設對比」盲測，兩組預設已鎖定 0.00 dB 等響度');
  });
}

const selBlind1 = document.getElementById('blind-preset-1');
const selBlind2 = document.getElementById('blind-preset-2');
[selBlind1, selBlind2].forEach((sel) => {
  if (!sel) return;
  sel.addEventListener('change', () => {
    if (selBlind1 && selBlind2 && selBlind1.value === selBlind2.value) {
      showToast('請選擇兩組不同的預設進行對比');
    }
    resetBlindSession('presets');
  });
});

document.getElementById('btn-close-blind').addEventListener('click', () => {
  state.blindTest.active = false;
  state.blindTest.revealed = false;
  document.getElementById('blind-test-panel').classList.add('hidden');
  applyAudioParameters();
  renderTelemetry();
  drawPlot();
});

document.getElementById('btn-blind-a').addEventListener('click', () => {
  state.blindTest.selectedSlot = 'A';
  if (!state.isPlaying) setPlayingState(true);
  updateBlindButtons();
  applyAudioParameters();
});

document.getElementById('btn-blind-b').addEventListener('click', () => {
  state.blindTest.selectedSlot = 'B';
  if (!state.isPlaying) setPlayingState(true);
  updateBlindButtons();
  applyAudioParameters();
});

function revealBlindChoice(pickedSlot) {
  if (!state.blindTest.active) return;
  const calcBinomTail = (wins, n) => {
    let prob = 0;
    let coeff = 1;
    for (let k = 0; k <= n; k++) {
      if (k > 0) coeff = (coeff * (n - k + 1)) / k;
      if (k >= wins) prob += coeff * Math.pow(0.5, n);
    }
    return Math.min(1, Math.max(0, prob));
  };

  const resEl = document.getElementById('blind-result');

  if (state.blindTest.mode === 'presets') {
    const TARGET_EFF = 6; // Fixed horizon N=6 two-sided => exact Type I error = 2/64 = 3.125% <= 5%
    const curEff = (state.blindTest.wins1 || 0) + (state.blindTest.wins2 || 0);
    if (curEff >= TARGET_EFF) {
      showToast('本組 6 輪固定盲測已完成，請按「重新開始」展開新一組測試');
      return;
    }
    state.blindTest.trials += 1;
    const prevFirstSlot = state.blindTest.firstSlot;
    const n1 = String(state.blindTest.name1 || '預設 1').replace(/</g, '&lt;');
    const n2 = String(state.blindTest.name2 || '預設 2').replace(/</g, '&lt;');
    if (pickedSlot === 'same') {
      state.blindTest.sameCount += 1;
    } else if (pickedSlot === prevFirstSlot) {
      state.blindTest.wins1 = (state.blindTest.wins1 || 0) + 1;
    } else {
      state.blindTest.wins2 = (state.blindTest.wins2 || 0) + 1;
    }

    const w1 = state.blindTest.wins1 || 0;
    const w2 = state.blindTest.wins2 || 0;
    const nEff = w1 + w2;

    if (nEff < TARGET_EFF) {
      state.blindTest.firstSlot = randomBool() ? 'A' : 'B';
      state.blindTest.selectedSlot = 'A';
      state.blindTest.revealed = false;
      resEl.classList.remove('hidden');
      resEl.innerHTML = `<span class="text-sky-300 font-semibold">已盲錄第 ${state.blindTest.trials} 輪選擇（有效進度 ${nEff}/${TARGET_EFF} 輪）。</span><div class="mt-1 text-[11px] text-zinc-400">為避免破盲與偷看膨脹偽陽性率，將於滿 ${TARGET_EFF} 輪有效對比後統一揭曉。已重新隨機分配下一輪 A / B。</div>`;
      updateBlindButtons();
      applyAudioParameters();
      renderTelemetry();
      drawPlot();
      showToast(`已盲錄第 ${state.blindTest.trials} 輪（${nEff}/${TARGET_EFF}）`);
      return;
    }

    // Fixed horizon reached: single final unblinding & exact two-sided Binomial test
    let leaderId = null, loserId = null, leaderName = '';
    if (w1 > w2) { leaderId = state.blindTest.id1; loserId = state.blindTest.id2; leaderName = n1; }
    else if (w2 > w1) { leaderId = state.blindTest.id2; loserId = state.blindTest.id1; leaderName = n2; }
    const escN1 = escapeHtml(n1), escN2 = escapeHtml(n2), escLeader = escapeHtml(leaderName);
    const pTwo = Math.min(1, 2 * calcBinomTail(Math.max(w1, w2), nEff));
    const isStatSig = (pTwo < 0.05 && !!leaderName);
    const sigBadge = isStatSig
      ? ` · 統計顯著（固定 6 輪雙尾 p = ${pTwo.toFixed(4)} < 0.05，確認偏愛「${escLeader}」）`
      : ` · 未達統計顯著（固定 6 輪雙尾 p = ${pTwo.toFixed(4)}）`;
    const statsLine = `盲測揭曉（共 ${state.blindTest.trials} 輪，有效 ${nEff} 輪）：「${escN1}」${w1} 勝 · 「${escN2}」${w2} 勝 · 差不多 ${state.blindTest.sameCount} 次${sigBadge}。`;
    const applyBtnHtml = leaderId && leaderId !== '__current__'
      ? `<div class="mt-2"><button id="btn-blind-apply-winner" type="button" data-winner-id="${escapeHtml(leaderId)}" data-loser-id="${escapeHtml(loserId || '')}" data-stat-sig="${isStatSig ? '1' : '0'}" class="rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 transition">套用勝出預設：${escLeader}</button></div>`
      : '';

    state.blindTest.revealed = true;
    resEl.classList.remove('hidden');
    resEl.innerHTML = `<span class="text-emerald-300 font-semibold">固定 ${TARGET_EFF} 輪雙預設盲測完成！</span><div class="mt-1 text-[11px] text-zinc-300">${statsLine}</div>${applyBtnHtml}`;

    const applyWinnerBtn = document.getElementById('btn-blind-apply-winner');
    if (applyWinnerBtn) {
      applyWinnerBtn.addEventListener('click', () => {
        const wid = applyWinnerBtn.dataset.winnerId;
        const lid = applyWinnerBtn.dataset.loserId;
        const wasSig = applyWinnerBtn.dataset.statSig === '1';
        const cand = resolveBlindCandidate(wid);
        const loserCand = lid ? resolveBlindCandidate(lid) : null;
        if (wasSig && Array.isArray(cand.gains) && loserCand && Array.isArray(loserCand.gains)) {
          const deltaG = cand.gains.map((g, i) => g - (loserCand.gains[i] || 0));
          commitProjectedLearning(deltaG, 1.40, '盲測顯著勝出');
        }
        state.blindTest.active = false;
        state.blindTest.revealed = false;
        document.getElementById('blind-test-panel').classList.add('hidden');
        if (cand.presetObj) {
          applySavedPresetToTuner(cand.presetObj, false);
        } else {
          pushUndoSnapshot(createUndoSnapshot(`盲測套用：${cand.name}`, '盲測勝出', 1.0, false));
          state.gains = [...cand.gains];
          state.abMode = 'eq';
          applyAudioParameters();
          renderAll();
          if (typeof scheduleSaveLastActiveEq === 'function') scheduleSaveLastActiveEq(true);
          showToast(`已套用盲測勝出預設：${cand.name}`);
        }
      });
    }
    updateBlindButtons();
    applyAudioParameters();
    renderTelemetry();
    drawPlot();
    return;
  }

  // EQ vs Bypass mode: fixed horizon N=5 one-sided => exact Type I error = 1/32 = 3.125% <= 5%
  const TARGET_EFF_EQ = 5;
  const curBypassWins = state.blindTest.trials - state.blindTest.eqWins - state.blindTest.sameCount;
  if (state.blindTest.eqWins + curBypassWins >= TARGET_EFF_EQ) {
    showToast('本組 5 輪固定盲測已完成，請按「重新開始」展開新一組測試');
    return;
  }
  state.blindTest.trials += 1;
  const prevBypassSlot = state.blindTest.bypassSlot;
  if (pickedSlot === 'same') {
    state.blindTest.sameCount += 1;
  } else if (pickedSlot !== prevBypassSlot) {
    state.blindTest.eqWins += 1;
  }

  const bypassWins = state.blindTest.trials - state.blindTest.eqWins - state.blindTest.sameCount;
  const nEff = state.blindTest.eqWins + bypassWins;

  if (nEff < TARGET_EFF_EQ) {
    state.blindTest.bypassSlot = randomBool() ? 'A' : 'B';
    state.blindTest.selectedSlot = 'A';
    state.blindTest.revealed = false;
    resEl.classList.remove('hidden');
    resEl.innerHTML = `<span class="text-sky-300 font-semibold">已盲錄第 ${state.blindTest.trials} 輪選擇（有效進度 ${nEff}/${TARGET_EFF_EQ} 輪）。</span><div class="mt-1 text-[11px] text-zinc-400">為維持嚴格盲測與 α = 0.05 檢定力，將於滿 ${TARGET_EFF_EQ} 輪有效對比後統一揭曉。已重新隨機分配 A / B。</div>`;
    updateBlindButtons();
    applyAudioParameters();
    renderTelemetry();
    drawPlot();
    showToast(`已盲錄第 ${state.blindTest.trials} 輪（${nEff}/${TARGET_EFF_EQ}）`);
    return;
  }

  const pVal = calcBinomTail(state.blindTest.eqWins, nEff);
  const sigBadge = (pVal < 0.05)
    ? ` · 統計顯著（固定 5 輪單尾 p = ${pVal.toFixed(4)} < 0.05，確認 EQ 勝出）`
    : ` · 未達統計顯著（固定 5 輪單尾 p = ${pVal.toFixed(4)}）`;
  const statsLine = `盲測揭曉（共 ${state.blindTest.trials} 輪，有效 ${nEff} 輪）：選中 EQ ${state.blindTest.eqWins} 次 · 選中原聲 ${bypassWins} 次 · 聽不出分別 ${state.blindTest.sameCount} 次${sigBadge}。`;

  state.blindTest.revealed = true;
  resEl.classList.remove('hidden');
  resEl.innerHTML = `<span class="text-emerald-300 font-semibold">固定 ${TARGET_EFF_EQ} 輪 EQ 對比原聲盲測完成！</span><div class="mt-1 text-[11px] text-zinc-300">${statsLine}</div>`;

  updateBlindButtons();
  applyAudioParameters();
  renderTelemetry();
  drawPlot();
}

document.getElementById('btn-pick-a').addEventListener('click', () => revealBlindChoice('A'));
document.getElementById('btn-pick-b').addEventListener('click', () => revealBlindChoice('B'));
document.getElementById('btn-pick-same').addEventListener('click', () => revealBlindChoice('same'));

// Init
window.addEventListener('resize', () => {
  resizeCanvas();
  drawPlot();
});

// =========================================================================
// 10. NATIVE ANDROID GLOBAL EQ BRIDGE CONTROLLER
// =========================================================================
let globalEqMode = 'global';

function refreshGlobalEqUI() {
  const card = document.getElementById('android-global-eq-card');
  const badge = document.getElementById('global-eq-badge');
  const stopBtn = document.getElementById('btn-stop-global-eq');
  const msg = document.getElementById('global-eq-status-msg');
  if (!card || !badge || !stopBtn || !msg) return;

  if (!Bridge.has('getGlobalEqStatus')) {
    card.classList.add('hidden');
    return;
  }
  try {
    const st = Bridge.eq.getStatus();
    if (st.sdk && st.sdk < 28) {
      badge.textContent = '需要 Android 9+';
      badge.className = 'shrink-0 rounded-full bg-amber-500/15 border border-amber-500/40 px-3 py-1 text-xs font-semibold text-amber-300';
      msg.textContent = '你的 Android 版本低於 9.0，請使用下方 Wavelet / 圖卡匯出方式。';
      return;
    }
    if (st.running) {
      badge.textContent = st.mode === 'global' ? '全域 EQ 運行中' : `攔截模式 (${st.sessions} 播放器)`;
      badge.className = 'shrink-0 rounded-full bg-emerald-500/20 border border-emerald-400/50 px-3 py-1 text-xs font-semibold text-emerald-300';
      stopBtn.classList.remove('hidden');
      msg.textContent = st.error
        ? `提示：${st.error}`
        : '已套用 10 段參數與防削波 Preamp 至背景服務，現在可切去 Spotify / YouTube / KKBOX 聆聽。';
    } else {
      badge.textContent = '未啟用';
      badge.className = 'shrink-0 rounded-full bg-zinc-900 border border-zinc-800 px-3 py-1 text-xs font-semibold text-zinc-300';
      stopBtn.classList.add('hidden');
      msg.textContent = st.error ? `上次狀態：${st.error}` : '調音完成後點擊右側「啟用／更新手機全域 EQ」即可套用至全機。';
    }
  } catch (_) {}
}

function updateGlobalEqModeButtons() {
  const gBtn = document.getElementById('btn-geq-mode-global');
  const sBtn = document.getElementById('btn-geq-mode-session');
  if (!gBtn || !sBtn) return;
  const isGlobal = globalEqMode === 'global';
  gBtn.className = isGlobal
    ? 'rounded-lg px-2.5 py-1 font-semibold bg-rose-500/20 text-rose-200 border border-rose-500/40 transition'
    : 'rounded-lg px-2.5 py-1 font-medium bg-[#141418] text-zinc-400 border border-white/10 hover:text-white transition';
  sBtn.className = !isGlobal
    ? 'rounded-lg px-2.5 py-1 font-semibold bg-rose-500/20 text-rose-200 border border-rose-500/40 transition'
    : 'rounded-lg px-2.5 py-1 font-medium bg-[#141418] text-zinc-400 border border-white/10 hover:text-white transition';
}

const btnGeqGlobal = document.getElementById('btn-geq-mode-global');
const btnGeqSession = document.getElementById('btn-geq-mode-session');
const btnApplyGeq = document.getElementById('btn-apply-global-eq');
const btnStopGeq = document.getElementById('btn-stop-global-eq');

if (btnGeqGlobal) btnGeqGlobal.addEventListener('click', () => { globalEqMode = 'global'; updateGlobalEqModeButtons(); });
if (btnGeqSession) btnGeqSession.addEventListener('click', () => { globalEqMode = 'session'; updateGlobalEqModeButtons(); });
if (btnApplyGeq) btnApplyGeq.addEventListener('click', () => {
  if (!Bridge.has('applyGlobalEq')) {
    showToast('請在 Android APK 內使用手機全域 EQ 功能');
    return;
  }
  // Pause in-app audition before enabling system global EQ so user never hears double EQ
  if (state.isPlaying) setPlayingState(false);
  const metrics = analyzeEQ(state.gains);
  const ok = Bridge.eq.apply(state.gains.map((g) => g.toFixed(2)), Number(metrics.safePreampDb.toFixed(2)), globalEqMode);
  if (ok) {
    showToast('已套用 10 段 EQ 至手機全域服務！請確認手機內建音效已還原預設');
    setTimeout(refreshGlobalEqUI, 450);
    setTimeout(refreshGlobalEqUI, 1200);
  } else {
    showToast('無法啟用全域 EQ（需 Android 9 以上版本）');
  }
});
if (btnStopGeq) btnStopGeq.addEventListener('click', () => {
  if (Bridge.has('stopGlobalEq')) {
    Bridge.eq.stop();
    showToast('已關閉手機全域 EQ 服務');
    setTimeout(refreshGlobalEqUI, 350);
  }
});

// =========================================================================
// 11 & 12. PRESET LIBRARY & LOCAL PLAYER (delegated to js/preset-library.js & js/local-player.js)
// =========================================================================
let localPlayer = null;
const presetLibrary = Canonics.PresetLibrary.create({
  state,
  getGlobalEqMode: () => globalEqMode,
  getActiveStyleMeta: (id) => getActiveStyleMeta(id),
  applyAudioParameters: () => applyAudioParameters(),
  setPlayingState: (p) => setPlayingState(p),
  refreshGlobalEqUI: () => refreshGlobalEqUI(),
  renderAll: () => renderAll(),
  renderNowPlayingSubViews: () => { if (localPlayer) localPlayer.renderNowPlayingSubViews(); },
  scheduleSaveLastActiveEq: (imm) => scheduleSaveLastActiveEq(imm),
  showToast: (msg) => showToast(msg),
});
const { applySavedPresetToTuner, openPresetLibraryModal, closePresetLibraryModal } = presetLibrary;

localPlayer = Canonics.LocalPlayer.create({
  state,
  audio,
  getSavedPresets: () => presetLibrary.getSavedPresets(),
  getActivePresetId: () => presetLibrary.getActivePresetId(),
  getEditingBandIdx: () => editingBandIdx,
  applyAudioParameters: () => applyAudioParameters(),
  applySavedPresetToTuner: (p, g) => applySavedPresetToTuner(p, g),
  applySingleBandGain: (idx, val, opt) => applySingleBandGain(idx, val, opt),
  closeBandNumericModal: () => closeBandNumericModal(),
  closeBlindTestIfActive: () => closeBlindTestIfActive(),
  closePresetLibraryModal: () => closePresetLibraryModal(),
  closeScreening: (a) => closeScreening(a),
  drawPlot: () => drawPlot(),
  openPresetLibraryModal: () => openPresetLibraryModal(),
  renderSliders: () => renderSliders(),
  renderTelemetry: () => renderTelemetry(),
  setPlayingState: (p) => setPlayingState(p),
  showToast: (msg) => showToast(msg),
  switchStep: (s) => switchStep(s),
});
const { syncEqToLocalPlayer, renderNowPlayingSubViews } = localPlayer;

// === Persistent Last-Used EQ (v2.0.1) ===
const LAST_EQ_STORAGE_KEY = 'canonics_last_eq_v1';
let isRestoringLastEq = false;
let lastEqSaveTimer = null;

function scheduleSaveLastActiveEq(immediate) {
  if (isRestoringLastEq) return;
  if ((state.screening && state.screening.active) || (state.blindTest && state.blindTest.active)) return;
  const doSave = () => {
    lastEqSaveTimer = null;
    try {
      const payload = {
        gains: state.gains.map((v) => Math.round(Math.max(-12, Math.min(12, Number(v) || 0)) * 10) / 10),
        selectedStyleId: state.selectedStyleId || 'balanced',
        hpType: state.hpType || 'none',
        abMode: state.abMode === 'bypass' ? 'bypass' : 'eq',
        loudnessMatch: !!state.loudnessMatch,
        globalEqMode: globalEqMode === 'session' ? 'session' : 'global',
        updatedAt: Date.now()
      };
      const json = JSON.stringify(payload);
      Bridge.storage.save('last_active_eq_v1', json, LAST_EQ_STORAGE_KEY);
    } catch (e) {}
  };
  if (immediate) {
    if (lastEqSaveTimer) clearTimeout(lastEqSaveTimer);
    doSave();
    return;
  }
  if (lastEqSaveTimer) clearTimeout(lastEqSaveTimer);
  lastEqSaveTimer = setTimeout(doSave, 220);
}

function restoreLastActiveEq() {
  let raw = '';
  raw = Bridge.storage.load('last_active_eq_v1', LAST_EQ_STORAGE_KEY, '');
  if (!raw) {
    try { raw = localStorage.getItem(LAST_EQ_STORAGE_KEY) || ''; } catch (e) {}
  }
  if (!raw) return false;
  let data = null;
  try { data = JSON.parse(raw); } catch (e) { return false; }
  if (!data || !Array.isArray(data.gains) || data.gains.length !== 10) return false;

  isRestoringLastEq = true;
  try {
    state.gains = data.gains.map((v) => Math.round(Math.max(-12, Math.min(12, Number(v) || 0)) * 10) / 10);
    state.baseGains = [...state.gains];
    if (typeof data.selectedStyleId === 'string' && data.selectedStyleId) {
      state.selectedStyleId = data.selectedStyleId;
    }
    if (typeof data.hpType === 'string' && HP_COMPENSATION[data.hpType]) {
      state.hpType = data.hpType;
    }
    if (data.globalEqMode === 'session' || data.globalEqMode === 'global') {
      globalEqMode = data.globalEqMode;
    }
    if (typeof data.loudnessMatch === 'boolean') {
      state.loudnessMatch = data.loudnessMatch;
      const lmBtn = document.getElementById('btn-loudness-match');
      if (lmBtn) {
        if (state.loudnessMatch) {
          lmBtn.className = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium border border-rose-500/40 bg-rose-500/15 text-rose-200 transition';
          lmBtn.innerHTML = '<span class="h-1.5 w-1.5 rounded-full bg-rose-400"></span><span>等響度：開</span>';
        } else {
          lmBtn.className = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium border border-zinc-800 bg-[#141418] text-zinc-400 transition';
          lmBtn.innerHTML = '<span class="h-1.5 w-1.5 rounded-full bg-zinc-500"></span><span>等響度：關</span>';
        }
      }
    }
    const targetAb = data.abMode === 'bypass' ? 'bypass' : 'eq';
    state.abMode = targetAb;
    const btnEq = document.getElementById('btn-mode-eq');
    const btnBp = document.getElementById('btn-mode-bypass');
    if (btnEq && btnBp) {
      if (targetAb === 'eq') {
        btnEq.className = 'ab-btn rounded-full px-2.5 py-0.5 text-[11px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 transition';
        btnBp.className = 'ab-btn rounded-full px-2 py-0.5 text-[11px] font-medium text-zinc-400 hover:text-white border border-transparent transition';
      } else {
        btnBp.className = 'ab-btn rounded-full px-2.5 py-0.5 text-[11px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40 transition';
        btnEq.className = 'ab-btn rounded-full px-2 py-0.5 text-[11px] font-medium text-zinc-400 hover:text-white border border-transparent transition';
      }
    }
    if (typeof syncEqToLocalPlayer === 'function') syncEqToLocalPlayer();
    return true;
  } finally {
    isRestoringLastEq = false;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && typeof scheduleSaveLastActiveEq === 'function') {
    scheduleSaveLastActiveEq(true);
  }
});
window.addEventListener('pagehide', () => {
  if (typeof scheduleSaveLastActiveEq === 'function') {
    scheduleSaveLastActiveEq(true);
  }
  if (Canonics.DemoTracks && typeof Canonics.DemoTracks.revokeAll === 'function') {
    Canonics.DemoTracks.revokeAll();
  }
});

window.addEventListener('load', () => {
  const restoredLast = restoreLastActiveEq();
  refreshGlobalEqUI();
  renderAll();
  const builtin = BUILTIN_TRACKS[state.track];
  if (builtin) {
    document.getElementById('custom-audio-title').textContent = builtin.title;
  }
  updateCustomAudioBarVisibility();
  switchStep(4);
});

// =========================================================================
// ON-DEVICE PERSONAL PRIOR UI & DEVICE SWITCHER (v2.4.2)
// =========================================================================
function renderPersonalPriorPanel() {
  const lblEl = document.getElementById('pp-device-label');
  const badgeEl = document.getElementById('pp-status-badge');
  const cbEnabled = document.getElementById('pp-toggle-enabled');
  const cbWarm = document.getElementById('pp-toggle-warm');
  const axisGrid = document.getElementById('pp-axis-grid');
  const btnApplyWarm = document.getElementById('btn-pp-apply-warm');
  if (!lblEl || !badgeEl) return;

  const ctx = getActiveHeadphoneContext();
  const slot = Canonics.Bayesian.getPersonalPriorState().slots[ctx.key];
  const sessions = slot ? (slot.sessions || 0) : 0;

  if (ctx.isSpeaker) {
    lblEl.textContent = `外放裝置：${ctx.name}`;
    badgeEl.textContent = '外放喇叭 · 已自動暫停學習';
    badgeEl.className = 'text-[11px] text-amber-300';
  } else {
    const tag = ctx.isManual ? '手動槽位' : '自動偵測';
    lblEl.textContent = `目前耳機：${ctx.name}（${tag}）`;
    if (!Canonics.Bayesian.getPersonalPriorState().enabled) {
      badgeEl.textContent = '本機學習已暫停';
      badgeEl.className = 'text-[11px] text-zinc-500';
    } else if (sessions > 0) {
      badgeEl.textContent = `已累積 ${sessions} 場有效學習`;
      badgeEl.className = 'text-[11px] text-emerald-300';
    } else {
      badgeEl.textContent = '此耳機尚未累積資料（獨立隔離）';
      badgeEl.className = 'text-[11px] text-zinc-400';
    }
  }

  if (cbEnabled) cbEnabled.checked = !!Canonics.Bayesian.getPersonalPriorState().enabled;
  if (cbWarm) cbWarm.checked = !!Canonics.Bayesian.getPersonalPriorState().warmStart;

  let anyWarmReady = false;
  if (axisGrid) {
    axisGrid.innerHTML = PP_AXES.map((ax) => {
      const info = getSlotAxisPrior(ctx.key, ax);
      const confPct = Math.round(Math.max(0, Math.min(100, ((PP_FACTORY_SIGMA - info.sigma) / (PP_FACTORY_SIGMA - PP_SIGMA_MIN)) * 100)));
      const warmOff = computeWarmStartOffset(info);
      if (Math.abs(warmOff) >= 0.15) anyWarmReady = true;
      const signStr = info.mu > 0.05 ? '+' : '';
      const streakBadge = Math.abs(info.streak) > 0 ? ' · 觀望中' : '';
      return `<div class="rounded-lg bg-[#141418] border border-white/10 px-2 py-1.5">
        <div class="flex items-center justify-between text-zinc-400">
          <span>${AXIS_META[ax]}</span>
          <span class="font-mono text-zinc-200">${signStr}${info.mu.toFixed(1)}</span>
        </div>
        <div class="mt-1 h-1 w-full rounded-full bg-zinc-800 overflow-hidden">
          <div class="h-full bg-rose-400" style="width:${confPct}%"></div>
        </div>
        <div class="mt-0.5 text-[10px] text-zinc-500">信心 ${confPct}%${streakBadge}</div>
      </div>`;
    }).join('');
  }
  if (btnApplyWarm) {
    btnApplyWarm.disabled = !anyWarmReady || ctx.isSpeaker || !Canonics.Bayesian.getPersonalPriorState().enabled;
  }
  renderPersonalDeviceList();
}

function renderPersonalDeviceList() {
  const listEl = document.getElementById('pp-device-list');
  if (!listEl) return;
  const active = getActiveHeadphoneContext();
  const items = [
    { key: '__auto__', name: `自動偵測（${Canonics.Bayesian.getDetectedAudioDevice().name}）`, isAuto: true }
  ];
  const seen = new Set();
  (Canonics.Bayesian.getPersonalPriorState().customDevices || []).forEach((d) => {
    if (d && d.key && !seen.has(d.key)) {
      seen.add(d.key);
      items.push({ key: d.key, name: d.name, isAuto: false });
    }
  });
  Object.keys(Canonics.Bayesian.getPersonalPriorState().slots || {}).forEach((k) => {
    if (!seen.has(k) && k !== Canonics.Bayesian.getDetectedAudioDevice().key) {
      seen.add(k);
      items.push({ key: k, name: Canonics.Bayesian.getPersonalPriorState().slots[k].label || k, isAuto: false });
    }
  });

  listEl.innerHTML = '';
  items.forEach((it) => {
    const isSelected = it.isAuto ? !active.isManual : (active.isManual && active.key === it.key);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = isSelected
      ? 'rounded-full bg-rose-500 text-white px-2.5 py-1 text-[11px] font-semibold transition'
      : 'rounded-full bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-white/15 px-2.5 py-1 text-[11px] transition';
    btn.textContent = it.name;
    btn.addEventListener('click', () => {
      if (it.isAuto) {
        Canonics.Bayesian.getPersonalPriorState().manualDevice = null;
      } else {
        Canonics.Bayesian.getPersonalPriorState().manualDevice = { key: it.key, name: it.name };
      }
      savePersonalPriorState();
      state.axisBayes = createFreshAxisBayes();
      renderPersonalPriorPanel();
      showToast(`已切換耳機槽位：${getActiveHeadphoneContext().name}`);
    });
    listEl.appendChild(btn);
  });
}

function applyWarmStartToCurrentEq() {
  const ctx = getActiveHeadphoneContext();
  if (ctx.isSpeaker || !Canonics.Bayesian.getPersonalPriorState().enabled) return;
  const delta = new Array(10).fill(0);
  let appliedCount = 0;
  PP_AXES.forEach((ax) => {
    const info = getSlotAxisPrior(ctx.key, ax);
    const x0 = computeWarmStartOffset(info);
    if (Math.abs(x0) >= 0.15) {
      const vec = ORTHO_AXIS_VECTORS[ax];
      for (let i = 0; i < 10; i++) delta[i] += x0 * vec[i];
      appliedCount += 1;
    }
  });
  if (appliedCount === 0) {
    showToast('此耳機尚無足夠信心的個人先驗可套用');
    return;
  }
  pushUndoSnapshot(createUndoSnapshot(`套用個人起點：${ctx.name}`, '個人先驗', 1.0, false));
  const baseRef = (Array.isArray(state.baseGains) && state.baseGains.length === 10) ? state.baseGains : state.gains;
  state.gains = baseRef.map((g, i) => Number(Math.max(-12, Math.min(12, g + delta[i])).toFixed(2)));
  state.axisBayes = createFreshAxisBayes();
  PP_AXES.forEach((ax) => {
    const info = getSlotAxisPrior(ctx.key, ax);
    const x0 = computeWarmStartOffset(info);
    if (state.axisBayes[ax]) {
      state.axisBayes[ax].x = x0;
      state.axisBayes[ax].eqX = x0;
    }
  });
  applyAudioParameters();
  renderAll();
  if (typeof scheduleSaveLastActiveEq === 'function') scheduleSaveLastActiveEq(true);
  showToast(`已套用「${ctx.name}」的個人聽感起點`);
}

(function bindPersonalPriorEvents() {
  const btnSwitch = document.getElementById('btn-pp-switch-device');
  const btnClosePicker = document.getElementById('btn-pp-close-picker');
  const picker = document.getElementById('pp-device-picker');
  const btnDrawer = document.getElementById('btn-pp-toggle-drawer');
  const drawer = document.getElementById('pp-drawer');
  const btnAdd = document.getElementById('btn-pp-add-device');
  const inpCustom = document.getElementById('pp-custom-device-input');
  const cbEnabled = document.getElementById('pp-toggle-enabled');
  const cbWarm = document.getElementById('pp-toggle-warm');
  const btnApplyWarm = document.getElementById('btn-pp-apply-warm');
  const btnClearSlot = document.getElementById('btn-pp-clear-slot');
  const btnResetAll = document.getElementById('btn-pp-reset-all');

  if (btnSwitch && picker) {
    btnSwitch.addEventListener('click', () => {
      refreshNativeAudioDevice();
      picker.classList.toggle('hidden');
      renderPersonalDeviceList();
    });
  }
  if (btnClosePicker && picker) {
    btnClosePicker.addEventListener('click', () => picker.classList.add('hidden'));
  }
  if (btnDrawer && drawer) {
    btnDrawer.addEventListener('click', () => {
      drawer.classList.toggle('hidden');
      renderPersonalPriorPanel();
    });
  }
  if (btnAdd && inpCustom) {
    btnAdd.addEventListener('click', () => {
      const name = (inpCustom.value || '').trim().slice(0, 40);
      if (!name) {
        showToast('請輸入耳機名稱');
        return;
      }
      const key = 'manual:' + name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, '_');
      if (!Canonics.Bayesian.getPersonalPriorState().customDevices.some((d) => d.key === key)) {
        Canonics.Bayesian.getPersonalPriorState().customDevices.unshift({ key, name });
        Canonics.Bayesian.getPersonalPriorState().customDevices = Canonics.Bayesian.getPersonalPriorState().customDevices.slice(0, 16);
      }
      Canonics.Bayesian.getPersonalPriorState().manualDevice = { key, name };
      inpCustom.value = '';
      savePersonalPriorState();
      state.axisBayes = createFreshAxisBayes();
      renderPersonalPriorPanel();
      showToast(`已新增並切換耳機槽位：${name}`);
    });
  }
  if (cbEnabled) {
    cbEnabled.addEventListener('change', () => {
      Canonics.Bayesian.getPersonalPriorState().enabled = cbEnabled.checked;
      savePersonalPriorState();
      state.axisBayes = createFreshAxisBayes();
      renderPersonalPriorPanel();
      showToast(cbEnabled.checked ? '已啟用本機個人先驗學習' : '已暫停本機個人先驗學習');
    });
  }
  if (cbWarm) {
    cbWarm.addEventListener('change', () => {
      Canonics.Bayesian.getPersonalPriorState().warmStart = cbWarm.checked;
      savePersonalPriorState();
      renderPersonalPriorPanel();
      showToast(cbWarm.checked ? '已開啟個人起點（暖啟動）' : '已關閉暖啟動（維持零偏移被動先驗）');
    });
  }
  if (btnApplyWarm) {
    btnApplyWarm.addEventListener('click', applyWarmStartToCurrentEq);
  }
  if (btnClearSlot) {
    btnClearSlot.addEventListener('click', () => {
      const ctx = getActiveHeadphoneContext();
      if (Canonics.Bayesian.getPersonalPriorState().slots[ctx.key]) {
        delete Canonics.Bayesian.getPersonalPriorState().slots[ctx.key];
        savePersonalPriorState();
        state.axisBayes = createFreshAxisBayes();
        renderPersonalPriorPanel();
        showToast(`已清除「${ctx.name}」的個人學習紀錄`);
      } else {
        showToast('此耳機目前沒有可清除的學習紀錄');
      }
    });
  }
  if (btnResetAll) {
    btnResetAll.addEventListener('click', () => {
      Canonics.Bayesian.setPersonalPriorState(createDefaultPersonalPriorState());
      savePersonalPriorState();
      state.axisBayes = createFreshAxisBayes();
      renderPersonalPriorPanel();
      showToast('已重置全部耳機的本機個人學習紀錄');
    });
  }

  window.onNativeAudioDeviceChanged = function () {
    refreshNativeAudioDevice();
    if (!Canonics.Bayesian.getPersonalPriorState().manualDevice) {
      state.axisBayes = createFreshAxisBayes();
    }
    renderPersonalPriorPanel();
  };

  refreshNativeAudioDevice();
  state.axisBayes = createFreshAxisBayes();
  renderPersonalPriorPanel();
})();

})();
