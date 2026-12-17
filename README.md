# Canonics

**Psychoacoustic Headphone Equalization, Equal-Loudness Bayesian Psychophysics, and Resilient Empirical Bayes Preference Learning**

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Android API](https://img.shields.io/badge/Android-API%2036%20(Min%2028)-3DDC84.svg?logo=android&logoColor=white)](app/AndroidManifest.xml)
[![Monograph](https://img.shields.io/badge/Technical%20Monograph-20%20Pages%20PDF-16365C.svg)](paper/Core_Algorithms_and_Intelligent_Audio_Personalization_Report.pdf)
[![Privacy](https://img.shields.io/badge/Network-100%25%20Offline%20Zero%20Permissions-success.svg)](app/AndroidManifest.xml)

[Core Algorithms](#core-algorithmic-architecture) •
[Visual Highlights](#visual-highlights) •
[Verified Benchmarks](#verified-benchmarks) •
[Repository Structure](#repository-structure) •
[Quick Start](#reproducibility--quick-start) •
[Citation](#technical-monograph--citation) •
[License](#license--third-party-notices)

---

<img width="3467" height="1667" alt="fig1_algo_architecture" src="https://github.com/user-attachments/assets/f35913fa-176c-47e1-97d1-c14472268662" />

## Overview

Standardized headphone target curves (Harman In-Ear 2019, Harman Over-Ear 2018, JM-1 Diffuse Field) provide a strong population baseline, yet fail to capture individual pinna/ear-canal transfer functions, seal-dependent bass coupling, and evolving listening preferences. Conversely, manual 10-band equalization suffers from high dimensionality, inter-band spillover, and severe loudness-induced preference bias.

**Canonics** unifies acoustic filter synthesis, psychoacoustic loudness neutralization, adaptive Bayesian psychophysics, and continual Empirical Bayes preference learning into a single **100% offline, mathematically verifiable closed-loop system**.

---

## Core Algorithmic Architecture

| Engine | Mathematical Formulation | Key Verified Properties |
| :--- | :--- | :--- |
| **1. Five-Stage Cut-First FR Auto-Fit** | Damped Levenberg–Marquardt (12 iter.) over a 10-band ISO peaking biquad cascade ($48\,\text{kHz}$, $Q=\sqrt{2}$) on a 240-pt log grid | Analytical $100\text{--}6000\,\text{Hz}$ vertical alignment; 4-zone smooth confidence weight ($w(f)=0.06$ above $10\,\text{kHz}$); $8\times$ $16\,\text{kHz}$ L2 penalty; Cut-First boost caps ($+4.5\,\text{dB}$ @ $8\,\text{kHz}$, $+1.5\,\text{dB}$ @ $16\,\text{kHz}$) |
| **2. K-Neutral 4-Axis Orthogonal Basis ($V, V^+$)** | Constrained Gram–Schmidt orthogonalization on the ITU-R BS.1770-4 zero-loudness hyperplane $\mathcal{H}_K$ | 4 perceptual axes (*Bass, Vocal, Treble, Comfort*); $\kappa(V) = 1.810$; $\max_{i \neq j} \lvert\cos\theta_{ij}\rvert = 0.1754$; Moore–Penrose round-trip residual $\lVert V^+ V^\top - I_4 \rVert_F = 4.10 \times 10^{-16}$ |
| **3. Adaptive 1D Bayesian Psychophysics & Blind A/B** | Exact 151-point discrete posterior grid ($\Theta=[-7.5, +7.5]$) with logistic lapse model ($\beta=2.2, \varepsilon=0.10$) & Hybrid Drift Anchor ($\alpha_{\text{drift}}=0.04$) | Step clamp $[0.20, 1.65]$; $0.00\,\text{dB}$ K-weighted loudness lock; fixed-horizon exact Binomial testing ($N_{\text{eff}}=5$ one-sided / $N_{\text{eff}}=6$ two-sided, single final unblinding, exact Type I error $3.125\% \le 5\%$); $V^+$ relative-delta projection ($w_{\text{sig}}=1.40$) |
| **4. Resilient Empirical Bayes Prior Engine** | Cavity likelihood extraction + discounted conjugate precision ($\gamma=0.88$, $\sigma_{\min}=1.30$) + zero-shrinkage Huber update ($\Delta_{\max}=2.0$) | **Zero-Information Invariance** ($w_s=0 \implies \Delta\mu \equiv 0$); uncapped bound $H = 5.42$ / cap-dominated operational $H_{\text{eff}} = 1.55$ sessions ($\text{ESS}_{\text{eff}} = 2.77$); **Consecutive-Surprise Reset** ($\lvert s \rvert \ge 2 \implies \gamma_{\text{eff}}=0.20, \Delta_{\max}=4.5, w_{\max}=0.48$); strict transducer slot isolation |

---

## Visual Highlights

| K-Neutral Orthogonal Basis & Cosine Gram Matrix | Real-World Cut-First FR Fit (Noble FoKus Mystique) |
| :---: | :---: |
| <img width="2254" height="904" alt="fig2_ortho_basis_kweight" src="https://github.com/user-attachments/assets/17ca562e-7eb0-4c63-8a2b-36d59ea03ed2" /> | <img width="2321" height="904" alt="fig3_fr_fitting_mystique" src="https://github.com/user-attachments/assets/831471ec-2fb2-42ea-b6ca-f8554b6e232b" /> |

---

## Verified Benchmarks

<img width="2310" height="934" alt="fig4_rsi_ondevice_benchmark" src="https://github.com/user-attachments/assets/790e7063-3f45-4d6f-889b-3ca6a6aa4a85" />

### 1. Real-World Acoustic FR Auto-Fitting (Noble Audio FoKus Mystique, 695-pt DHRME)

Evaluated against the **Harman In-Ear 2019** target over $20\text{--}10{,}000\,\text{Hz}$:

| Equalization Profile | 10-Band ISO Gains (`31.25 Hz` to `16 kHz`, dB) | Preamp | Target RMSE |
| :--- | :--- | :---: | :---: |
| Raw Transducer (No EQ) | `[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]` | `0.00 dB` | `3.52 dB` |
| Expert Manual Reference | `[-8.0, -5.0, -5.5, -4.0, 0.0, 0.0, -1.0, +0.5, -5.0, -4.0]` | `-1.00 dB` | `1.41 dB` |
| **Canonics Cut-First LM** | **`[-9.3, -5.1, -6.1, -4.8, 0.0, 0.0, -0.6, 0.0, -5.6, -5.0]`** | **`-0.50 dB`** | **`0.96 dB` (`-72.7%`)** |

### 2. Six-Regime, 300-Run Monte Carlo Continual Learning Benchmark ($180{,}000$ Sessions)

| Configuration | R1 Stable | R2 Noisy | R3 Shift | R4 Outlier | R5 Cold | R6 Fatigue | Comp. MAE | Avg Clicks | Avg P95 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| C0 Static Baseline | 0.529 | 0.400 | 0.294 | 0.380 | 0.555 | 0.514 | 0.445 | 3.31 | 1.557 |
| C3 Cycle 1 (No Reset) | 0.224 | 0.218 | 0.823 | 0.228 | 0.372 | 0.227 | 0.349 | 2.14 | 1.164 |
| C5 Passive (Default) | 0.335 | 0.251 | 0.327 | 0.311 | 0.334 | 0.327 | 0.314 | 2.82 | 1.146 |
| **C5 Warm Promoted** | **0.235** | **0.227** | **0.357** | **0.249** | **0.290** | **0.221** | **0.263 (`-40.9%`)** | **1.65 (`-50.2%`)** | **0.928 (`-40.4%`)** |

### 3. Deterministic Longitudinal Safety Invariants
- **Zero-Click Invariance:** Exiting with $0$ clicks leaves $(\mu, \sigma)$ bit-for-bit unchanged (`1.92 -> 1.92`).
- **Single-Session Outlier Immunity:** An extreme $\theta = -6.0$ outlier triggers only $s = -1$ and is bounded by Huber clipping (`1.64 -> 0.86 -> 1.31` immediate rebound).
- **Transducer Slot Isolation:** Uncalibrated earphones (`-1.24 -> -2.41`) cause `0.00` cross-leakage into calibrated monitor slots (`+2.11`).
- **Regime-Shift Recovery:** Two consecutive surprises ($\lvert s \rvert \ge 2$) trigger rapid reset (`2.59 -> 1.71 -> -0.74 -> -1.21`), converging within 3 sessions.

---

## Repository Structure

```text
canonics/
├── app/                          # Android API 36 + Offline Web DSP application
│   ├── AndroidManifest.xml       # Zero INTERNET permission, offline-first manifest
│   ├── src/com/eqassistant/app/  # MainActivity, GlobalEqService, MusicPlayerService
│   ├── assets/                   # Web DSP frontend (index.html, tailwind.js)
│   ├── res/                      # App icons and themes
│   └── scripts/build_apk.py      # Portable env-var driven APK build script
├── benchmarks/                   # Reproducible RSI Monte Carlo & figure generation suite
│   ├── requirements.txt
│   ├── rsi_ondevice_prior_cycle1.py
│   ├── rsi_ondevice_prior_cycle2.py
│   ├── rsi_ondevice_prior_cycle3.py
│   ├── generate_report_figures.py
│   └── generate_expanded_figures.py
├── paper/                        # 20-page publication-grade English technical monograph
│   ├── Core_Algorithms_and_Intelligent_Audio_Personalization_Report.pdf
│   └── figures/                  # All 8 publication-grade 300-DPI figures
├── LICENSE                       # GNU General Public License v3.0
├── THIRD_PARTY_NOTICES.md        # MIT / Apache-2.0 notices & audio track exclusions
├── .gitignore                    # Excludes keystores, build artifacts, and TeX auxiliaries
└── README.md
```

---

## Reproducibility & Quick Start

### 1. Run RSI Monte Carlo Benchmarks & Regenerate All 8 Figures
```bash
cd benchmarks
pip install -r requirements.txt
python3 rsi_ondevice_prior_cycle3.py
python3 generate_report_figures.py
python3 generate_expanded_figures.py
```

### 2. Build the Android APK Locally (API 36)
```bash
export ANDROID_HOME=/path/to/android-sdk
# Optional release signing:
# export KEYSTORE_PATH=/path/to/release-key.jks
# export KEYSTORE_PASS=your_password
# export KEY_ALIAS=canonics
python3 app/scripts/build_apk.py
```

---

## Technical Monograph & Citation

The full 20-page mathematical monograph—including formal proofs of **Theorem 7.1 (Zero-Information Invariance)** and **Theorem 7.2 (Bounded Steady-State Precision & Memory Half-Life)**, exact ITU-R BS.1770-4 biquad coefficients, full $V$ and $V^+$ matrices, pseudocode Algorithms 1–3, and the official 33-knot target tables—is available in [`paper/Core_Algorithms_and_Intelligent_Audio_Personalization_Report.pdf`](paper/Core_Algorithms_and_Intelligent_Audio_Personalization_Report.pdf).

```bibtex
@techreport{canonics2026,
  title  = {Psychoacoustic Frequency-Response Fitting, Equal-Loudness Bayesian Psychophysics, and Resilient Empirical Bayes Preference Learning for Personalized Audio Equalization},
  author = {C.Ka},
  year   = {2026},
  url    = {https://github.com/kanoka519/canonics}
}
```

---

## License & Third-Party Notices

- **Canonics Source Code:** Licensed under the **[GNU General Public License v3.0 (GPL-3.0)](LICENSE)**.
- **Third-Party Components:** Incorporates GPLv3-compatible MIT-licensed target curves ([AutoEq](https://github.com/jaakkopasanen/AutoEq), Copyright © Jaakko Pasanen), [Tailwind CSS](https://tailwindcss.com/) (MIT), and Android Platform APIs (AOSP, Apache-2.0).
- **Audio Track Exclusion:** Built-in reference listening tracks (*All Comes to Life*, *Dummy* by Ghost_k, and Vivaldi's *Spring*, 1st Movement) are **excluded from the GPLv3 code license** and remain under their respective original authors' terms. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) for full details.