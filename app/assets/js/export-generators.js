/* Canonics Export Generators (Equalizer APO / AutoEQ / Wavelet / JSON) */
(function (root) {
  'use strict';
  const Canonics = root.Canonics = root.Canonics || {};
  const DSP = Canonics.DSP || (typeof require === 'function' ? require('./dsp-core.js') : null);
  if (!DSP) throw new Error('Canonics.DSP must be loaded before export-generators.js');
  const { FREQS, FREQ_LABELS, Q_OCTAVE, WAVELET_FREQS, analyzeEQ, computeCascadeCurve } = DSP;

// =========================================================================
// 7. EXPORT GENERATORS
// =========================================================================
function buildExportContent(tab, state, getActiveStyleMeta) {
  const metrics = analyzeEQ(state.gains);
  const preset = getActiveStyleMeta(state.selectedStyleId);

  if (tab === 'apo') {
    const lines = [
      `# 耳機聽感自適應 EQ 匯出（起始風格：${preset.name}${preset.id === 'screened' && state.screening.summaryText ? ' [' + state.screening.summaryText + ']' : ''}，迭代 ${state.round} 輪）`,
      `Preamp: ${metrics.safePreampDb.toFixed(2)} dB`
    ];
    for (let i = 0; i < FREQS.length; i++) {
      lines.push(
        `Filter ${i + 1}: ON PK Fc ${FREQS[i]} Hz Gain ${state.gains[i].toFixed(1)} dB Q ${Q_OCTAVE}`
      );
    }
    return {
      filename: `headphone_eq_apo_${preset.id}.txt`,
      desc: '適用於 Windows Equalizer APO / Peace GUI 或 macOS eqMac 匯入，已自動包含防削波 Preamp 數值。',
      content: lines.join('\n')
    };
  }

  if (tab === 'wavelet') {
    // Compute exact cascaded curve at all 127 Wavelet frequencies and normalize max to 0 dB
    const rawVals = computeCascadeCurve(state.gains, WAVELET_FREQS);
    const peak = Math.max(0, ...rawVals);
    const pairs = WAVELET_FREQS.map((f, idx) => `${f} ${(rawVals[idx] - peak).toFixed(1)}`);
    return {
      filename: `headphone_eq_wavelet_${preset.id}.txt`,
      desc: '適用於 Android Wavelet（AutoEQ 匯入），由 10 段雙二階級聯響應精確取樣 127 個頻點並歸一化防削波。',
      content: `GraphicEQ: ${pairs.join('; ')}`
    };
  }

  const payload = {
    app: 'Canonics',
    baseStyle: preset.name,
    screeningSummary: preset.id === 'screened' ? state.screening.summaryText : null,
    iterations: state.round,
    safePreampDb: Number(metrics.safePreampDb.toFixed(2)),
    truePeakDb: Number(metrics.maxPeak.toFixed(2)),
    bands: FREQS.map((f, i) => ({
      frequencyHz: f,
      label: FREQ_LABELS[i],
      gainDb: state.gains[i],
      q: Q_OCTAVE
    })),
    feedbackHistory: state.history.map((h, i) => ({
      round: i + 1,
      feedback: h.label,
      dampingFactor: Number(h.eta.toFixed(3)),
      reversed: h.reversed
    }))
  };
  return {
    filename: `headphone_eq_${preset.id}.json`,
    desc: '完整 JSON 結構化參數與調音歷程備份，方便二次開發或跨裝置分享。',
    content: JSON.stringify(payload, null, 2)
  };
}


  const Export = { buildExportContent };
  Canonics.Export = Export;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Export;
  }
})(typeof window !== 'undefined' ? window : globalThis);
