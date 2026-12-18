/* Canonics Pure DSP & Psychoacoustic Core Engine (DOM-free, Browser + Node.js UMD) */
(function (root) {
  'use strict';
  const Canonics = root.Canonics = root.Canonics || {};
  let _activeAudioProvider = null;
  function setActiveAudioProvider(fn) { _activeAudioProvider = typeof fn === 'function' ? fn : null; }

// =========================================================================
// 1. CONSTANTS & PSYCHOACOUSTIC DATA
// =========================================================================
const FREQS = [31.25, 62.5, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const FREQ_LABELS = ['31Hz', '62Hz', '125Hz', '250Hz', '500Hz', '1kHz', '2kHz', '4kHz', '8kHz', '16kHz'];
const Q_OCTAVE = 1.414;
// Dynamic AudioContext sample rate for RBJ peaking biquads (44.1 / 48 / 96 / 192 kHz DACs)
// Note: SAMPLE_RATE = 48000 is intentionally preserved for K_WEIGHTS (ITU-R BS.1770-4 fixed 48 kHz coefficients).
let _detectedSampleRate = 48000;
try {
  const _AC = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
  if (_AC) {
    const _probe = new _AC();
    if (_probe && _probe.sampleRate) _detectedSampleRate = Math.max(44100, Math.min(192000, _probe.sampleRate));
    if (typeof _probe.close === 'function') _probe.close().catch(() => {});
  }
} catch (_) {}
const getActiveSampleRate = () => {
  const _a = _activeAudioProvider ? _activeAudioProvider() : (root && root.audio ? root.audio : null);
  const sr = (_a && _a.ctx && _a.ctx.sampleRate)
    ? _a.ctx.sampleRate : _detectedSampleRate;
  return Math.max(44100, Math.min(192000, sr));
};
const SAMPLE_RATE = 48000;
const DAMPING_GAMMA = 0.55;

// 6 Initial Style Presets (10 bands, dB)
const STYLE_PRESETS = [
  {
    id: 'balanced',
    name: '均衡監聽',
    en: 'Balanced Reference',
    tag: '萬用基準',
    desc: '全頻段自然平直，保留原始錄音平衡，適合當作個人微調的零點基準。',
    gains: [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
  },
  {
    id: 'vocal',
    name: '人聲毒物',
    en: 'Vocal Clarity',
    tag: '流行 / Podcast',
    desc: '微收中低頻濁度並拉近 1k–4k Hz 人聲口型與清晰度，歌聲靠前立體。',
    gains: [-0.5, -0.5, -0.8, -1.2, 0.4, 1.5, 2.2, 1.6, 0.2, 0.0]
  },
  {
    id: 'bass',
    name: '澎湃重低音',
    en: 'Bass Boost',
    tag: '電音 / 嘻哈 / 搖滾',
    desc: '強化 31–125 Hz 次低頻下潛與鼓點衝擊力，同時避免 250 Hz 悶糊。',
    gains: [3.2, 2.8, 1.4, -0.6, -0.4, -0.2, 0.2, 0.4, 0.2, 0.0]
  },
  {
    id: 'bright',
    name: '清亮解析',
    en: 'Bright & Airy',
    tag: '古典 / 弦樂 / 純音樂',
    desc: '提升 4k–16k Hz 泛音與空氣感，樂器線條與細節更通透分明。',
    gains: [-0.4, -0.4, -0.5, -0.6, -0.2, 0.3, 0.8, 1.8, 2.4, 2.0]
  },
  {
    id: 'warm',
    name: '溫暖耐聽',
    en: 'Warm & Smooth',
    tag: '長時間配戴 / 爵士',
    desc: '微增中低頻厚度並柔和收斂 4k–8k Hz 齒音區，久聽不累耳。',
    gains: [0.8, 1.2, 1.4, 0.8, 0.2, -0.3, -0.8, -1.6, -1.2, -0.6]
  },
  {
    id: 'cinema',
    name: '影院空間',
    en: 'V-Shape Immersive',
    tag: '電影 / 遊戲 / 現場感',
    desc: '兩端微揚營造寬闊動態與細節包圍感，中頻略退增加空間距離。',
    gains: [2.5, 2.0, 0.8, -0.8, -1.0, -0.6, 0.4, 1.4, 1.8, 1.5]
  }
];

// 3-Question Optometry-Style Perceptual Quick Screening (Cumulative A/B Blind)
const SCREENING_QUESTIONS = [
  {
    id: 'bass',
    dimLabel: '第 1 題 · 低頻起點定位',
    title: '比較選項 A 與 B，哪一種低頻量感與彈性更舒服？',
    desc: '測試方向：緊實收斂 vs. 澎湃震撼（等響度盲選，隱藏曲線）',
    trackHint: '建議用「流行人聲」或「深沉低音電音」感受鼓點下潛',
    left: {
      label: '緊實收斂',
      vector: [-1.2, -1.0, -0.6, -0.2, 0.0, 0.1, 0.2, 0.1, 0.0, 0.0]
    },
    right: {
      label: '澎湃震撼',
      vector: [2.6, 2.2, 1.0, -0.4, -0.2, 0.0, 0.1, 0.2, 0.0, 0.0]
    },
    neutralLabel: '低頻中性'
  },
  {
    id: 'vocal',
    dimLabel: '第 2 題 · 人聲與厚度定位',
    title: '承接上一題設定，A 與 B 哪一種人聲距離與厚度更自然？',
    desc: '測試方向：自然空間感 vs. 靠前清晰人聲（等響度盲選，隱藏曲線）',
    trackHint: '建議用「流行人聲」聆聽人聲口型與中頻厚度',
    left: {
      label: '自然空間感',
      vector: [0.3, 0.5, 0.6, 0.6, 0.2, -0.4, -0.8, -0.6, 0.2, 0.3]
    },
    right: {
      label: '靠前清晰人聲',
      vector: [-0.3, -0.4, -0.7, -1.0, 0.4, 1.4, 2.0, 1.3, 0.0, 0.0]
    },
    neutralLabel: '人聲中性'
  },
  {
    id: 'treble',
    dimLabel: '第 3 題 · 高頻明暗定位',
    title: '最後一題：A 與 B 哪一種高頻明亮度與耐聽度更合耳？',
    desc: '測試方向：柔和耐聽不刺耳 vs. 清亮通透高解析（等響度盲選，隱藏曲線）',
    trackHint: '建議用「流行人聲」齒音或「原聲弦樂」泛音比較',
    left: {
      label: '柔和耐聽',
      vector: [0.0, 0.1, 0.2, 0.2, 0.1, 0.0, -0.5, -1.5, -1.3, -0.6]
    },
    right: {
      label: '清亮通透',
      vector: [0.0, 0.0, -0.2, -0.2, 0.0, 0.2, 0.6, 1.6, 2.2, 1.8]
    },
    neutralLabel: '高頻中性'
  }
];

// 8 High-Consensus Perceptual Feedback Vectors (Balanced / Subtractive-Assisted)
const ORTHO_AXIS_VECTORS = {
  bass:    [1.50,  1.40,  0.74, -0.01, -0.20, -0.29, -0.20, -0.20, -0.11, -0.01],
  vocal:   [0.62,  0.37, -0.62, -1.50, -0.38,  0.80,  1.15, -0.19, -0.37, -0.05],
  treble:  [0.17, -0.05, -0.37, -0.80, -1.09, -1.27, -0.89,  0.59,  1.50,  1.17],
  comfort: [0.04, -0.01, -0.15,  0.02,  0.12,  0.10,  0.06, -0.74, -0.13,  1.50]
};

const FEEDBACK_OPTIONS = [
  {
    id: 'more_bass',
    label: '低音不夠力 / 想更震撼',
    hint: '正交低頻軸：強化 31–125 Hz 下潛與彈性（零響度漂移）',
    axis: 'bass',
    axisName: '低頻量感',
    dir: +1,
    vector: [...ORTHO_AXIS_VECTORS.bass]
  },
  {
    id: 'less_bass',
    label: '低音太轟 / 有點悶糊',
    hint: '正交低頻軸：對稱削減低頻轟鳴與混濁遮蔽感',
    axis: 'bass',
    axisName: '低頻量感',
    dir: -1,
    vector: ORTHO_AXIS_VECTORS.bass.map((v) => -v)
  },
  {
    id: 'more_vocal',
    label: '人聲不夠突出 / 靠後',
    hint: '正交人聲軸：收斂 250 Hz 濁度並拉升 1k–2k Hz 口型',
    axis: 'vocal',
    axisName: '人聲距離',
    dir: +1,
    vector: [...ORTHO_AXIS_VECTORS.vocal]
  },
  {
    id: 'more_body',
    label: '聲音太單薄 / 像罐頭聲',
    hint: '正交人聲軸：對稱補足中低頻厚度，減少乾癟感',
    axis: 'vocal',
    axisName: '人聲距離',
    dir: -1,
    vector: ORTHO_AXIS_VECTORS.vocal.map((v) => -v)
  },
  {
    id: 'more_bright',
    label: '聲音偏暗 / 不夠清透',
    hint: '正交高頻軸：提升 4k–16k Hz 明亮度與光澤',
    axis: 'treble',
    axisName: '明暗與刺耳',
    dir: +1,
    vector: [...ORTHO_AXIS_VECTORS.treble]
  },
  {
    id: 'less_harsh',
    label: '高音太刺耳 / 齒音重',
    hint: '正交高頻軸：對稱柔化 4k–16k Hz 齒音與聽覺疲勞',
    axis: 'treble',
    axisName: '明暗與刺耳',
    dir: -1,
    vector: ORTHO_AXIS_VECTORS.treble.map((v) => -v)
  },
  {
    id: 'more_stage',
    label: '樂器擠在一起 / 缺空間感',
    hint: '正交空間軸：柔化 4k Hz 壓迫並增添 16k Hz 空氣泛音',
    axis: 'comfort',
    axisName: '空間與耐聽',
    dir: +1,
    vector: [...ORTHO_AXIS_VECTORS.comfort]
  },
  {
    id: 'more_smooth',
    label: '整體有點吵 / 想更耐聽',
    hint: '正交空間軸：對稱收斂極高頻能量，使整體更溫潤耐聽',
    axis: 'comfort',
    axisName: '空間與耐聽',
    dir: -1,
    vector: ORTHO_AXIS_VECTORS.comfort.map((v) => -v)
  }
];

const AXIS_META = {
  bass: '低頻量感',
  vocal: '人聲厚薄',
  treble: '明暗刺耳',
  comfort: '空間耐聽'
};

// Standard 127 Wavelet GraphicEQ frequencies (20 Hz to 20 kHz, ISO-like log grid)
const WAVELET_FREQS = [
  20, 21, 22, 23, 24, 26, 27, 29, 30, 32, 34, 36, 38, 40, 43, 45, 48, 50, 53, 56,
  59, 63, 66, 70, 74, 78, 83, 87, 92, 97, 103, 109, 115, 121, 128, 136, 143, 151, 160, 169,
  178, 188, 199, 210, 222, 235, 248, 262, 277, 292, 309, 326, 345, 364, 385, 406, 429, 453, 479, 506,
  534, 565, 596, 630, 665, 703, 743, 784, 829, 875, 924, 977, 1032, 1090, 1151, 1216, 1284, 1357, 1433, 1514,
  1599, 1689, 1784, 1885, 1991, 2103, 2221, 2347, 2479, 2618, 2766, 2921, 3086, 3260, 3443, 3637, 3842, 4058, 4287, 4528,
  4783, 5052, 5337, 5637, 5955, 6290, 6644, 7018, 7414, 7831, 8272, 8738, 9230, 9749, 10298, 10878, 11490, 12137, 12821, 13543,
  14305, 15110, 15961, 16860, 17809, 18812, 19871
];

// Precompute 240 log-spaced frequency points for accurate DSP response calculation & plotting
const PLOT_GRID = (function () {
  const arr = [];
  const n = 240;
  const logMin = Math.log10(20);
  const logMax = Math.log10(20000);
  for (let i = 0; i < n; i++) {
    arr.push(Math.pow(10, logMin + (logMax - logMin) * (i / (n - 1))));
  }
  return arr;
})();

// ITU-R BS.1770-4 K-weighting exact 48 kHz two-stage biquad power weights on PLOT_GRID
const K_WEIGHTS = PLOT_GRID.map((f) => {
  const w = (2 * Math.PI * f) / SAMPLE_RATE;
  const c1 = Math.cos(-w), s1 = Math.sin(-w);
  const c2 = Math.cos(-2 * w), s2 = Math.sin(-2 * w);
  const n1Re = 1.53512485958697 - 2.69169618940638 * c1 + 1.19839281085285 * c2;
  const n1Im = -2.69169618940638 * s1 + 1.19839281085285 * s2;
  const d1Re = 1.0 - 1.69065929318241 * c1 + 0.73248077421585 * c2;
  const d1Im = -1.69065929318241 * s1 + 0.73248077421585 * s2;
  const p1 = (n1Re * n1Re + n1Im * n1Im) / Math.max(d1Re * d1Re + d1Im * d1Im, 1e-24);
  const n2Re = 1.0 - 2.0 * c1 + 1.0 * c2;
  const n2Im = -2.0 * s1 + 1.0 * s2;
  const d2Re = 1.0 - 1.99004745483398 * c1 + 0.99007225036621 * c2;
  const d2Im = -1.99004745483398 * s1 + 0.99007225036621 * s2;
  const p2 = (n2Re * n2Re + n2Im * n2Im) / Math.max(d2Re * d2Re + d2Im * d2Im, 1e-24);
  return p1 * p2;
});
const K_WEIGHT_SUM = K_WEIGHTS.reduce((a, b) => a + b, 0);
const A_WEIGHTS = K_WEIGHTS;
const A_WEIGHT_SUM = K_WEIGHT_SUM;

// =========================================================================
// 2. DSP MATH ENGINE (Audio EQ Cookbook Biquad Cascade)
// =========================================================================
function biquadPeakingDb(freq, f0, gainDb, Q = Q_OCTAVE, fs = getActiveSampleRate()) {
  if (!Number.isFinite(gainDb) || Math.abs(gainDb) < 1e-6) return 0;
  const safeFs = (Number.isFinite(fs) && fs > 0) ? fs : SAMPLE_RATE;
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * f0) / safeFs;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Q);

  const b0 = 1 + alpha * A;
  const b1 = -2 * cosW0;
  const b2 = 1 - alpha * A;
  const a0 = 1 + alpha / A;
  const a1 = -2 * cosW0;
  const a2 = 1 - alpha / A;

  const w = (2 * Math.PI * freq) / safeFs;
  const c1 = Math.cos(-w), s1 = Math.sin(-w);
  const c2 = Math.cos(-2 * w), s2 = Math.sin(-2 * w);

  const numRe = b0 + b1 * c1 + b2 * c2;
  const numIm = b1 * s1 + b2 * s2;
  const denRe = a0 + a1 * c1 + a2 * c2;
  const denIm = a1 * s1 + a2 * s2;

  const mag2 = (numRe * numRe + numIm * numIm) / Math.max(denRe * denRe + denIm * denIm, 1e-24);
  return 10 * Math.log10(Math.max(mag2, 1e-24));
}

function computeCascadeCurve(gains, freqGrid) {
  return freqGrid.map((f) => {
    let sum = 0;
    for (let i = 0; i < FREQS.length; i++) {
      sum += biquadPeakingDb(f, FREQS[i], gains[i]);
    }
    return sum;
  });
}

function analyzeEQ(gains) {
  const curve = computeCascadeCurve(gains, PLOT_GRID);
  let maxPeak = -Infinity;
  let weightedEqPower = 0;
  for (let i = 0; i < curve.length; i++) {
    if (curve[i] > maxPeak) maxPeak = curve[i];
    weightedEqPower += A_WEIGHTS[i] * Math.pow(10, curve[i] / 10);
  }
  const rawLoudnessShiftDb = 10 * Math.log10(weightedEqPower / A_WEIGHT_SUM);
  const safePreampDb = -Math.max(0, maxPeak) - 0.5;
  // Audition gain keeps A/B loudness identical while guaranteeing zero clipping
  const loudnessTrimDb = -rawLoudnessShiftDb;
  return {
    curve,
    maxPeak,
    safePreampDb,
    rawLoudnessShiftDb,
    loudnessTrimDb
  };
}


const HP_COMPENSATION = {
  none:   { name: '標準參考', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  open:   { name: '開放式頭戴', gains: [1.8, 1.0, 0.2, 0, 0, 0, 0, 0, 0, 0] },
  closed: { name: '封閉式頭戴', gains: [-0.4, -0.8, -1.0, -0.6, 0.2, 0.2, 0, 0, 0.2, 0.2] },
  iem:    { name: '入耳式 IEM', gains: [0.4, 0.2, 0, 0, 0, -0.2, -0.8, -1.0, -0.4, 0.3] }
};


function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

  const DSP = {
    FREQS, FREQ_LABELS, Q_OCTAVE, SAMPLE_RATE, DAMPING_GAMMA,
    STYLE_PRESETS, SCREENING_QUESTIONS, ORTHO_AXIS_VECTORS, FEEDBACK_OPTIONS,
    AXIS_META, WAVELET_FREQS, PLOT_GRID,
    K_WEIGHTS, K_WEIGHT_SUM, A_WEIGHTS, A_WEIGHT_SUM,
    HP_COMPENSATION, escapeHtml,
    setActiveAudioProvider, getActiveSampleRate,
    biquadPeakingDb, computeCascadeCurve, analyzeEQ
  };
  Canonics.DSP = DSP;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = DSP;
  }
})(typeof window !== 'undefined' ? window : globalThis);
