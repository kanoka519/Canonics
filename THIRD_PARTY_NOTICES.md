# Third-Party Notices and License Exclusions

Canonics source code is licensed under the **GNU General Public License v3.0 (GPL-3.0)** (see [LICENSE](https://www.google.com/search?q=LICENSE)).

This repository incorporates or interfaces with the following third-party components and assets, matching the in-app Open Source Licenses disclosure:

---

## 1. Tailwind CSS (Play Runtime) — MIT License
- **Copyright:** Copyright (c) Tailwind Labs, Inc.
- **License:** MIT License (GPLv3-compatible)
- **Usage:** Embedded offline UI styling engine (`app/assets/tailwind.js`).
- **Source:** https://tailwindcss.com/

## 2. Android Platform APIs (AOSP) — Apache License 2.0
- **Copyright:** The Android Open Source Project
- **License:** Apache-2.0 (GPLv3-compatible)
- **Usage:** Native audio decoding, media session management, and 10-band `DynamicsProcessing` audio effects APIs.
- **Source:** https://source.android.com/

## 3. AutoEq Target Curves — MIT License
- **Copyright:** Copyright (c) Jaakko Pasanen
- **License:** MIT License (GPLv3-compatible)
- **Usage:** Embedded acoustic reference target curve knots (`Harman in-ear 2019`, `Harman over-ear 2018`, and `Diffuse Field ISO 11904-1` derived `JM-1 + 10 dB tilt`) for offline frequency-response auto-fitting.
- **Source:** https://github.com/jaakkopasanen/AutoEq

## 4. Built-in Reference Audio Tracks — Separately Licensed (Excluded from GPLv3)
- **Tracks:** *All Comes to Life*, *Dummy* by Ghost_k, and Vivaldi's *Spring* (1st Movement)
- **Scope:** Embedded strictly for offline perceptual A/B listening comparison inside the tuning workbench.
- **License Note:** These audio recordings are **NOT** covered by the GNU GPLv3 source code license. All rights remain with their respective original authors and copyright holders under their original terms.
