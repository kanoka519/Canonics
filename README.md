&lt;div align=&quot;center&quot;&gt;

# Canonics

**Psychoacoustic Headphone Equalization, Equal-Loudness Bayesian Psychophysics, and Resilient Empirical Bayes Preference Learning**

[License: GPL v3](https://www.google.com/search?q=LICENSE)
[Android API](https://www.google.com/search?q=app%2FAndroidManifest.xml)
[Monograph](https://www.google.com/search?q=paper%2FCore_Algorithms_and_Intelligent_Audio_Personalization_Report.pdf)
[Privacy](https://www.google.com/search?q=app%2FAndroidManifest.xml)

[Core Algorithms](#core-algorithmic-architecture) •
[Visual Highlights](#visual-highlights) •
[Verified Benchmarks](#verified-benchmarks) •
[Repository Structure](#repository-structure) •
[Quick Start](#reproducibility--quick-start) •
[Citation](#technical-monograph--citation) •
[License](#license--third-party-notices)

&lt;/div&gt;

---

&lt;p align=&quot;center&quot;&gt;
  &lt;img src=&quot;paper/figures/fig1_algo_architecture.png&quot; alt=&quot;Canonics Closed-Loop Algorithmic Architecture&quot; width=&quot;92%&quot;&gt;
&lt;/p&gt;

## Overview

Standardized headphone target curves (Harman In-Ear 2019, Harman Over-Ear 2018, JM-1 Diffuse Field) provide a strong population baseline, yet fail to capture individual pinna/ear-canal transfer functions, seal-dependent bass coupling, and evolving listening preferences. Conversely, manual 10-band equalization suffers from high dimensionality, inter-band spillover, and severe loudness-induced preference bias.

**Canonics** unifies acoustic filter synthesis, psychoacoustic loudness neutralization, adaptive Bayesian psychophysics, and continual Empirical Bayes preference learning into a single **100% offline, mathematically verifiable closed-loop system**.

---

## Core Algorithmic Architecture

| Engine | Mathematical Formulation | Key Verified Properties |
| :--- | :--- | :--- |
| **1. Five-Stage Cut-First FR Auto-Fit** | Damped Levenberg–Marquardt (12 iter.) over a 10-band ISO peaking biquad cascade ($48\,\text{kHz}$, $Q=\sqrt{2}$) on a 240-pt log grid | Analytical $100\text{--}6000\,\text{Hz}$ vertical alignment; $w(f)=0.06$ above $10\,\text{kHz}$; $8\times$ $16\,\text{kHz}$ L2 penalty; Cut-First boost caps ($+4.5\,\text{dB}$ @ $8\,\text{kHz}$, $+1.5\,\text{dB}$ @ $16\,\text{kHz}$) |
| **2. K-Neutral 4-Axis Orthogonal Basis ($V, V^+$)** | Constrained Gram–Schmidt orthogonalization on the ITU-R BS.1770-4 zero-loudness hyperplane $\mathcal{H}_K$ | 4 perceptual axes (*Bass, Vocal, Treble, Comfort*); $\kappa(V) = 1.810$; $\max_{i \neq j} |\cos\theta_{ij}| = 0.1754$; Moore–Penrose round-trip residual $\|V^+ V^\top - I_4\|_F = 6.66 \times 10^{-16}$ |
| **3. Adaptive 1D Bayesian Psychophysics & Blind A/B** | Exact 151-point discrete posterior grid ($\Theta=[-7.5, +7.5]$) with logistic lapse model ($\beta=2.2, \varepsilon=0.10$) & Hybrid Drift Anchor ($\alpha_{\text{drift}}=0.04$) | Step clamp $[0.20, 1.65]$; $0.00\,\text{dB}$ K-weighted loudness lock; exact Binomial testing ($n_{\text{eff}} \ge 5$ one-sided, $n_{\text{eff}} \ge 6$ two-sided, $\alpha=0.05$); $V^+$ relative-delta projection ($w_{\text{sig}}=1.40$) |
| **4. Resilient Empirical Bayes Prior Engine** | Cavity likelihood extraction + discounted conjugate precision ($\gamma=0.88$, $\sigma_{\min}=1.30$) + Huber clipping ($\Delta_{\max}=2.0$) | **Zero-Information Invariance** ($w_s=0 \implies \Delta\mu \equiv 0$); memory half-life $H = 5.42$ sessions ($\text{ESS}_\infty = 8.33$); **Consecutive-Surprise Reset** ($|s| \ge 2 \implies \gamma_{\text{eff}}=0.20, \Delta_{\max}=4.5, w_{\max}=0.48$); strict transducer slot isolation |

---

## Visual Highlights

| K-Neutral Orthogonal Basis & Cosine Gram Matrix | Real-World Cut-First FR Fit (Noble FoKus Mystique) |
| :---: | :---: |
| &lt;img src=&quot;paper/figures/fig2_ortho_basis_kweight.png&quot; alt=&quot;K-Neutral Orthogonal Basis&quot; width=&quot;100%&quot;&gt; | &lt;img src=&quot;paper/figures/fig3_fr_fitting_mystique.png&quot; alt=&quot;FR Fitting Mystique&quot; width=&quot;100%&quot;&gt; |

&lt;p align=&quot;center&quot;&gt;
  &lt;img src=&quot;paper/figures/fig4_rsi_ondevice_benchmark.png&quot; alt=&quot;Six-Regime Monte Carlo Benchmark&quot; width=&quot;92%&quot;&gt;
&lt;/p&gt;

---

## Verified Benchmarks

### 1. Real-World Acoustic FR Auto-Fitting (Noble Audio FoKus Mystique, 695-pt DHRME)

Evaluated against the **Harman In-Ear 2019** target over $20\text{--}10{,}000\,\text{Hz}$:

| Equalization Profile | 10-Band ISO Gains (`31 Hz` $\to$ `16 kHz`, dB) | Preamp | Target RMSE |
| :--- | :--- | :---: | :---: |
| Raw Transducer (No EQ) | `[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]` | `0.00 dB` | `3.52 dB` |
| Expert Manual Reference | `[-8.0, -5.0, -5.5, -4.0, 0.0, 0.0, -1.0, +0.5, -5.0, -4.0]` | `-1.00 dB` | `1.41 dB` |
| **Canonics Cut-First LM** | **`[-9.3, -5.1, -6.1, -4.8, 0.0, 0.0, -0.6, 0.0, -5.6, -5.0]`** | **`-0.50 dB`** | **`0.96 dB` (`-72.7%`)** |

### 2. Six-Regime, 300-Run Monte Carlo Continual Learning Benchmark ($180{,}000$ Sessions)

| Configuration | R1 Stable | R2 Noisy | R3 Shift | R4 Outlier | R5 Cold | R6 Fatigue | Comp. MAE | Avg Clicks | Avg P95 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| C0 Static Baseline | 0.529 | 0.400 | 0.294 | 0.380 | 0.555 | 0.514 | 0.445 | 3.31 | 1.557 |
| C3 Cycle 1 (No Reset) | 0.208 | 0.229 | 0.574 | 0.229 | 0.342 | 0.223 | 0.301 | 2.10 | 1.095 |
| C5 Passive (Default) | 0.307 | 0.251 | 0.319 | 0.306 | 0.308 | 0.315 | 0.301 | 2.68 | 1.142 |
| **C5 Warm Promoted** | **0.256** | **0.233** | **0.341** | **0.266** | **0.381** | **0.253** | **0.288 (`-35.3%`)** | **1.98 (`-40.2%`)** | **1.024 (`-34.2%`)** |

### 3. Deterministic Longitudinal Safety Invariants
- **Zero-Click Invariance:** Exiting with $0$ clicks leaves $(\mu, \sigma)$ bit-for-bit unchanged (`1.92 -> 1.92`).
- **Single-Session Outlier Immunity:** An extreme $\theta = -6.0$ outlier triggers only $s = -1$ and is bounded by Huber clipping (`1.64 -> 0.86 -> 1.31` immediate rebound).
- **Transducer Slot Isolation:** Uncalibrated earphones (`-1.24 -> -2.41`) cause `0.00` cross-leakage into calibrated monitor slots (`+2.11`).
- **Regime-Shift Recovery:** Two consecutive surprises (`|s| >= 2`) trigger rapid reset (`2.59 -> 1.71 -> -0.74 -> -1.21`), converging within 3 sessions.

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
├── paper/                        # 19-page publication-grade English technical monograph
│   ├── Core_Algorithms_and_Intelligent_Audio_Personalization_Report.pdf
│   ├── Core_Algorithms_and_Intelligent_Audio_Personalization_Report.tex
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

### 2. Compile the 19-Page Technical Monograph
```bash
cd paper
pdflatex Core_Algorithms_and_Intelligent_Audio_Personalization_Report.tex
pdflatex Core_Algorithms_and_Intelligent_Audio_Personalization_Report.tex
```

### 3. Build the Android APK Locally (API 36)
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

The full 19-page mathematical monograph—including formal proofs of **Theorem 7.1 (Zero-Information Invariance)** and **Theorem 7.2 (Bounded Steady-State Precision & Memory Half-Life)**, exact ITU-R BS.1770-4 biquad coefficients, full $V$ and $V^+$ matrices, pseudocode Algorithms 1–3, and the 33-knot target tables—is available in [paper/Core\_Algorithms\_and\_Intelligent\_Audio\_Personalization\_Report.pdf](https://www.google.com/search?q=paper%2FCore_Algorithms_and_Intelligent_Audio_Personalization_Report.pdf).

```bibtex
@techreport{canonics2026,
  title  = {Psychoacoustic Frequency-Response Fitting, Equal-Loudness Bayesian Psychophysics, and Resilient Empirical Bayes Preference Learning for Personalized Audio Equalization},
  author = {Canonics Contributors},
  year   = {2026},
  url    = {https://github.com/kanon519/canonics}
}
```

---

## License & Third-Party Notices

- **Canonics Source Code:** Licensed under the **[GNU General Public License v3.0 (GPL-3.0)](https://www.google.com/search?q=LICENSE)**.
- **Third-Party Components:** Incorporates GPLv3-compatible MIT-licensed target curves ([AutoEq](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fjaakkopasanen%2FAutoEq), Copyright © Jaakko Pasanen), [Tailwind CSS](https://www.google.com/search?q=https%3A%2F%2Ftailwindcss.com%2F) (MIT), and Android Platform APIs (AOSP, Apache-2.0).
- **Audio Track Exclusion:** Built-in reference listening tracks (*All Comes to Life*, *Dummy* by Ghost_k, and Vivaldi's *Spring*, 1st Movement) are **excluded from the GPLv3 code license** and remain under their respective original authors' terms. See [THIRD\_PARTY\_NOTICES.md](https://www.google.com/search?q=THIRD_PARTY_NOTICES.md) for full details.
