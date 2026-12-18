/* Canonics Headphone FR Parser & 5-Stage 10-Band Auto-Fit Engine (DOM-free, Browser + Node.js UMD) */
(function (root) {
  'use strict';
  const Canonics = root.Canonics = root.Canonics || {};
  const DSP = Canonics.DSP || (typeof require === 'function' ? require('./dsp-core.js') : null);
  if (!DSP) throw new Error('Canonics.DSP must be loaded before fr-fitting.js');
  const { FREQS, Q_OCTAVE, PLOT_GRID, getActiveSampleRate, biquadPeakingDb, computeCascadeCurve, analyzeEQ } = DSP;

// =========================================================================
// 3B. HEADPHONE FR PARSER & 5-STAGE 10-BAND AUTO-FIT ENGINE (v2.2.0)
// =========================================================================
const FR_PROFILE_STORAGE_KEY = 'canonics_fr_profile_v1';

// Standard reference targets (log-frequency knots in Hz -> relative dB)
const FR_TARGET_KNOTS = {
  harman_ie: {
    name: 'Harman IE 2019',
    knots: [
      [20, 9.02], [25, 9.13], [31.5, 9.11], [40, 8.82], [50, 8.07], [63, 6.97],
      [80, 5.62], [100, 4.2], [125, 2.86], [160, 1.52], [200, 0.46], [250, -0.17],
      [315, -0.3], [400, -0.19], [500, 0.0], [630, 0.31], [800, 0.78], [1000, 1.4],
      [1250, 2.58], [1600, 4.5], [2000, 7.24], [2500, 9.7], [3000, 10.73], [3500, 10.75],
      [4000, 10.32], [5000, 9.12], [6000, 8.2], [7000, 6.78], [8000, 5.02], [10000, 0.54],
      [12500, -3.96], [16000, -8.81], [20000, -19.2]
    ]
  },
  harman_oe: {
    name: 'Harman OE 2018',
    knots: [
      [20, 4.71], [25, 4.87], [31.5, 4.78], [40, 4.55], [50, 4.17], [63, 3.6],
      [80, 2.85], [100, 1.89], [125, 0.77], [160, -0.31], [200, -1.09], [250, -1.17],
      [315, -0.69], [400, -0.28], [500, 0.0], [630, 0.4], [800, 0.67], [1000, 0.85],
      [1250, 1.7], [1600, 3.48], [2000, 6.14], [2500, 8.24], [3000, 9.18], [3500, 9.42],
      [4000, 9.06], [5000, 7.29], [6000, 5.99], [7000, 4.63], [8000, 3.29], [10000, 0.08],
      [12500, -4.17], [16000, -8.35], [20000, -22.07]
    ]
  },
  jm1_10db: {
    name: 'JM-1 + 10 dB tilt',
    knots: [
      [20, 2.56], [25, 2.24], [31.5, 1.91], [40, 1.56], [50, 1.24], [63, 0.91],
      [80, 0.56], [100, 0.24], [125, 0.11], [160, -0.04], [200, -0.17], [250, -0.28],
      [315, -0.31], [400, -0.26], [500, 0.0], [630, 0.39], [800, 0.55], [1000, 1.01],
      [1250, 2.13], [1600, 3.9], [2000, 6.95], [2500, 10.85], [3000, 10.96], [3500, 9.58],
      [4000, 7.87], [5000, 5.19], [6000, 4.0], [7000, 3.55], [8000, 3.42], [10000, 0.34],
      [12500, -2.92], [16000, -6.42], [20000, -10.21]
    ]
  },
  df_tilt: {
    name: '中性擴散場',
    knots: [
      [20, 3.2], [40, 2.4], [80, 1.6], [160, 0.8], [320, 0.2], [500, 0.0],
      [1000, 0.0], [1500, 1.6], [2000, 3.8], [2700, 6.8], [3200, 7.2],
      [4000, 5.2], [5000, 3.5], [6000, 2.4], [8000, 1.2], [10000, 0.0],
      [12500, -1.2], [16000, -2.5], [20000, -4.0]
    ]
  }
};

const FR_LOG2_GRID = PLOT_GRID.map((f) => Math.log2(f));

// Stage 3: IEC 60318-4 (711 Coupler) confidence weights on PLOT_GRID
const FR_CONFIDENCE_WEIGHTS = PLOT_GRID.map((f) => {
  if (f < 40) {
    const t = (Math.log2(Math.max(20, f)) - Math.log2(20)) / (Math.log2(40) - Math.log2(20));
    return 0.55 + 0.45 * Math.max(0, Math.min(1, t));
  }
  if (f <= 6000) return 1.0;
  if (f <= 10000) {
    const t = (Math.log2(f) - Math.log2(6000)) / (Math.log2(10000) - Math.log2(6000));
    return 1.0 - 0.75 * Math.max(0, Math.min(1, t));
  }
  return 0.06;
});

// Precompute unit-gain (+1 dB) RBJ basis matrix A[k][i] on PLOT_GRID for linear warm start
let _frUnitBasisCache = null;
let _frUnitBasisSr = 0;
function getFrUnitBasis() {
  const sr = getActiveSampleRate();
  if (!_frUnitBasisCache || _frUnitBasisSr !== sr) {
    _frUnitBasisCache = PLOT_GRID.map((f) => FREQS.map((fc) => biquadPeakingDb(f, fc, 1.0, Q_OCTAVE, sr)));
    _frUnitBasisSr = sr;
  }
  return _frUnitBasisCache;
}

function resampleLogLinear(srcFreqs, srcVals, dstGrid) {
  const n = srcFreqs.length;
  const srcLog = srcFreqs.map((f) => Math.log2(f));
  const out = new Array(dstGrid.length);
  let j = 0;
  for (let k = 0; k < dstGrid.length; k++) {
    const lf = Math.log2(dstGrid[k]);
    if (lf <= srcLog[0]) {
      out[k] = srcVals[0];
      continue;
    }
    if (lf >= srcLog[n - 1]) {
      out[k] = srcVals[n - 1];
      continue;
    }
    while (j < n - 2 && srcLog[j + 1] < lf) j++;
    const span = srcLog[j + 1] - srcLog[j];
    const t = span > 1e-12 ? (lf - srcLog[j]) / span : 0;
    out[k] = srcVals[j] + t * (srcVals[j + 1] - srcVals[j]);
  }
  return out;
}

function getTargetCurveOnGrid(targetId) {
  const def = FR_TARGET_KNOTS[targetId] || FR_TARGET_KNOTS.harman_ie;
  const fs = def.knots.map((p) => p[0]);
  const vs = def.knots.map((p) => p[1]);
  return resampleLogLinear(fs, vs, PLOT_GRID);
}

// Stage 1: Variable log-Gaussian smoothing (1/12 oct <=1 kHz -> 1/3 oct >=6 kHz)
function smoothVariableLogGaussian(vals, fixedOctaveFwhm) {
  const n = vals.length;
  const out = new Array(n);
  const log1k = Math.log2(1000);
  const log6k = Math.log2(6000);
  for (let i = 0; i < n; i++) {
    let fwhm;
    if (fixedOctaveFwhm) {
      fwhm = fixedOctaveFwhm;
    } else {
      const lf = FR_LOG2_GRID[i];
      if (lf <= log1k) fwhm = 1 / 12;
      else if (lf >= log6k) fwhm = 1 / 3;
      else {
        const t = (lf - log1k) / (log6k - log1k);
        fwhm = (1 / 12) + t * ((1 / 3) - (1 / 12));
      }
    }
    const sigma = fwhm / 2.354820045;
    const inv2s2 = 1 / (2 * sigma * sigma);
    let num = 0;
    let den = 0;
    const li = FR_LOG2_GRID[i];
    for (let j = 0; j < n; j++) {
      const d = FR_LOG2_GRID[j] - li;
      if (Math.abs(d) > 3.5 * sigma) continue;
      const w = Math.exp(-d * d * inv2s2);
      num += w * vals[j];
      den += w;
    }
    out[i] = den > 1e-12 ? num / den : vals[i];
  }
  return out;
}

// Stage 2: Asymmetrical bidirectional upward slope limiter (S_max = 18 dB/oct)
function applyBidirectionalSlopeLimiter(vals, maxUpSlopeDbPerOct) {
  const n = vals.length;
  const fwd = vals.slice();
  for (let i = 1; i < n; i++) {
    const dOct = FR_LOG2_GRID[i] - FR_LOG2_GRID[i - 1];
    const maxAllow = fwd[i - 1] + maxUpSlopeDbPerOct * dOct;
    if (fwd[i] > maxAllow) fwd[i] = maxAllow;
  }
  const bwd = vals.slice();
  for (let i = n - 2; i >= 0; i--) {
    const dOct = FR_LOG2_GRID[i + 1] - FR_LOG2_GRID[i];
    const maxAllow = bwd[i + 1] + maxUpSlopeDbPerOct * dOct;
    if (bwd[i] > maxAllow) bwd[i] = maxAllow;
  }
  const merged = new Array(n);
  for (let i = 0; i < n; i++) merged[i] = Math.min(fwd[i], bwd[i]);
  const smoothed = smoothVariableLogGaussian(merged, 1 / 12);
  // Replace >10 kHz error with its single mean level
  let sumHi = 0, cntHi = 0;
  for (let i = 0; i < n; i++) {
    if (PLOT_GRID[i] > 10000) { sumHi += smoothed[i]; cntHi++; }
  }
  if (cntHi > 0) {
    const meanHi = sumHi / cntHi;
    for (let i = 0; i < n; i++) {
      if (PLOT_GRID[i] > 10000) smoothed[i] = meanHi;
    }
  }
  return smoothed;
}

// Dense NxN linear solver (Gaussian elimination with partial pivoting)
function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, idx) => row.concat([b[idx]]));
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxAbs) { maxAbs = v; pivot = r; }
    }
    if (maxAbs < 1e-12) continue;
    if (pivot !== col) {
      const tmp = M[col]; M[col] = M[pivot]; M[pivot] = tmp;
    }
    const diag = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / diag;
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
    x[r] = Math.abs(M[r][r]) > 1e-12 ? s / M[r][r] : 0;
  }
  return x;
}

function parseFrText(rawText) {
  if (!rawText || typeof rawText !== 'string') return { ok: false, error: '檔案內容為空' };
  const trimmed = rawText.trim();
  if (!trimmed) return { ok: false, error: '檔案內容為空' };

  // Format A: AutoEQ GraphicEQ: 20 -1.2; 21 -1.3; ...
  const geqIdx = trimmed.toLowerCase().indexOf('graphiceq:');
  if (geqIdx !== -1) {
    const payload = trimmed.slice(geqIdx + 10);
    const pairs = [];
    payload.split(';').forEach((seg) => {
      const parts = seg.trim().split(/[\s,]+/);
      if (parts.length >= 2) {
        const f = parseFloat(parts[0]);
        const v = parseFloat(parts[1]);
        if (Number.isFinite(f) && Number.isFinite(v) && f >= 10 && f <= 24000 && Math.abs(v) <= 60) {
          pairs.push([f, v]);
        }
      }
    });
    if (pairs.length >= 10) {
      pairs.sort((a, b) => a[0] - b[0]);
      const dedup = [];
      for (const p of pairs) {
        if (!dedup.length || Math.abs(p[0] - dedup[dedup.length - 1][0]) > 1e-6) dedup.push(p);
      }
      return {
        ok: true,
        mode: 'graphiceq',
        freqs: dedup.map((p) => p[0]),
        values: dedup.map((p) => p[1]),
        pointCount: dedup.length
      };
    }
  }

  // Format B: Two-column raw FR (Squiglink / REW / AutoEQ CSV/TXT)
  const pairs = [];
  const lines = trimmed.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('*') || line.startsWith('//')) continue;
    const parts = line.split(/[\s,;|\t]+/).filter(Boolean);
    if (parts.length < 2) continue;
    const f = parseFloat(parts[0]);
    const spl = parseFloat(parts[1]);
    if (Number.isFinite(f) && Number.isFinite(spl) && f >= 10 && f <= 24000 && Math.abs(spl) <= 200) {
      pairs.push([f, spl]);
    }
  }
  if (pairs.length < 12) {
    return { ok: false, error: '無法解析有效的頻響數據（需至少 12 組「頻率 分貝」數值或 GraphicEQ 格式）' };
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const dedup = [];
  for (const p of pairs) {
    if (!dedup.length || Math.abs(p[0] - dedup[dedup.length - 1][0]) > 1e-6) dedup.push(p);
  }
  return {
    ok: true,
    mode: 'raw_fr',
    freqs: dedup.map((p) => p[0]),
    values: dedup.map((p) => p[1]),
    pointCount: dedup.length
  };
}

// Full 5-stage fitting pipeline (Warm-start Ridge+Diff -> Projected LM)
function fitHeadphoneFrTo10Band(parsed, targetId) {
  const M = PLOT_GRID.length;
  const N = FREQS.length; // 10
  const targetCurve = getTargetCurveOnGrid(targetId);

  let e0 = new Array(M);
  let rawMinusTarget = new Array(M);

  if (parsed.mode === 'graphiceq') {
    const eqDesired = resampleLogLinear(parsed.freqs, parsed.values, PLOT_GRID);
    // Align mean on 100 Hz - 10 kHz
    let sum = 0, cnt = 0;
    for (let k = 0; k < M; k++) {
      if (PLOT_GRID[k] >= 100 && PLOT_GRID[k] <= 10000) { sum += eqDesired[k]; cnt++; }
    }
    const mean = cnt > 0 ? sum / cnt : 0;
    for (let k = 0; k < M; k++) {
      e0[k] = eqDesired[k] - mean;
      rawMinusTarget[k] = -e0[k];
    }
  } else {
    const hRaw = resampleLogLinear(parsed.freqs, parsed.values, PLOT_GRID);
    let sum = 0, cnt = 0;
    for (let k = 0; k < M; k++) {
      const diff = targetCurve[k] - hRaw[k];
      if (PLOT_GRID[k] >= 100 && PLOT_GRID[k] <= 10000) { sum += diff; cnt++; }
    }
    const meanDiff = cnt > 0 ? sum / cnt : 0;
    for (let k = 0; k < M; k++) {
      e0[k] = (targetCurve[k] - hRaw[k]) - meanDiff;
      rawMinusTarget[k] = -e0[k];
    }
  }

  // Stage 1 & 2: Variable smoothing + bidirectional slope limiter (18 dB/oct)
  const eSmooth = smoothVariableLogGaussian(e0, null);
  const eProc = applyBidirectionalSlopeLimiter(eSmooth, 18.0);

  // Stage 4 regularization weights & high-frequency coupler safety bounds (RSI v2.2.3)
  const lamBase = 0.03;
  const lamDiff = 0.08;
  const lamVec = FREQS.map((fc) => {
    if (fc >= 15000) return lamBase * 8.0;
    if (fc >= 7500) return lamBase * 3.0;
    return lamBase;
  });
  const bandMax = [9, 9, 9, 9, 9, 9, 9, 9, 4.5, 1.5];
  const wSum = FR_CONFIDENCE_WEIGHTS.reduce((a, b) => a + b, 0);

  // Stage 5a: 1-shot closed-form linear Ridge+Diff warm start (11x11: [g_0..g_9, c])
  const frUnitBasis = getFrUnitBasis();
  const H0 = Array.from({ length: N + 1 }, () => new Array(N + 1).fill(0));
  const rhs0 = new Array(N + 1).fill(0);
  for (let k = 0; k < M; k++) {
    const wk = FR_CONFIDENCE_WEIGHTS[k];
    const row = frUnitBasis[k];
    const ek = eProc[k];
    for (let i = 0; i < N; i++) {
      const wai = wk * row[i];
      rhs0[i] += wai * ek;
      for (let j = i; j < N; j++) H0[i][j] += wai * row[j];
      H0[i][N] -= wai;
    }
    H0[N][N] += wk;
    rhs0[N] -= wk * ek;
  }
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < i; j++) H0[i][j] = H0[j][i];
    H0[N][i] = H0[i][N];
    H0[i][i] += lamVec[i];
  }
  for (let i = 0; i < N - 1; i++) {
    H0[i][i] += lamDiff;
    H0[i + 1][i + 1] += lamDiff;
    H0[i][i + 1] -= lamDiff;
    H0[i + 1][i] -= lamDiff;
  }
  H0[N][N] += 1e-6;

  const initSol = solveLinearSystem(H0, rhs0);
  let g = initSol.slice(0, N).map((v, i) => Math.max(-12, Math.min(bandMax[i], v)));

  // Cut-First headroom preservation: anchor peak ceiling cleanly to preserve preamp headroom
  const span = Math.max(...g) - Math.min(...g);
  const gCeil = Math.max(0.0, Math.min(2.0, Math.ceil((span - 11.0) * 2) / 2));
  const effMax = bandMax.map((m) => Math.min(m, gCeil));
  const shiftDown = Math.max(0, Math.max(...g) - gCeil);
  g = g.map((v, i) => Math.max(-12, Math.min(effMax[i], v - shiftDown)));

  // Exact analytical cOffset initialization aligned to the shifted RBJ cascade
  const initCurve = computeCascadeCurve(g, PLOT_GRID);
  let cOffset = 0;
  for (let k = 0; k < M; k++) cOffset += FR_CONFIDENCE_WEIGHTS[k] * (initCurve[k] - eProc[k]);
  cOffset /= wSum;
  const gAnchor = g.reduce((a, b) => a + b, 0) / N;

  function evalLoss(gVec, cVal) {
    const curve = computeCascadeCurve(gVec, PLOT_GRID);
    let loss = 0;
    for (let k = 0; k < M; k++) {
      const r = curve[k] - cVal - eProc[k];
      loss += 0.5 * FR_CONFIDENCE_WEIGHTS[k] * r * r;
    }
    for (let i = 0; i < N; i++) {
      const d0 = gVec[i] - gAnchor;
      loss += 0.5 * lamVec[i] * d0 * d0;
    }
    for (let i = 0; i < N - 1; i++) {
      const d = gVec[i + 1] - gVec[i];
      loss += 0.5 * lamDiff * d * d;
    }
    return { loss, curve };
  }

  // Stage 5b: Projected Nonlinear Levenberg-Marquardt (12 iterations)
  let lmMu = 1e-2;
  let curEval = evalLoss(g, cOffset);
  const epsJ = 0.05;
  for (let iter = 0; iter < 12; iter++) {
    const baseCurve = curEval.curve;
    const J = Array.from({ length: N }, (_, i) => {
      const gPlus = Math.min(12, g[i] + epsJ);
      const dg = gPlus - g[i];
      const col = new Array(M);
      if (Math.abs(dg) < 1e-6) {
        col.fill(0);
      } else {
        for (let k = 0; k < M; k++) {
          col[k] = (biquadPeakingDb(PLOT_GRID[k], FREQS[i], gPlus) - biquadPeakingDb(PLOT_GRID[k], FREQS[i], g[i])) / dg;
        }
      }
      return col;
    });

    const H = Array.from({ length: N + 1 }, () => new Array(N + 1).fill(0));
    const grad = new Array(N + 1).fill(0);
    for (let k = 0; k < M; k++) {
      const wk = FR_CONFIDENCE_WEIGHTS[k];
      const rk = baseCurve[k] - cOffset - eProc[k];
      for (let i = 0; i < N; i++) {
        const wji = wk * J[i][k];
        grad[i] += wji * rk;
        for (let j = i; j < N; j++) H[i][j] += wji * J[j][k];
        H[i][N] -= wji;
      }
      grad[N] -= wk * rk;
      H[N][N] += wk;
    }
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < i; j++) H[i][j] = H[j][i];
      H[N][i] = H[i][N];
      H[i][i] += lamVec[i];
      grad[i] += lamVec[i] * (g[i] - gAnchor);
    }
    for (let i = 0; i < N - 1; i++) {
      const d = g[i + 1] - g[i];
      H[i][i] += lamDiff;
      H[i + 1][i + 1] += lamDiff;
      H[i][i + 1] -= lamDiff;
      H[i + 1][i] -= lamDiff;
      grad[i] -= lamDiff * d;
      grad[i + 1] += lamDiff * d;
    }
    for (let i = 0; i <= N; i++) H[i][i] += lmMu * (1 + H[i][i]);

    const step = solveLinearSystem(H, grad.map((v) => -v));
    const gCand = g.map((val, i) => Math.max(-12, Math.min(effMax[i], val + step[i])));
    const cCand = cOffset + step[N];
    const candEval = evalLoss(gCand, cCand);
    if (candEval.loss < curEval.loss) {
      g = gCand;
      cOffset = cCand;
      curEval = candEval;
      lmMu = Math.max(1e-5, lmMu * 0.4);
    } else {
      lmMu = Math.min(100, lmMu * 3.0);
    }
  }

  const roundedGains = g.map((v, i) => Math.round(Math.max(-12, Math.min(effMax[i], v)) * 10) / 10);
  const finalEq = computeCascadeCurve(roundedGains, PLOT_GRID);

  // Compute 40 Hz - 6 kHz RMSE before and after fitting (zero-mean aligned)
  let sBefore = 0, sAfter = 0, nMid = 0;
  let meanRes = 0;
  for (let k = 0; k < M; k++) {
    if (PLOT_GRID[k] >= 40 && PLOT_GRID[k] <= 6000) {
      meanRes += (rawMinusTarget[k] + finalEq[k]);
      nMid++;
    }
  }
  meanRes = nMid > 0 ? meanRes / nMid : 0;
  let meanRaw = 0;
  for (let k = 0; k < M; k++) {
    if (PLOT_GRID[k] >= 40 && PLOT_GRID[k] <= 6000) meanRaw += rawMinusTarget[k];
  }
  meanRaw = nMid > 0 ? meanRaw / nMid : 0;

  for (let k = 0; k < M; k++) {
    if (PLOT_GRID[k] >= 40 && PLOT_GRID[k] <= 6000) {
      const rb = rawMinusTarget[k] - meanRaw;
      const ra = (rawMinusTarget[k] + finalEq[k]) - meanRes;
      sBefore += rb * rb;
      sAfter += ra * ra;
    }
  }
  const rmseBefore = nMid > 0 ? Math.sqrt(sBefore / nMid) : 0;
  const rmseAfter = nMid > 0 ? Math.sqrt(sAfter / nMid) : 0;

  return {
    gains: roundedGains,
    offsetC: Math.round(cOffset * 100) / 100,
    rmseBefore: Math.round(rmseBefore * 100) / 100,
    rmseAfter: Math.round(rmseAfter * 100) / 100,
    rawMinusTarget: rawMinusTarget.map((v) => Math.round(v * 100) / 100),
    targetName: (FR_TARGET_KNOTS[targetId] || FR_TARGET_KNOTS.harman_ie).name
  };
}

  const FRFitting = {
    FR_PROFILE_STORAGE_KEY, FR_TARGET_KNOTS, FR_LOG2_GRID, FR_CONFIDENCE_WEIGHTS,
    getFrUnitBasis, resampleLogLinear, getTargetCurveOnGrid,
    smoothVariableLogGaussian, applyBidirectionalSlopeLimiter,
    solveLinearSystem, parseFrText, fitHeadphoneFrTo10Band
  };
  Canonics.FRFitting = FRFitting;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = FRFitting;
  }
})(typeof window !== 'undefined' ? window : globalThis);
