# Canonics

**Psychoacoustic Headphone Equalization, Equal-Loudness Bayesian Psychophysics, and Resilient Empirical Bayes Preference Learning**

[![Version](https://img.shields.io/badge/Version-v2.7.1-blue.svg)](app/AndroidManifest.xml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Android API](https://img.shields.io/badge/Android-API%2036%20(Min%2024)-brightgreen.svg)](app/AndroidManifest.xml)
[![Paper](https://img.shields.io/badge/Monograph-20%20Pages%20PDF-navy.svg)](paper/Core_Algorithms_and_Intelligent_Audio_Personalization_Report.pdf)
[![Privacy](https://img.shields.io/badge/Privacy-100%25%20Offline%20%7C%20Zero%20INTERNET-success.svg)](app/AndroidManifest.xml)

[Core Algorithms](#core-algorithmic-architecture) •
[Architecture (v2.7.1)](#modular-architecture-v271) •
[Visual Highlights](#visual-highlights) •
[Verified Benchmarks](#verified-benchmarks) •
[Repository Structure](#repository-structure) •
[Quick Start](#reproducibility--quick-start) •
[Citation](#technical-monograph--citation) •
[License](#license--third-party-notices)

<img width="3467" height="1667" alt="fig1_algo_architecture" src="https://github.com/user-attachments/assets/f35913fa-176c-47e1-97d1-c14472268662" />

## Overview

Standardized headphone target curves (Harman In-Ear 2019, Harman Over-Ear 2018, JM-1 Diffuse Field) provide a strong population baseline, yet fail to capture individual pinna/ear-canal transfer functions, seal-dependent bass coupling, and evolving listening preferences. Conversely, manual 10-band equalization suffers from high dimensionality, inter-band spillover, and severe loudness-induced preference bias.

**Canonics** unifies acoustic filter synthesis, psychoacoustic loudness neutralization, adaptive Bayesian psychophysics, and continual Empirical Bayes preference learning into a single **100% offline, mathematically verifiable closed-loop Android application**.

## Core Algorithmic Architecture

| Engine | Mathematical Formulation | Key Verified Properties | 
| ----- | ----- | ----- | 
| **1. Five-Stage Cut-First FR Auto-Fit** | Damped Levenberg–Marquardt (12 iter.) over a 10-band ISO peaking biquad cascade (adaptive $`44.1\text{--}192\,\text{kHz}`$ active DAC sample rate, $`Q=\sqrt{2}`$) on a 240-pt log grid | Analytical $`100\text{--}6000\,\text{Hz}`$ vertical alignment; $`w(f)=0.06`$ above $`10\,\text{kHz}`$; $`8\times`$ $`16\,\text{kHz}`$ L2 penalty; Cut-First boost caps ($`+4.5\,\text{dB}`$ @ $`8\,\text{kHz}`$, $`+1.5\,\text{dB}`$ @ $`16\,\text{kHz}`$) + frequency-domain peak guard paired with time-domain safety limiter | 
| **2. K-Neutral 4-Axis Orthogonal Basis (**$`V, V^+`$**)** | Constrained Gram–Schmidt orthogonalization on the ITU-R BS.1770-4 ($`48\,\text{kHz}`$) zero-loudness hyperplane $`\mathcal{H}_K`$ | 4 perceptual axes (*Bass, Vocal, Treble, Comfort*); $`\kappa(V) = 1.8097`$; $`\max_{i \neq j} \lvert\cos\theta_{ij}\rvert = 0.1754`$; Moore–Penrose round-trip residual $`\lVert V^+ V^\top - I_4 \rVert_F = 4.10 \times 10^{-16}`$ (IEEE-754 exact; $`2.91 \times 10^{-5}`$ in 5-decimal JS embedding) | 
| **3. Adaptive 1D Bayesian Psychophysics & Blind A/B** | Exact 151-point discrete posterior grid ($`\Theta=[-7.5, +7.5]`$) with logistic lapse model ($`\beta=2.2, \varepsilon=0.10`$) & Hybrid Drift Anchor ($`\alpha_{\text{drift}}=0.04`$) | Step clamp $`[0.20, 1.65]`$; $`0.00\,\text{dB}`$ pink-noise K-weighted loudness alignment; fixed-horizon exact Binomial testing ($`N_{\text{eff}} = 5`$ one-sided, $`N_{\text{eff}} = 6`$ two-sided, single final unblinding, Type I error $`= 3.125\% \le 5\%`$); $`V^+`$ relative-delta projection ($`w_{\text{sig}}=1.40`$) | 
| **4. Resilient Empirical Bayes Prior Engine** | Cavity likelihood extraction + zero-shrinkage discounted conjugate precision ($`\gamma=0.88`$, $`\sigma_{\min}=1.30`$) + Huber clipping ($`\Delta_{\max}=2.0`$) | **Zero-Information Invariance** ($`w_s=0 \implies \Delta\mu \equiv 0`$); uncapped $`H = 5.42`$ ($`\text{ESS}_\infty = 8.33`$), operational cap-dominated $`H_{\text{eff}} = 1.55`$ sessions ($`\text{ESS}_{\text{eff}} = 2.77`$); **Consecutive-Surprise Reset** evaluated before zero-info gate ($`\lvert s \rvert \ge 2 \implies \gamma_{\text{eff}}=0.20, \Delta_{\max}=4.5, w_{\max}=0.48`$); strict transducer slot isolation | 

## Modular Architecture (v2.7.1)

Since v2.4.7, the Android codebase has been refactored into a cleanly layered, zero-bundler offline architecture verified against the frozen `v0` numerical baseline and ESLint `no-undef` static analysis:

* **Zero-Bundler 10-Module Offline Frontend (`app/assets/`):** Decomposed the monolithic `index.html` into a semantic HTML shell, extracted `css/studio.css`, and 10 ordered classic `<script>` + Node.js UMD modules (`demo-tracks.js`, `dsp-core.js`, `native-bridge.js`, `bayesian-tuner.js`, `fr-fitting.js`, `export-generators.js`, `canvas-plotter.js`, `preset-library.js`, `local-player.js`, `app-main.js`) with full Android WebView `file:///android_asset/` compatibility and `0` undefined global references.

* **Single-Exit Native Bridge (`CanonicsBridge.java` & `native-bridge.js`):** Isolated all 40 `@JavascriptInterface` methods out of `MainActivity.java` into standalone `CanonicsBridge.java` with non-blocking `SharedPreferences.apply()`, whitelisted KV persistence (`saveStore` / `loadStore`) preserving backward-compatible `eq_saved_presets_prefs` and `eq_local_player_prefs` storage routing, and `0` raw `window.AndroidBridge` calls outside `native-bridge.js`.

* **Adaptive DAC Sample-Rate DSP:** `getActiveSampleRate()` dynamically tracks `44.1 / 48 / 96 / 192 kHz` output contexts across both `biquadPeakingDb()` and the sample-rate-cached `getFrUnitBasis()` FR-fitting matrix, while preserving fixed `48 kHz` coefficients for ITU-R BS.1770-4 `K_WEIGHTS`.

* **RSI Concurrency & Security Hardening (v2.5.4):** Eliminated all nested `synchronized` locks across Java services, migrated playback token tracking to `AtomicLong` with managed single-thread metadata/art workers (8 MB art cap), unified preamp clamping, enforced `javac --release 8 -Xlint:all,-deprecation -Werror` (0 warnings), and hardened DOM/DSP boundary guards.

* **Native 4×2 Home-Screen Player Widget (v2.6.0):** Added zero-dependency `AppWidgetProvider` + `RemoteViews` (`CanonicsPlayerWidgetProvider.java`) with Studio OLED layout, `<= 160 px RGB_565` album art thumbnails, Prev / Play-Pause / Next controls, one-tap 10-band EQ Bypass toggle, bidirectional state sync across `MusicPlayerService` / `CanonicsBridge` / `MusicLibraryScanner`, and cold-start last-track fallback with automatic FGS cleanup on empty libraries.

* **Offline Listening History & Duration Tracker (v2.7.1):** Added native monotonic-clock session accounting (`ListeningStatsStore.java` via `SystemClock.elapsedRealtime()`) hooked across `MusicPlayerService` lifecycle events (background, lock-screen, and 4×2 widget playback), enforcing a 30 s / 50% valid-play threshold, deduplicated recent history (moving replayed tracks to the top), daily/7-day/all-time duration totals, and an XSS-safe Library History tab with one-tap replay and two-tap clear confirmation.

## Visual Highlights

| K-Neutral Orthogonal Basis & Cosine Gram Matrix | Real-World Cut-First FR Fit (Noble FoKus Mystique) | 
| ----- | ----- | 
| <img width="2254" height="904" alt="fig2_ortho_basis_kweight" src="https://github.com/user-attachments/assets/17ca562e-7eb0-4c63-8a2b-36d59ea03ed2" /> | <img width="2321" height="904" alt="fig3_fr_fitting_mystique" src="https://github.com/user-attachments/assets/831471ec-2fb2-42ea-b6ca-f8554b6e232b" /> | 

## Verified Benchmarks

<img width="2310" height="934" alt="fig4_rsi_ondevice_benchmark" src="https://github.com/user-attachments/assets/790e7063-3f45-4d6f-889b-3ca6a6aa4a85" />

### 1. Real-World Acoustic FR Auto-Fitting (Noble Audio FoKus Mystique, 695-pt DHRME)

Evaluated against the **Harman In-Ear 2019** target over $`20\text{--}10{,}000\,\text{Hz}`$:

| Equalization Profile | 10-Band ISO Gains (`31 Hz` to `16 kHz`, dB) | Preamp | Target RMSE | 
| ----- | ----- | ----- | ----- | 
| Raw Transducer (No EQ) | `[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]` | `0.00 dB` | `3.52 dB` | 
| Expert Manual Reference | `[-8.0, -5.0, -5.5, -4.0, 0.0, 0.0, -1.0, +0.5, -5.0, -4.0]` | `-1.00 dB` | `1.41 dB` | 
| **Canonics Cut-First LM** | **`[-9.3, -5.1, -6.1, -4.8, 0.0, 0.0, -0.6, 0.0, -5.6, -5.0]`** | **`-0.50 dB`** | **`0.96 dB` (`-72.7%`)** | 

### 2. Six-Regime, 300-Run Monte Carlo Continual Learning Benchmark ($`180{,}000`$ Sessions, Production-Aligned v2.4.4)

| Configuration | R1 Stable | R2 Cross-HP | R3 Drift | R4 Poison | R5 Confirm | R6 Mixed | Late MAE | Avg Clicks | Avg P95 | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| C0 Static Baseline | 0.529 | 0.400 | 0.294 | 0.380 | 0.555 | 0.514 | 0.445 | 3.31 | 1.557 | 
| C3 Cycle 1 (No Reset) | 0.219 | 0.236 | 0.669 | 0.227 | 0.356 | 0.222 | 0.321 | 2.01 | 1.144 | 
| C5 Passive (Default) | 0.370 | 0.258 | 0.365 | 0.358 | 0.371 | 0.349 | 0.345 | 2.92 | 1.231 | 
| **C5 Warm Promoted** | **0.238** | **0.239** | **0.379** | **0.262** | **0.323** | **0.237** | **0.280 (`-37.1%`)** | **1.76 (`-46.8%`)** | **1.049 (`-32.6%`)** | 

> **Benchmark Methodology & Limitations:** Simulated sessions use **oracle stopping** ($`\lvert x - \theta^* \rvert \le \tau_{\text{stop}}`$) to terminate clicking, which represents a well-specified upper-bound efficiency benchmark (warm-start strategies benefit most from starting near $`\theta^*`$; real listeners may take extra confirmation clicks). Listener noise parameters ($`\beta, \varepsilon`$) match the inference model, `Late MAE` is averaged over the late-session window, `Avg Clicks` is right-censored at `n_clicks + 1`, and the $`180{,}000`$ total counts cumulative mode-sessions across evaluated configurations.

### 3. Deterministic Longitudinal Safety Invariants

* **Zero-Click Invariance:** Exiting with $`< 2`$ clicks or $`\tau_{\text{lik}} \le 0.08`$ (without consecutive surprise) leaves $`(\mu, \sigma)`$ bit-for-bit unchanged.

* **Single-Session Outlier Immunity:** An extreme $`\theta = -6.0`$ outlier triggers only $`s = -1`$ and is bounded by Huber clipping (`1.64 -> 0.86 -> 1.31` immediate rebound).

* **Transducer Slot Isolation:** Uncalibrated earphones (`-1.24 -> -2.41`) cause `0.00` cross-leakage into calibrated monitor slots (`+2.11`).

* **Regime-Shift Recovery:** Evaluating the Consecutive-Surprise detector ($`\lvert s \rvert \ge 2`$) before the zero-information gate enables rapid reset (`R3 Drift` Late MAE `0.714 -> 0.379`, P95 `2.705 -> 1.569`).

## Repository Structure

```
canonics/
├── app/                          # Android API 36 + Offline Modular Web DSP application (v2.7.1)
│   ├── AndroidManifest.xml       # Zero INTERNET permission, offline-first manifest (versionCode 47)
│   ├── src/com/eqassistant/app/
│   │   ├── MainActivity.java     # Activity lifecycle, WebView hosting, SAF & AudioManager callbacks
│   │   ├── CanonicsBridge.java   # Standalone 42-method @JavascriptInterface bridge & whitelisted KV store
│   │   ├── MusicLibraryScanner.java # Managed background SAF scanner, importer & export writer
│   │   ├── AudioDeviceMonitor.java  # Safe AudioDeviceCallback & output transducer detector
│   │   ├── GlobalEqService.java  # System-wide DynamicsProcessing / Equalizer foreground service
│   │   ├── MusicPlayerService.java # Native local audio playback foreground service
│   │   ├── CanonicsPlayerWidgetProvider.java # Native 4x2 home-screen player & EQ toggle widget
│   │   └── ListeningStatsStore.java # Monotonic-clock offline listening history & duration tracker
│   ├── assets/                   # Zero-bundler offline Web DSP frontend
│   │   ├── index.html            # Semantic HTML shell with strict classic <script> load order
│   │   ├── tailwind.js           # Offline Tailwind CSS runtime
│   │   ├── audio/                # Raw binary CC-licensed MP3 reference tracks (pop, bass, acoustic)
│   │   ├── css/studio.css        # Extracted Studio OLED stylesheet
│   │   └── js/
│   │       ├── demo-tracks.js    # Lazy same-origin Blob URL loader (< 4 KB) for CC reference tracks
│   │       ├── dsp-core.js       # DOM-free RBJ biquad, adaptive Fs & 48 kHz K-weighting engine
│   │       ├── native-bridge.js  # Canonics.Bridge single-exit facade with legacy/localStorage fallback
│   │       ├── bayesian-tuner.js # 151-pt 1D Bayesian psychophysics & Empirical Bayes prior engine
│   │       ├── fr-fitting.js     # 5-stage Cut-First damped Levenberg–Marquardt FR auto-fitter
│   │       ├── export-generators.js # Equalizer APO / Wavelet AutoEQ / JSON config exporters
│   │       ├── canvas-plotter.js # Real-time EQ curve, FR overlay & FFT spectrum plotter
│   │       ├── preset-library.js # Multi-preset storage, switching & JSON import/export controller
│   │       ├── local-player.js   # Local music player UI, queue & custom album controller
│   │       └── app-main.js       # Application orchestrator & dependency-injected controller wiring
│   ├── res/                      # App icons, themes, and 4x2 home-screen widget layouts/drawables
│   └── scripts/build_apk.py      # Portable env-var driven APK build script
├── benchmarks/                   # Reproducible RSI Monte Carlo & figure generation suite
│   ├── requirements.txt
│   ├── benchmark_results.json    # Auto-exported production-aligned Monte Carlo metrics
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

## Reproducibility & Quick Start

### 1. Run RSI Monte Carlo Benchmarks & Regenerate All 8 Figures

```
cd benchmarks
pip install -r requirements.txt
python3 rsi_ondevice_prior_cycle3.py
python3 generate_report_figures.py
python3 generate_expanded_figures.py

```

### 2. Build the Android APK Locally (API 36)

```
export ANDROID_HOME=/path/to/android-sdk
# Optional release signing:
# export KEYSTORE_PATH=/path/to/release-key.jks
# export KEYSTORE_PASS=your_password
# export KEY_ALIAS=canonics
python3 app/scripts/build_apk.py

```

## Technical Monograph & Citation

The full 20-page mathematical monograph—including formal proofs of **Theorem 7.1 (Zero-Information Invariance)** and **Theorem 7.2 (Bounded Steady-State Precision & Memory Half-Life)**, exact ITU-R BS.1770-4 biquad coefficients, full $`V`$ and $`V^+`$ matrices, pseudocode Algorithms 1–3, and the 33-knot target tables—is available in [paper/Core_Algorithms_and_Intelligent_Audio_Personalization_Report.pdf](paper/Core_Algorithms_and_Intelligent_Audio_Personalization_Report.pdf).

```
@techreport{canonics2026,
  title  = {Psychoacoustic Frequency-Response Fitting, Equal-Loudness Bayesian Psychophysics, and Resilient Empirical Bayes Preference Learning for Personalized Audio Equalization},
  author = {C.Ka},
  year   = {2026},
  url    = {https://github.com/kanoka519/canonics}
}

```

## License & Third-Party Notices

* **Canonics Source Code:** Licensed under the [GNU General Public License v3.0 (GPL-3.0)](LICENSE).

* **Third-Party Components:** Incorporates GPLv3-compatible MIT-licensed target curves ([AutoEq](https://github.com/jaakkopasanen/AutoEq), Copyright © Jaakko Pasanen), [Tailwind CSS](https://tailwindcss.com/) (MIT), and Android Platform APIs (AOSP, Apache-2.0).

* **Audio Track Exclusion (Creative Commons):** Built-in reference listening excerpts—*All Comes to Life* by Madam Snowflake (**CC BY-NC 3.0**, non-commercial), *Dummy* by Ghost_k (**CC BY 2.5**), and Vivaldi's *Spring* 1st Movement performed by John Harrison / Wichita State University Chamber Players (**CC BY-SA 3.0 / 4.0**)—are **excluded from the GPLv3 code license** and remain governed by their respective Creative Commons licenses. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for full attributions, source links, and commercial-redistribution notes.