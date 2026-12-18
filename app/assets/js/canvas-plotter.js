/* Canonics Canvas Plotter, Pre-EQ Track Suitability Analyzer & Segment Loop Engine (v2.5.0) */
(function (root) {
  'use strict';
  const Canonics = root.Canonics = root.Canonics || {};

  function create(deps) {
    const { state, audio, formatTime, showToast } = deps;
    const {
      FREQS, FREQ_LABELS, PLOT_GRID, K_WEIGHTS, K_WEIGHT_SUM, A_WEIGHTS, A_WEIGHT_SUM,
      biquadPeakingDb, computeCascadeCurve, analyzeEQ
    } = Canonics.DSP;

// =========================================================================
// 6. CANVAS PLOTTER (Frequency Response + Real-Time Spectrum)
// =========================================================================
const canvas = document.getElementById('eq-canvas');
const ctx2d = canvas.getContext('2d');
let rafId = null;

function resizeCanvas() {
  const rect = canvas.parentElement.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(300, Math.floor(rect.width * dpr));
  canvas.height = Math.max(160, Math.floor(rect.height * dpr));
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function freqToX(freq, width, padL, padR) {
  const logMin = Math.log10(20);
  const logMax = Math.log10(20000);
  const t = (Math.log10(Math.max(20, Math.min(20000, freq))) - logMin) / (logMax - logMin);
  return padL + t * (width - padL - padR);
}

function dbToY(db, height, padT, padB) {
  const clamped = Math.max(-12, Math.min(12, db));
  const t = (12 - clamped) / 24;
  return padT + t * (height - padT - padB);
}

function drawPlot() {
  const rect = canvas.parentElement.getBoundingClientRect();
  const w = rect.width;
  const h = rect.height;
  const padL = 42, padR = 16, padT = 34, padB = 26;

  ctx2d.clearRect(0, 0, w, h);

  // Background grid (dB horizontal lines)
  ctx2d.lineWidth = 1;
  ctx2d.font = '10px Inter, sans-serif';
  const dbTicks = [-12, -6, 0, 6, 12];
  for (const db of dbTicks) {
    const y = dbToY(db, h, padT, padB);
    ctx2d.strokeStyle = db === 0 ? 'rgba(148, 163, 184, 0.35)' : 'rgba(148, 163, 184, 0.1)';
    ctx2d.beginPath();
    ctx2d.moveTo(padL, y);
    ctx2d.lineTo(w - padR, y);
    ctx2d.stroke();

    ctx2d.fillStyle = db === 0 ? '#94a3b8' : '#64748b';
    ctx2d.textAlign = 'right';
    ctx2d.textBaseline = 'middle';
    ctx2d.fillText((db > 0 ? '+' : '') + db + 'dB', padL - 6, y);
  }

  // Vertical frequency grid lines
  for (let i = 0; i < FREQS.length; i++) {
    const x = freqToX(FREQS[i], w, padL, padR);
    ctx2d.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx2d.beginPath();
    ctx2d.moveTo(x, padT);
    ctx2d.lineTo(x, h - padB);
    ctx2d.stroke();

    ctx2d.fillStyle = '#64748b';
    ctx2d.textAlign = 'center';
    ctx2d.textBaseline = 'top';
    ctx2d.fillText(FREQ_LABELS[i], x, h - padB + 6);
  }

  // Live FFT Spectrum overlay if playing
  if (state.isPlaying && audio.analyser && audio.ctx) {
    const bins = audio.analyser.frequencyBinCount;
    const freqData = new Uint8Array(bins);
    audio.analyser.getByteFrequencyData(freqData);
    const nyquist = audio.ctx.sampleRate / 2;

    ctx2d.beginPath();
    ctx2d.moveTo(padL, h - padB);
    for (let i = 0; i < PLOT_GRID.length; i += 2) {
      const f = PLOT_GRID[i];
      const binIdx = Math.min(bins - 1, Math.round((f / nyquist) * bins));
      const val = freqData[binIdx] / 255;
      const x = freqToX(f, w, padL, padR);
      const y = h - padB - val * (h - padT - padB) * 0.65;
      ctx2d.lineTo(x, y);
    }
    ctx2d.lineTo(w - padR, h - padB);
    ctx2d.closePath();
    const grad = ctx2d.createLinearGradient(0, padT, 0, h - padB);
    grad.addColorStop(0, 'rgba(244, 63, 94, 0.24)');
    grad.addColorStop(1, 'rgba(244, 63, 94, 0.02)');
    ctx2d.fillStyle = grad;
    ctx2d.fill();
  }

  const isBlindHidden = (state.screening && state.screening.active) || (state.blindTest && state.blindTest.active && !state.blindTest.revealed);

  // Base preset curve (dashed; hidden during blind screening/test to avoid visual bias)
  if (!isBlindHidden) {
    const baseCurve = computeCascadeCurve(state.baseGains, PLOT_GRID);
    ctx2d.save();
    ctx2d.setLineDash([4, 4]);
    ctx2d.strokeStyle = 'rgba(148, 163, 184, 0.42)';
    ctx2d.lineWidth = 1.5;
    ctx2d.beginPath();
    for (let i = 0; i < PLOT_GRID.length; i++) {
      const x = freqToX(PLOT_GRID[i], w, padL, padR);
      const y = dbToY(baseCurve[i], h, padT, padB);
      if (i === 0) ctx2d.moveTo(x, y);
      else ctx2d.lineTo(x, y);
    }
    ctx2d.stroke();
    ctx2d.restore();
  }

  // Optional Imported Headphone FR Overlay (raw relative to target + live post-EQ predicted FR)
  if (!isBlindHidden && state.frProfile && Array.isArray(state.frProfile.rawMinusTarget)) {
    const rawRel = state.frProfile.rawMinusTarget;
    const activeForPred = state.abMode === 'bypass' ? new Array(10).fill(0) : state.gains;
    const eqForPred = computeCascadeCurve(activeForPred, PLOT_GRID);
    // Zero-mean align predicted curve on 100 Hz - 6 kHz for clean visual comparison
    let pSum = 0, pCnt = 0;
    for (let i = 0; i < PLOT_GRID.length; i++) {
      if (PLOT_GRID[i] >= 100 && PLOT_GRID[i] <= 6000) {
        pSum += (rawRel[i] + eqForPred[i]);
        pCnt++;
      }
    }
    const pMean = pCnt > 0 ? pSum / pCnt : 0;

    // Raw FR (dashed sky blue)
    ctx2d.save();
    ctx2d.setLineDash([5, 3]);
    ctx2d.strokeStyle = 'rgba(56, 189, 248, 0.62)';
    ctx2d.lineWidth = 1.5;
    ctx2d.beginPath();
    for (let i = 0; i < PLOT_GRID.length; i++) {
      const x = freqToX(PLOT_GRID[i], w, padL, padR);
      const y = dbToY(Math.max(-12, Math.min(12, rawRel[i])), h, padT, padB);
      if (i === 0) ctx2d.moveTo(x, y);
      else ctx2d.lineTo(x, y);
    }
    ctx2d.stroke();

    // Post-EQ Predicted FR (solid emerald)
    ctx2d.setLineDash([]);
    ctx2d.strokeStyle = 'rgba(52, 211, 153, 0.85)';
    ctx2d.lineWidth = 1.8;
    ctx2d.beginPath();
    for (let i = 0; i < PLOT_GRID.length; i++) {
      const x = freqToX(PLOT_GRID[i], w, padL, padR);
      const y = dbToY(Math.max(-12, Math.min(12, (rawRel[i] + eqForPred[i]) - pMean)), h, padT, padB);
      if (i === 0) ctx2d.moveTo(x, y);
      else ctx2d.lineTo(x, y);
    }
    ctx2d.stroke();

    // Compact inline legend at top-right of plot
    ctx2d.font = '10px Inter, sans-serif';
    ctx2d.textAlign = 'right';
    ctx2d.textBaseline = 'top';
    ctx2d.fillStyle = 'rgba(52, 211, 153, 0.92)';
    ctx2d.fillText('實綠：預測FR', w - padR - 4, 8);
    ctx2d.fillStyle = 'rgba(56, 189, 248, 0.85)';
    ctx2d.fillText('虛藍：原始FR', w - padR - 74, 8);
    ctx2d.restore();
  }

  // Current EQ curve (solid glowing; hidden during blind screening or unrevealed blind test)
  const activeGains = (state.abMode === 'bypass' || isBlindHidden) ? new Array(10).fill(0) : state.gains;
  const currCurve = computeCascadeCurve(activeGains, PLOT_GRID);
  const zeroY = dbToY(0, h, padT, padB);

  ctx2d.beginPath();
  ctx2d.moveTo(freqToX(PLOT_GRID[0], w, padL, padR), zeroY);
  for (let i = 0; i < PLOT_GRID.length; i++) {
    ctx2d.lineTo(freqToX(PLOT_GRID[i], w, padL, padR), dbToY(currCurve[i], h, padT, padB));
  }
  ctx2d.lineTo(freqToX(PLOT_GRID[PLOT_GRID.length - 1], w, padL, padR), zeroY);
  ctx2d.closePath();
  const fillGrad = ctx2d.createLinearGradient(0, padT, 0, h - padB);
  fillGrad.addColorStop(0, state.abMode === 'bypass' ? 'rgba(161, 161, 170, 0.12)' : 'rgba(244, 63, 94, 0.26)');
  fillGrad.addColorStop(1, 'rgba(244, 63, 94, 0.0)');
  ctx2d.fillStyle = fillGrad;
  ctx2d.fill();

  ctx2d.strokeStyle = state.abMode === 'bypass' ? '#a1a1aa' : '#f43f5e';
  ctx2d.lineWidth = 2.5;
  ctx2d.beginPath();
  for (let i = 0; i < PLOT_GRID.length; i++) {
    const x = freqToX(PLOT_GRID[i], w, padL, padR);
    const y = dbToY(currCurve[i], h, padT, padB);
    if (i === 0) ctx2d.moveTo(x, y);
    else ctx2d.lineTo(x, y);
  }
  ctx2d.stroke();

  // Band anchor dots
  for (let i = 0; i < FREQS.length; i++) {
    const x = freqToX(FREQS[i], w, padL, padR);
    const y = dbToY(activeGains[i], h, padT, padB);
    ctx2d.beginPath();
    ctx2d.arc(x, y, 4, 0, Math.PI * 2);
    ctx2d.fillStyle = state.abMode === 'bypass' ? '#71717a' : '#ffe4e6';
    ctx2d.fill();
    ctx2d.lineWidth = 2;
    ctx2d.strokeStyle = (state.abMode === 'bypass' || isBlindHidden) ? '#000000' : '#e11d48';
    ctx2d.stroke();
  }

  if (!isBlindHidden && state.abMode === 'bypass') {
    ctx2d.save();
    const compactBp = w < 460;
    const bpMsg = compactBp ? '原聲對比 (Bypass) 中：EQ 暫停' : '目前為原聲對比 (Bypass)：EQ 暫時停用（點「當前 EQ」或微調即可恢復）';
    ctx2d.font = compactBp ? '600 11px Inter, sans-serif' : '600 12px Inter, sans-serif';
    const tw = ctx2d.measureText(bpMsg).width;
    const bw = Math.min(w - padL - padR - 12, tw + 24);
    const bh = 28;
    const bx = padL + (w - padL - padR - bw) / 2;
    const by = padT + (h - padT - padB - bh) / 2 - 22;
    ctx2d.fillStyle = 'rgba(20, 20, 24, 0.92)';
    ctx2d.strokeStyle = 'rgba(251, 191, 36, 0.55)';
    ctx2d.lineWidth = 1;
    ctx2d.beginPath();
    if (ctx2d.roundRect) ctx2d.roundRect(bx, by, bw, bh, 8);
    else ctx2d.rect(bx, by, bw, bh);
    ctx2d.fill();
    ctx2d.stroke();
    ctx2d.fillStyle = '#fde68a';
    ctx2d.textAlign = 'center';
    ctx2d.textBaseline = 'middle';
    ctx2d.fillText(bpMsg, bx + bw / 2, by + bh / 2, bw - 12);
    ctx2d.restore();
  }

  if (isBlindHidden) {
    ctx2d.save();
    const compact = w < 460;
    const msg = state.screening && state.screening.active
      ? (compact ? '快篩盲選中：曲線已隱藏，請比較 A / B' : '聽感快篩盲選中：曲線已暫時隱藏，純靠耳朵比較 A 與 B')
      : (compact ? '盲測進行中：曲線已隱藏，請比較 A / B' : 'A/B 盲測進行中：曲線已暫時隱藏，純靠耳朵比較 A 與 B');
    ctx2d.font = compact ? '600 11px Inter, sans-serif' : '600 12px Inter, sans-serif';
    const tw = ctx2d.measureText(msg).width;
    const bw = Math.min(w - padL - padR - 12, tw + 24);
    const bh = 30;
    const bx = padL + (w - padL - padR - bw) / 2;
    const by = padT + (h - padT - padB - bh) / 2 - 22;
    ctx2d.fillStyle = 'rgba(15, 23, 42, 0.88)';
    ctx2d.strokeStyle = 'rgba(129, 140, 248, 0.55)';
    ctx2d.lineWidth = 1;
    ctx2d.beginPath();
    if (ctx2d.roundRect) {
      ctx2d.roundRect(bx, by, bw, bh, 8);
    } else {
      ctx2d.rect(bx, by, bw, bh);
    }
    ctx2d.fill();
    ctx2d.stroke();
    ctx2d.fillStyle = '#c7d2fe';
    ctx2d.textAlign = 'center';
    ctx2d.textBaseline = 'middle';
    ctx2d.fillText(msg, bx + bw / 2, by + bh / 2, bw - 12);
    ctx2d.restore();
  }
}

// =========================================================================
// 6B. REAL-TIME PRE-EQ LOCAL TRACK SUITABILITY ANALYZER (Zero Extra RAM)
// =========================================================================
const trackHealth = {
  status: 'idle', // 'idle' | 'analyzing' | 'good' | 'warn' | 'poor'
  elapsedMs: 0,
  lastTs: 0,
  totalFrames: 0,
  activeFrames: 0,
  sumSqActive: 0,
  totalSamplesActive: 0,
  maxPeakAbs: 0,
  clippedSamples: 0,
  totalSamplesAll: 0,
  bassPowerSum: 0,
  midPowerSum: 0,
  airPowerSum: 0,
  lastUiUpdateMs: 0,
  summaryText: ''
};

function resetTrackHealth(reasonMsg) {
  trackHealth.status = 'idle';
  trackHealth.elapsedMs = 0;
  trackHealth.lastTs = 0;
  trackHealth.totalFrames = 0;
  trackHealth.activeFrames = 0;
  trackHealth.sumSqActive = 0;
  trackHealth.totalSamplesActive = 0;
  trackHealth.maxPeakAbs = 0;
  trackHealth.clippedSamples = 0;
  trackHealth.totalSamplesAll = 0;
  trackHealth.bassPowerSum = 0;
  trackHealth.midPowerSum = 0;
  trackHealth.airPowerSum = 0;
  trackHealth.lastUiUpdateMs = 0;
  trackHealth.summaryText = reasonMsg || '按下「開始試聽」後即時分析 5 秒原曲頻段與動態（不影響 EQ 且不佔額外記憶體）。';
  renderTrackHealthUI();
}

function renderTrackHealthUI() {
  const bar = document.getElementById('local-health-bar');
  const badge = document.getElementById('health-badge');
  const msg = document.getElementById('health-msg');
  if (!bar || !badge || !msg) return;

  if (state.track !== 'custom' || !state.customAudioUrl) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');

  if (trackHealth.status === 'idle') {
    badge.textContent = '曲目體檢待命';
    badge.className = 'shrink-0 rounded-md bg-zinc-900 border border-zinc-800 px-2 py-0.5 font-semibold text-zinc-300';
    msg.textContent = trackHealth.summaryText;
  } else if (trackHealth.status === 'analyzing') {
    const sec = Math.min(5, Math.floor(trackHealth.elapsedMs / 1000) + 1);
    badge.textContent = `體檢中 ${sec}/5s`;
    badge.className = 'shrink-0 rounded-md bg-rose-500/15 border border-rose-500/40 px-2 py-0.5 font-semibold text-rose-300';
    msg.textContent = '正在分析原曲（未經 EQ）的頻段覆蓋、動態餘裕與削波狀況…';
  } else if (trackHealth.status === 'good') {
    badge.textContent = '適合試聽';
    badge.className = 'shrink-0 rounded-md bg-emerald-500/15 border border-emerald-500/40 px-2 py-0.5 font-semibold text-emerald-300';
    msg.textContent = trackHealth.summaryText;
  } else if (trackHealth.status === 'warn') {
    badge.textContent = '可試聽（有提醒）';
    badge.className = 'shrink-0 rounded-md bg-amber-500/15 border border-amber-500/40 px-2 py-0.5 font-semibold text-amber-300';
    msg.textContent = trackHealth.summaryText;
  } else if (trackHealth.status === 'error') {
    badge.textContent = '格式無法解碼';
    badge.className = 'shrink-0 rounded-md bg-rose-500/15 border border-rose-500/40 px-2 py-0.5 font-semibold text-rose-300';
    msg.textContent = trackHealth.summaryText;
  } else {
    badge.textContent = '建議換段／換曲';
    badge.className = 'shrink-0 rounded-md bg-rose-500/15 border border-rose-500/40 px-2 py-0.5 font-semibold text-rose-300';
    msg.textContent = trackHealth.summaryText;
  }
}

function evaluateTrackHealthMetrics(m) {
  const issues = [];
  let severity = 'good';

  if (Number.isFinite(m.duration) && m.duration > 0 && m.duration < 20) {
    issues.push(`曲目偏短（${Math.round(m.duration)} 秒），可能來不及反覆 A/B 對比`);
    severity = 'warn';
  }

  const activeRatio = m.totalFrames > 0 ? m.activeFrames / m.totalFrames : 0;
  const activeRms = m.totalSamplesActive > 0 ? Math.sqrt(m.sumSqActive / m.totalSamplesActive) : 0;
  const activeRmsDb = 20 * Math.log10(Math.max(activeRms, 1e-7));

  if (activeRatio < 0.25 || activeRmsDb < -38) {
    return {
      status: 'poor',
      summary: '當前段落音量過低或接近靜音，請拖動進度條到人聲與鼓點齊全的副歌段再點「重測此段」。'
    };
  }

  const midPow = Math.max(m.midPowerSum / Math.max(1, m.activeFrames), 1e-12);
  const bassPow = Math.max(m.bassPowerSum / Math.max(1, m.activeFrames), 1e-12);
  const airPow = Math.max(m.airPowerSum / Math.max(1, m.activeFrames), 1e-12);

  const bassRelDb = 10 * Math.log10(bassPow / midPow);
  const airRelDb = 10 * Math.log10(airPow / midPow);

  const peakDb = 20 * Math.log10(Math.max(m.maxPeakAbs, 1e-7));
  const crestDb = peakDb - activeRmsDb;
  const clippedRatio = m.totalSamplesAll > 0 ? m.clippedSamples / m.totalSamplesAll : 0;

  if (bassRelDb < -12.0) {
    issues.push(`極低頻能量偏少（${bassRelDb.toFixed(0)} dB），微調低頻可能較無感`);
    severity = 'warn';
  }
  if (airRelDb < -16.0) {
    issues.push(`8k–16k Hz 高頻泛音偏弱（${airRelDb.toFixed(0)} dB），調空氣感可能不明顯`);
    severity = 'warn';
  }
  if (clippedRatio > 0.002) {
    issues.push('原檔偵測到數位削波，可能干擾高頻細節判斷');
    severity = 'poor';
  } else if (crestDb < 6.0 && activeRmsDb > -14) {
    issues.push(`動態壓縮偏重（波峰因數 ${crestDb.toFixed(1)} dB），細微 EQ 差異較難分辨`);
    if (severity === 'good') severity = 'warn';
  }

  if (issues.length === 0) {
    return {
      status: 'good',
      summary: `原曲頻段覆蓋完整、動態健康（波峰因數 ${crestDb.toFixed(1)} dB），非常適合作為 A/B 調音參考。`
    };
  }
  return {
    status: severity,
    summary: issues.join('；') + '（不影響播放，可拖至副歌重測或搭配內建曲目交叉驗證）。'
  };
}

function sampleLocalTrackHealth(nowTs) {
  if (state.track !== 'custom' || !state.isPlaying || !audio.rawAnalyser || !audio.ctx || !audio.mediaEl) return;
  if (audio.isSeeking || audio.mediaEl.paused || audio.mediaEl.readyState < 2) {
    trackHealth.lastTs = 0;
    return;
  }
  if (trackHealth.status === 'good' || trackHealth.status === 'warn' || trackHealth.status === 'poor' || trackHealth.status === 'error') return;
  if (!audio.rawAnalyser.getFloatTimeDomainData || !audio.rawAnalyser.getFloatFrequencyData) return;

  if (trackHealth.status === 'idle') {
    trackHealth.status = 'analyzing';
    trackHealth.lastTs = nowTs;
    renderTrackHealthUI();
  }

  const dt = trackHealth.lastTs > 0 ? Math.min(120, Math.max(0, nowTs - trackHealth.lastTs)) : 16;
  trackHealth.lastTs = nowTs;
  trackHealth.elapsedMs += dt;

  audio.rawAnalyser.getFloatTimeDomainData(audio.rawTimeBuf);
  audio.rawAnalyser.getFloatFrequencyData(audio.rawFreqBuf);

  const timeBuf = audio.rawTimeBuf;
  let frameSq = 0;
  let framePeak = 0;
  let frameClip = 0;
  for (let i = 0; i < timeBuf.length; i++) {
    const s = timeBuf[i];
    const a = Math.abs(s);
    frameSq += s * s;
    if (a > framePeak) framePeak = a;
    if (a >= 0.992) frameClip++;
  }
  const frameRms = Math.sqrt(frameSq / timeBuf.length);
  const frameRmsDb = 20 * Math.log10(Math.max(frameRms, 1e-7));

  trackHealth.totalFrames += 1;
  trackHealth.totalSamplesAll += timeBuf.length;
  trackHealth.clippedSamples += frameClip;
  if (framePeak > trackHealth.maxPeakAbs) trackHealth.maxPeakAbs = framePeak;

  if (frameRmsDb > -45) {
    trackHealth.activeFrames += 1;
    trackHealth.sumSqActive += frameSq;
    trackHealth.totalSamplesActive += timeBuf.length;

    const binHz = audio.ctx.sampleRate / audio.rawAnalyser.fftSize;
    const freqBuf = audio.rawFreqBuf;
    let bPow = 0, mPow = 0, aPow = 0;
    for (let i = 1; i < freqBuf.length; i++) {
      const f = i * binHz;
      if (f > 16000) break;
      const db = freqBuf[i];
      if (!Number.isFinite(db) || db <= -120) continue;
      const p = Math.pow(10, db / 10);
      if (f >= 35 && f <= 140) bPow += p;
      else if (f >= 300 && f <= 3000) mPow += p;
      else if (f >= 8000 && f <= 16000) aPow += p;
    }
    trackHealth.bassPowerSum += bPow;
    trackHealth.midPowerSum += mPow;
    trackHealth.airPowerSum += aPow;
  }

  if (trackHealth.elapsedMs >= 5000) {
    const result = evaluateTrackHealthMetrics({
      duration: audio.mediaEl.duration,
      totalFrames: trackHealth.totalFrames,
      activeFrames: trackHealth.activeFrames,
      sumSqActive: trackHealth.sumSqActive,
      totalSamplesActive: trackHealth.totalSamplesActive,
      maxPeakAbs: trackHealth.maxPeakAbs,
      clippedSamples: trackHealth.clippedSamples,
      totalSamplesAll: trackHealth.totalSamplesAll,
      bassPowerSum: trackHealth.bassPowerSum,
      midPowerSum: trackHealth.midPowerSum,
      airPowerSum: trackHealth.airPowerSum
    });
    trackHealth.status = result.status;
    trackHealth.summaryText = result.summary;
    renderTrackHealthUI();
  } else if (nowTs - trackHealth.lastUiUpdateMs > 450) {
    trackHealth.lastUiUpdateMs = nowTs;
    renderTrackHealthUI();
  }
}

// =========================================================================
// 6C. A-B / 15-SECOND SEGMENT LOOP ENGINE (High-Precision rAF Guarded)
// =========================================================================
const segmentLoop = {
  mode: 'idle', // 'idle' | 'markA' | 'active'
  start: 0,
  end: 0,
  lastJumpTs: 0
};

function computeQuick15sRange(currentSec, durationSec) {
  if (!Number.isFinite(durationSec) || durationSec < 2.5) return null;
  const safeCur = Number.isFinite(currentSec) ? Math.max(0, Math.min(durationSec - 0.15, currentSec)) : 0;
  const span = Math.min(15, Math.max(2.0, durationSec - 0.3));
  let end = Math.min(durationSec - 0.15, safeCur + span);
  let start = Math.max(0, end - span);
  if (end - start < 1.5) return null;
  return { start, end };
}

function computeCustomABRange(aSec, bSec, durationSec) {
  if (!Number.isFinite(durationSec) || durationSec < 2.5) return null;
  const s = Math.max(0, Math.min(durationSec - 0.15, Math.min(aSec, bSec)));
  const e = Math.max(0, Math.min(durationSec - 0.15, Math.max(aSec, bSec)));
  if (e - s < 1.5) return null;
  return { start: s, end: e };
}

function renderSegmentLoopUI() {
  const pill = document.getElementById('loop-status-pill');
  const btn15 = document.getElementById('btn-loop-15s');
  const btnAB = document.getElementById('btn-loop-ab');
  const hl = document.getElementById('loop-range-highlight');
  if (!pill || !btn15 || !btnAB || !hl) return;

  const dur = audio.mediaEl && Number.isFinite(audio.mediaEl.duration) ? audio.mediaEl.duration : 0;

  if (segmentLoop.mode === 'idle') {
    pill.classList.add('hidden');
    hl.classList.add('hidden');
    btn15.textContent = '鎖定 15s';
    btn15.className = 'rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 px-2 py-0.5 text-[11px] text-rose-300 transition';
    btnAB.textContent = '設 A 點';
    btnAB.className = 'rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300 transition';
  } else if (segmentLoop.mode === 'markA') {
    pill.textContent = `起點 A：${formatTime(segmentLoop.start)}`;
    pill.className = 'rounded-md bg-amber-500/15 border border-amber-500/40 px-2 py-0.5 text-[10px] font-mono font-medium text-amber-300';
    hl.classList.add('hidden');
    btn15.textContent = '鎖定 15s';
    btn15.className = 'rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 px-2 py-0.5 text-[11px] text-rose-300 transition';
    btnAB.textContent = '設 B 點';
    btnAB.className = 'rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 px-2 py-0.5 text-[11px] font-semibold text-amber-200 transition';
  } else {
    pill.textContent = `循環 ${formatTime(segmentLoop.start)}–${formatTime(segmentLoop.end)}`;
    pill.className = 'rounded-md bg-emerald-500/15 border border-emerald-500/40 px-2 py-0.5 text-[10px] font-mono font-medium text-emerald-300';
    btn15.textContent = '解除循環';
    btn15.className = 'rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/50 px-2 py-0.5 text-[11px] font-semibold text-emerald-200 transition';
    btnAB.textContent = '取消 A-B';
    btnAB.className = 'rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300 transition';

    if (dur > 0) {
      const leftPct = Math.max(0, Math.min(100, (segmentLoop.start / dur) * 100));
      const widthPct = Math.max(0.5, Math.min(100 - leftPct, ((segmentLoop.end - segmentLoop.start) / dur) * 100));
      hl.style.left = `${leftPct.toFixed(2)}%`;
      hl.style.width = `${widthPct.toFixed(2)}%`;
      hl.classList.remove('hidden');
    } else {
      hl.classList.add('hidden');
    }
  }
}

function clearSegmentLoop(notify = false) {
  const wasActive = segmentLoop.mode !== 'idle';
  segmentLoop.mode = 'idle';
  segmentLoop.start = 0;
  segmentLoop.end = 0;
  segmentLoop.lastJumpTs = 0;
  renderSegmentLoopUI();
  if (notify && wasActive) {
    showToast('已解除段落循環，恢復整首播放');
  }
}

function enforceSegmentLoop(nowTs) {
  if (segmentLoop.mode !== 'active' || !state.isPlaying || !audio.mediaEl || audio.isSeeking) return;
  if (state.track === 'pink' || audio.mediaEl.paused || audio.mediaEl.seeking) return;
  if (nowTs - segmentLoop.lastJumpTs < 250) return;

  const cur = audio.mediaEl.currentTime;
  if (cur >= segmentLoop.end || cur < segmentLoop.start - 0.5) {
    segmentLoop.lastJumpTs = nowTs;
    audio.mediaEl.currentTime = segmentLoop.start;
  }
}

function startRenderLoop() {
  if (rafId) cancelAnimationFrame(rafId);
  const loop = (ts) => {
    const nowTs = ts || performance.now();
    drawPlot();
    if (state.isPlaying) {
      enforceSegmentLoop(nowTs);
      sampleLocalTrackHealth(nowTs);
      rafId = requestAnimationFrame(loop);
    } else {
      rafId = null;
    }
  };
  rafId = requestAnimationFrame(loop);
}



    return {
      resizeCanvas, drawPlot,
      trackHealth, resetTrackHealth, renderTrackHealthUI,
      segmentLoop, computeQuick15sRange, computeCustomABRange,
      renderSegmentLoopUI, clearSegmentLoop, startRenderLoop
    };
  }

  Canonics.CanvasPlotter = { create };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Canonics.CanvasPlotter;
  }
})(typeof window !== 'undefined' ? window : globalThis);
