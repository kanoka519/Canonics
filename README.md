# Canonics — Psychoacoustic Equalization & Adaptive Bayesian Audio Personalization

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Android API](https://img.shields.io/badge/Android-API%2036%20(Min%2028)-brightgreen.svg)](app/AndroidManifest.xml)
[![Paper](https://img.shields.io/badge/Monograph-19%20Pages%20PDF-navy.svg)](paper/Core_Algorithms_and_Intelligent_Audio_Personalization_Report.pdf)

**Canonics** is an open-source, offline-first headphone equalization and intelligent preference-learning system uniting:

1. **Five-Stage Cut-First Acoustic FR Auto-Fitting** — Damped Levenberg–Marquardt optimization over a 10-band ISO peaking biquad cascade ($48\,\text{kHz}$, $Q=\sqrt{2}$) with analytical $100\text{--}6000\,\text{Hz}$ alignment, $w(f)=0.06$ coupler-resonance attenuation above $10\,\text{kHz}$, $8\times$ $16\,\text{kHz}$ L2 regularization, and Cut-First boost caps ($+4.5\,\text{dB}$ @ $8\,\text{kHz}$, $+1.5\,\text{dB}$ @ $16\,\text{kHz}$).
2. **K-Neutral Four-Axis Orthogonal Perceptual Basis ($V, V^+$)** — Constrained Gram–Schmidt orthogonalization on the ITU-R BS.1770-4 zero-loudness hyperplane ($\kappa(V)=1.810$, $\max|\cos\theta_{ij}|=0.1754$, Moore–Penrose round-trip error $6.66 \times 10^{-16}$).
3. **Adaptive 1D Bayesian Psychophysics & Equal-Loudness Blind A/B Validation** — Exact 151-point discrete posterior grid ($\Theta=[-7.5, +7.5]$) with Hybrid Drift Anchor ($\alpha_{\text{drift}}=0.04$), $0.00\,\text{dB}$ K-weighted loudness lock, exact Binomial testing ($\alpha=0.05$), and relative-delta $V^+$ projection ($w_{\text{sig}}=1.40$).
4. **Resilient Empirical Bayes Personal Prior Engine** — Cavity likelihood extraction (Zero-Information Invariance), exponentially discounted conjugate precision ($\gamma=0.88$, $\sigma_{\min}=1.30$), Huber-clipped innovations ($\Delta_{\max}=2.0$), Consecutive-Surprise Regime-Shift Reset ($|s|\ge 2$), and transducer-isolated prior slots.

---

## Repository Structure

```text
canonics/
├── app/                          # Android API 36 + Web DSP application source
│   ├── AndroidManifest.xml
│   ├── src/com/eqassistant/app/  # MainActivity, GlobalEqService, MusicPlayerService
│   ├── assets/                   # Web DSP frontend (index.html, tailwind.js)
│   ├── res/                      # App icons & styles
│   └── scripts/build_apk.py      # Portable env-var driven APK build script
├── benchmarks/                   # Reproducible RSI Monte Carlo & figure scripts
│   ├── requirements.txt
│   ├── rsi_ondevice_prior_cycle1.py
│   ├── rsi_ondevice_prior_cycle2.py
│   ├── rsi_ondevice_prior_cycle3.py
│   ├── generate_report_figures.py
│   └── generate_expanded_figures.py
├── paper/                        # 19-page academic technical monograph
│   ├── Core_Algorithms_and_Intelligent_Audio_Personalization_Report.pdf
│   ├── Core_Algorithms_and_Intelligent_Audio_Personalization_Report.tex
│   └── figures/                  # All 8 publication-grade 300-DPI figures
├── LICENSE                       # GNU General Public License v3.0
├── THIRD_PARTY_NOTICES.md        # AutoEq & Tailwind CSS (MIT) notices
├── .gitignore                    # Strict filter excluding keystores & build artifacts
└── README.md
```

---

## Key Verified Benchmarks

### 1. Real-World Acoustic FR Fitting (Noble Audio FoKus Mystique, 695-pt DHRME)
- **Raw Transducer RMSE ($20\text{--}10\,\text{kHz}$, Harman IE 2019):** `3.52 dB`
- **Expert Manual Reference Fit:** `1.41 dB`
- **Canonics 5-Stage Cut-First LM Fit:** **`0.96 dB`** (`-72.7%` error reduction; Preamp `-0.50 dB`)

### 2. Six-Regime, 300-Run Monte Carlo Continual Learning Benchmark ($180{,}000$ Sessions)

| Configuration | R1 Stable | R2 Noisy | R3 Shift | R4 Outlier | R5 Cold | R6 Fatigue | Comp. MAE | Avg Clicks | Avg P95 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| C0 Static Baseline | 0.529 | 0.400 | 0.294 | 0.380 | 0.555 | 0.514 | 0.445 | 3.31 | 1.557 |
| C3 Cycle 1 (No Reset) | 0.208 | 0.229 | 0.574 | 0.229 | 0.342 | 0.223 | 0.301 | 2.10 | 1.095 |
| C5 Passive (Default) | 0.307 | 0.251 | 0.319 | 0.306 | 0.308 | 0.315 | 0.301 | 2.68 | 1.142 |
| **C5 Warm Promoted** | **0.256** | **0.233** | **0.341** | **0.266** | **0.381** | **0.253** | **0.288 (-35.3%)** | **1.98 (-40.2%)** | **1.024 (-34.2%)** |

---

## Reproducing Benchmarks & Paper

### Run Monte Carlo Benchmarks & Regenerate Figures
```bash
cd benchmarks
pip install -r requirements.txt
python3 rsi_ondevice_prior_cycle3.py
python3 generate_report_figures.py
python3 generate_expanded_figures.py
```

### Compile the 19-Page Technical Monograph
```bash
cd paper
pdflatex Core_Algorithms_and_Intelligent_Audio_Personalization_Report.tex
pdflatex Core_Algorithms_and_Intelligent_Audio_Personalization_Report.tex
```

### Build the Android APK Locally
```bash
export ANDROID_HOME=/path/to/android-sdk
# Optional signing:
# export KEYSTORE_PATH=/path/to/release-key.jks
# export KEYSTORE_PASS=your_password
python3 app/scripts/build_apk.py
```

---

## Attribution & License

Released under the [GNU General Public License v3.0 (GPL-3.0)](LICENSE). Third-party MIT-licensed target curves ([AutoEq](https://github.com/jaakkopasanen/AutoEq)) and UI utilities ([Tailwind CSS](https://tailwindcss.com/)) are documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
