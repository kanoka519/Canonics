/* Canonics Adaptive Bayesian 1D Convergence & On-Device Personal Prior Engine */
(function (root) {
  'use strict';
  const Canonics = root.Canonics = root.Canonics || {};
  const DSP = Canonics.DSP || (typeof require === 'function' ? require('./dsp-core.js') : null);
  const Bridge = Canonics.Bridge || (typeof require === 'function' ? require('./native-bridge.js') : null);
  if (!DSP) throw new Error('Canonics.DSP must be loaded before bayesian-tuner.js');
  const { FREQS, ORTHO_AXIS_VECTORS } = DSP;
  let _stateProvider = () => ({ axisBayes: null, gains: new Array(10).fill(0) });
  function bindStateProvider(fn) { if (typeof fn === 'function') _stateProvider = fn; }
  function _getState() { return _stateProvider(); }

// === Adaptive Bayesian 1D Perceptual Convergence Engine (v2.1.0) ===
const BAYES_GRID = (function () {
  const arr = [];
  for (let i = 0; i < 151; i++) arr.push(-7.5 + i * 0.1);
  return arr;
})();
const BAYES_PRIOR = (function () {
  const p = BAYES_GRID.map((th) => Math.exp(-0.5 * (th / 3.5) * (th / 3.5)));
  const s = p.reduce((a, b) => a + b, 0);
  return p.map((v) => v / s);
})();
const BAYES_DRIFT = 0.04;
const BAYES_BETA = 2.2;
const BAYES_LAPSE = 0.10;

// Exact Moore-Penrose pseudoinverse V^+ = (V^T V)^-1 V^T of ORTHO_AXIS_VECTORS (kappa = 1.810)
const ORTHO_PINV = [
  [0.28930, 0.27846, 0.17428, 0.05159, -0.01541, -0.06564, -0.06233, -0.04765, -0.03231, -0.00732],
  [0.07921, 0.03015, -0.14529, -0.30789, -0.09613, 0.13013, 0.20491, 0.00293, -0.02961, -0.02264],
  [0.01483, -0.01553, -0.06489, -0.13692, -0.14905, -0.14233, -0.08563, 0.10266, 0.18789, 0.08661],
  [-0.00054, -0.00366, -0.01865, 0.08003, 0.09670, 0.06424, 0.02543, -0.28888, -0.09833, 0.49965]
];

const PP_AXES = ['bass', 'vocal', 'treble', 'comfort'];
const PP_FACTORY_SIGMA = 3.5;
const PP_TAU0 = 1.0 / (PP_FACTORY_SIGMA * PP_FACTORY_SIGMA);
const PP_SIGMA_MIN = 1.30;
const PP_TAU_MAX = 1.0 / (PP_SIGMA_MIN * PP_SIGMA_MIN);
const PP_STORAGE_KEY = 'canonics_personal_prior_v1';

function makeGaussianOnBayesGrid(mu, sigma) {
  const s = Math.max(0.5, sigma || PP_FACTORY_SIGMA);
  const p = new Array(BAYES_GRID.length);
  let sum = 0;
  for (let i = 0; i < BAYES_GRID.length; i++) {
    const d = (BAYES_GRID[i] - mu) / s;
    const v = Math.exp(-0.5 * d * d);
    p[i] = v;
    sum += v;
  }
  if (sum > 1e-18) {
    for (let i = 0; i < p.length; i++) p[i] /= sum;
  }
  return p;
}

function makeHybridDriftAnchor(mu) {
  if (Math.abs(mu) < 0.05) return [...BAYES_PRIOR];
  const widePersonal = makeGaussianOnBayesGrid(mu, PP_FACTORY_SIGMA);
  const out = new Array(BAYES_GRID.length);
  for (let i = 0; i < BAYES_GRID.length; i++) {
    out[i] = 0.5 * widePersonal[i] + 0.5 * BAYES_PRIOR[i];
  }
  return out;
}

function createDefaultPersonalPriorState() {
  return {
    v: 1,
    enabled: true,
    warmStart: false,
    manualDevice: null,
    customDevices: [],
    slots: {},
    updatedAt: 0
  };
}

function loadPersonalPriorState() {
  const raw = Bridge ? Bridge.storage.load('personal_prior_v1', PP_STORAGE_KEY, '') : '';
  const def = createDefaultPersonalPriorState();
  if (!raw) return def;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return def;
    return {
      v: 1,
      enabled: parsed.enabled !== false,
      warmStart: parsed.warmStart === true,
      manualDevice: (parsed.manualDevice && typeof parsed.manualDevice === 'object' && parsed.manualDevice.key) ? parsed.manualDevice : null,
      customDevices: Array.isArray(parsed.customDevices) ? parsed.customDevices.slice(0, 16) : [],
      slots: (parsed.slots && typeof parsed.slots === 'object') ? parsed.slots : {},
      updatedAt: Number(parsed.updatedAt) || 0
    };
  } catch (e) {
    return def;
  }
}

let personalPriorState = loadPersonalPriorState();
let detectedAudioDevice = { kind: 'web', name: '預設耳機', isSpeaker: false, key: 'default:headphone' };

function savePersonalPriorState() {
  personalPriorState.updatedAt = Date.now();
  if (Bridge) {
    Bridge.storage.saveJson('personal_prior_v1', personalPriorState, PP_STORAGE_KEY);
  }
}

function refreshNativeAudioDevice() {
  const parsed = Bridge ? Bridge.system.getAudioOutputDevice() : null;
  if (parsed && parsed.key) {
    detectedAudioDevice = parsed;
    return detectedAudioDevice;
  }
  detectedAudioDevice = { kind: 'web', name: '預設耳機', isSpeaker: false, key: 'default:headphone' };
  return detectedAudioDevice;
}

function getActiveHeadphoneContext() {
  if (personalPriorState.manualDevice && personalPriorState.manualDevice.key) {
    return {
      key: personalPriorState.manualDevice.key,
      name: personalPriorState.manualDevice.name,
      isManual: true,
      isSpeaker: false
    };
  }
  return {
    key: detectedAudioDevice.key || 'default:headphone',
    name: detectedAudioDevice.name || '預設耳機',
    isManual: false,
    isSpeaker: !!detectedAudioDevice.isSpeaker
  };
}

function ensureSlotEntry(key, label) {
  if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') key = 'default_slot';
  if (!personalPriorState.slots[key]) {
    personalPriorState.slots[key] = {
      label: label || key,
      sessions: 0,
      axes: {
        bass: [0, PP_TAU0, 0],
        vocal: [0, PP_TAU0, 0],
        treble: [0, PP_TAU0, 0],
        comfort: [0, PP_TAU0, 0]
      }
    };
  } else if (label) {
    personalPriorState.slots[key].label = label;
  }
  return personalPriorState.slots[key];
}

function getSlotAxisPrior(slotKey, axis) {
  const slot = personalPriorState.slots[slotKey];
  if (!slot || !slot.axes || !Array.isArray(slot.axes[axis])) {
    return { mu: 0.0, tau: PP_TAU0, sigma: PP_FACTORY_SIGMA, streak: 0 };
  }
  const mu = Number(slot.axes[axis][0]) || 0.0;
  const tau = Math.max(PP_TAU0, Math.min(PP_TAU_MAX, Number(slot.axes[axis][1]) || PP_TAU0));
  const streak = Number(slot.axes[axis][2]) || 0;
  const sigma = Math.max(PP_SIGMA_MIN, Math.min(PP_FACTORY_SIGMA, Math.sqrt(1.0 / tau)));
  return { mu, tau, sigma, streak };
}

function computeWarmStartOffset(axisInfo) {
  if (!axisInfo || Math.abs(axisInfo.streak) > 0 || axisInfo.sigma >= 2.6) return 0.0;
  const conf = Math.max(0.0, Math.min(1.0, (2.6 - axisInfo.sigma) / (2.6 - 1.5)));
  return Math.max(-4.5, Math.min(4.5, 0.80 * conf * axisInfo.mu));
}

function createFreshAxisBayes() {
  const ctx = getActiveHeadphoneContext();
  const usePersonal = personalPriorState.enabled && !ctx.isSpeaker;
  const res = {};
  PP_AXES.forEach((ax) => {
    const info = usePersonal ? getSlotAxisPrior(ctx.key, ax) : { mu: 0.0, sigma: PP_FACTORY_SIGMA, streak: 0 };
    const prior = (Math.abs(info.mu) > 0.02 || info.sigma < 3.45)
      ? makeGaussianOnBayesGrid(info.mu, info.sigma)
      : [...BAYES_PRIOR];
    res[ax] = {
      x: 0.0,
      post: prior,
      priorMu: info.mu,
      priorSigma: info.sigma,
      anchor: makeHybridDriftAnchor(info.mu),
      eqX: 0.0,
      clicks: 0,
      committed: false
    };
  });
  return res;
}

function cloneAxisBayes(src) {
  const out = {};
  const base = src || createFreshAxisBayes();
  PP_AXES.forEach((ax) => {
    const item = base[ax] || {
      x: 0.0,
      post: [...BAYES_PRIOR],
      priorMu: 0.0,
      priorSigma: PP_FACTORY_SIGMA,
      anchor: [...BAYES_PRIOR],
      eqX: 0.0,
      clicks: 0,
      committed: false
    };
    out[ax] = {
      x: item.x,
      post: [...item.post],
      priorMu: item.priorMu || 0.0,
      priorSigma: item.priorSigma || PP_FACTORY_SIGMA,
      anchor: item.anchor ? [...item.anchor] : [...BAYES_PRIOR],
      eqX: (typeof item.eqX === 'number') ? item.eqX : (item.x || 0.0),
      clicks: item.clicks || 0,
      committed: !!item.committed
    };
  });
  return out;
}

function stepAxisBayes(axis, dir) {
  if (!_getState().axisBayes || !_getState().axisBayes[axis]) {
    _getState().axisBayes = createFreshAxisBayes();
  }
  const entry = _getState().axisBayes[axis];
  const prevX = entry.x;
  const heardX = (typeof entry.eqX === 'number') ? entry.eqX : prevX;
  const post = entry.post;
  const anchor = entry.anchor || BAYES_PRIOR;
  const nextPost = new Array(BAYES_GRID.length);
  let sum = 0;
  for (let i = 0; i < BAYES_GRID.length; i++) {
    const pMixed = (1 - BAYES_DRIFT) * post[i] + BAYES_DRIFT * anchor[i];
    const z = BAYES_BETA * dir * (BAYES_GRID[i] - heardX);
    const sig = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
    const like = (1 - BAYES_LAPSE) * sig + 0.5 * BAYES_LAPSE;
    const val = pMixed * like;
    nextPost[i] = val;
    sum += val;
  }
  let nextX = prevX;
  if (sum > 1e-18) {
    let mean = 0;
    for (let i = 0; i < BAYES_GRID.length; i++) {
      nextPost[i] /= sum;
      mean += BAYES_GRID[i] * nextPost[i];
    }
    entry.post = nextPost;
    entry.x = mean;
    nextX = mean;
  }
  entry.clicks = (entry.clicks || 0) + 1;
  entry.committed = false;
  const rawDelta = Math.abs(nextX - prevX);
  return Math.max(0.20, Math.min(1.65, rawDelta));
}

function previewAxisBayesStep(axis, dir) {
  const entry = (_getState().axisBayes && _getState().axisBayes[axis])
    ? _getState().axisBayes[axis]
    : { x: 0.0, eqX: 0.0, post: BAYES_PRIOR, anchor: BAYES_PRIOR };
  const prevX = entry.x;
  const heardX = (typeof entry.eqX === 'number') ? entry.eqX : prevX;
  const post = entry.post;
  const anchor = entry.anchor || BAYES_PRIOR;
  let sum = 0;
  let weightedSum = 0;
  for (let i = 0; i < BAYES_GRID.length; i++) {
    const pMixed = (1 - BAYES_DRIFT) * post[i] + BAYES_DRIFT * anchor[i];
    const z = BAYES_BETA * dir * (BAYES_GRID[i] - heardX);
    const sig = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
    const like = (1 - BAYES_LAPSE) * sig + 0.5 * BAYES_LAPSE;
    const val = pMixed * like;
    sum += val;
    weightedSum += BAYES_GRID[i] * val;
  }
  const nextX = sum > 1e-18 ? (weightedSum / sum) : prevX;
  const rawDelta = Math.abs(nextX - prevX);
  return Math.max(0.20, Math.min(1.65, rawDelta));
}

function robustConjugateUpdateAxis(arr, xEnd, clicksUsed, obsMu, obsPrec, signalWeight) {
  const muOld = Number(arr[0]) || 0.0;
  const tauOld = Math.max(PP_TAU0, Math.min(PP_TAU_MAX, Number(arr[1]) || PP_TAU0));
  let streak = Number(arr[2]) || 0;
  const sigmaOld = Math.sqrt(1.0 / tauOld);

  const endInnov = xEnd - muOld;
  if (clicksUsed >= 2) {
    if (Math.abs(endInnov) > Math.max(1.75, 1.35 * sigmaOld)) {
      const signNow = endInnov > 0 ? 1 : -1;
      streak = (streak * signNow > 0) ? (streak + signNow) : signNow;
    } else if (Math.abs(endInnov) < 1.1) {
      streak = 0;
    }
  }

  let gammaEff = 0.88;
  let maxInnov = 2.0;
  let obsUse = obsMu;
  let w = Math.min(obsPrec * signalWeight, 0.30);

  if (Math.abs(streak) >= 2) {
    gammaEff = 0.20;
    maxInnov = 4.5;
    obsUse = xEnd;
    w = Math.min(Math.max(obsPrec, 0.35) * signalWeight, 0.48);
    streak = 0;
  } else if (obsPrec <= 0.08) {
    // Strict Zero-Information Invariance: non-shift session with no Fisher gain leaves (mu, tau) unchanged
    return [Number(muOld.toFixed(4)), Number(tauOld.toFixed(5)), streak];
  }

  const tauPrevEff = gammaEff * Math.max(0.0, tauOld - PP_TAU0);
  const innov = Math.max(-maxInnov, Math.min(maxInnov, obsUse - muOld));
  const obsClamped = muOld + innov;
  const tauDisc = PP_TAU0 + tauPrevEff;
  const denom = tauDisc + w;
  const muNew = Math.max(-5.0, Math.min(5.0, (tauDisc * muOld + w * obsClamped) / denom));
  const tauNew = Math.min(PP_TAU_MAX, denom);
  return [Number(muNew.toFixed(4)), Number(tauNew.toFixed(5)), streak];
}

function commitPerceptualSessionLearning(silent) {
  if (!personalPriorState.enabled || !_getState().axisBayes) return false;
  const ctx = getActiveHeadphoneContext();
  if (ctx.isSpeaker) return false;
  let updatedAxes = 0;
  const slot = ensureSlotEntry(ctx.key, ctx.name);

  PP_AXES.forEach((ax) => {
    const entry = _getState().axisBayes[ax];
    if (!entry || entry.committed || (entry.clicks || 0) < 2) return;
    // Compute posterior mean & variance on BAYES_GRID
    let postMean = 0;
    for (let i = 0; i < BAYES_GRID.length; i++) postMean += BAYES_GRID[i] * entry.post[i];
    let postVar = 0;
    for (let i = 0; i < BAYES_GRID.length; i++) {
      const d = BAYES_GRID[i] - postMean;
      postVar += d * d * entry.post[i];
    }
    const priorMu = entry.priorMu || 0.0;
    const priorSigma = entry.priorSigma || PP_FACTORY_SIGMA;
    const priorPrec = 1.0 / (priorSigma * priorSigma);
    const postPrec = 1.0 / Math.max(postVar, 0.05);
    const deltaPrec = Math.max(0.0, postPrec - priorPrec);

    const actualEnd = (typeof entry.eqX === 'number') ? entry.eqX : entry.x;
    const likeMean = (deltaPrec > 0.08)
      ? Math.max(-7.5, Math.min(7.5, (postMean * postPrec - priorMu * priorPrec) / deltaPrec))
      : actualEnd;
    const likePrec = (deltaPrec > 0.08) ? deltaPrec : 0.0;
    slot.axes[ax] = robustConjugateUpdateAxis(slot.axes[ax], actualEnd, entry.clicks, likeMean, likePrec, 1.0);
    entry.committed = true;
    updatedAxes += 1;
  });

  if (updatedAxes > 0) {
    slot.sessions = (slot.sessions || 0) + 1;
    savePersonalPriorState();
    if (root && typeof root.renderPersonalPriorPanel === 'function') root.renderPersonalPriorPanel();
    if (!silent && root && typeof root.showToast === 'function') root.showToast(`已更新「${ctx.name}」的個人聽感學習（${updatedAxes} 軸）`);
    return true;
  }
  return false;
}

function commitProjectedLearning(deltaGains, signalWeight, sourceLabel) {
  if (!personalPriorState.enabled || !Array.isArray(deltaGains) || deltaGains.length !== 10) return false;
  const ctx = getActiveHeadphoneContext();
  if (ctx.isSpeaker) return false;
  const normSq = deltaGains.reduce((acc, v) => acc + v * v, 0);
  if (normSq < 0.04) return false; // Zero delta => zero information!

  const slot = ensureSlotEntry(ctx.key, ctx.name);
  let updated = 0;
  PP_AXES.forEach((ax, rowIdx) => {
    let coord = 0;
    for (let j = 0; j < 10; j++) coord += ORTHO_PINV[rowIdx][j] * deltaGains[j];
    coord = Math.max(-7.5, Math.min(7.5, coord));
    if (Math.abs(coord) < 0.15) return;
    const clicksEquiv = signalWeight >= 1.0 ? 2 : 1;
    slot.axes[ax] = robustConjugateUpdateAxis(slot.axes[ax], coord, clicksEquiv, coord, 0.22, signalWeight);
    updated += 1;
  });
  if (updated > 0) {
    slot.sessions = (slot.sessions || 0) + 1;
    savePersonalPriorState();
    if (root && typeof root.renderPersonalPriorPanel === 'function') root.renderPersonalPriorPanel();
    if (root && typeof root.showToast === 'function') root.showToast(`已透過「${sourceLabel}」更新「${ctx.name}」個人聽感先驗`);
    return true;
  }
  return false;
}


  const Bayesian = {
    BAYES_GRID, BAYES_PRIOR, BAYES_DRIFT, BAYES_BETA, BAYES_LAPSE, ORTHO_PINV,
    PP_AXES, PP_FACTORY_SIGMA, PP_TAU0, PP_SIGMA_MIN, PP_TAU_MAX, PP_STORAGE_KEY,
    bindStateProvider,
    getPersonalPriorState: () => personalPriorState,
    setPersonalPriorState: (v) => { personalPriorState = v; },
    getDetectedAudioDevice: () => detectedAudioDevice,
    setDetectedAudioDevice: (v) => { detectedAudioDevice = v; },
    makeGaussianOnBayesGrid, makeHybridDriftAnchor,
    createDefaultPersonalPriorState, loadPersonalPriorState, savePersonalPriorState,
    refreshNativeAudioDevice, getActiveHeadphoneContext, ensureSlotEntry,
    getSlotAxisPrior, computeWarmStartOffset,
    createFreshAxisBayes, cloneAxisBayes, stepAxisBayes, previewAxisBayesStep,
    robustConjugateUpdateAxis, commitPerceptualSessionLearning, commitProjectedLearning
  };
  Canonics.Bayesian = Bayesian;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Bayesian;
  }
})(typeof window !== 'undefined' ? window : globalThis);
