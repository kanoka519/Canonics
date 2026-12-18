# Third-Party Notices

Canonics is licensed under the **GNU General Public License v3.0 (GPL-3.0)** (see [LICENSE](LICENSE)).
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
- **Usage:** Embedded acoustic reference target curve knots (`Harman in-ear 2019`, `Harman over-ear 2018`, and `Diffuse Field ISO 11904-1` derived `JM-1 + 10 dB tilt`) for offline frequency-response auto-fitting (`app/assets/js/fr-fitting.js`).
- **Source:** https://github.com/jaakkopasanen/AutoEq

## 4. Built-in Reference Audio Tracks — Creative Commons Licensed (Excluded from GPLv3)

The three built-in reference audio excerpts stored in `app/assets/audio/` (`pop.mp3`, `bass.mp3`, `acoustic.mp3`) and loaded lazily via `app/assets/js/demo-tracks.js` for offline perceptual A/B listening comparison are **explicitly excluded from the GNU GPLv3 source code license** and remain governed by their respective Creative Commons licenses below (each excerpt has been trimmed and transcoded to MP3 solely for compact offline playback):

1. **All Comes to Life**
   - **Author:** Madam Snowflake (featuring stems by Dysfunction_AL), 2016
   - **License:** [Creative Commons Attribution-NonCommercial 3.0 Unported (CC BY-NC 3.0)](https://creativecommons.org/licenses/by-nc/3.0/)
   - **Source:** https://ccmixter.org/files/snowflake/52657
   - **Modification:** Trimmed and transcoded excerpt for offline A/B auditioning.
   - **Non-Commercial Notice:** Because CC BY-NC 3.0 restricts commercial use and is incompatible with GPLv3, this audio asset is distributed strictly as a separate non-commercial data asset. Any commercial redistribution of Canonics must remove or replace this track.

2. **Dummy**
   - **Author:** Ghost_k (Ghost Kollective), 2012
   - **License:** [Creative Commons Attribution 2.5 Unported (CC BY 2.5)](https://creativecommons.org/licenses/by/2.5/)
   - **Source:** https://ccmixter.org/files/ghost_k/39113
   - **Modification:** Trimmed and transcoded excerpt for offline A/B auditioning.

3. **Antonio Vivaldi — *The Four Seasons*, Concerto No. 1 in E major, Op. 8, RV 269 ("La primavera" / *Spring*), 1st Movement: Allegro**
   - **Performers:** John Harrison (violin), Wichita State University Chamber Players, conducted by Robert Turizziani (2000)
   - **License:** [Creative Commons Attribution-ShareAlike 3.0 Unported / 4.0 International (CC BY-SA 3.0 / 4.0)](https://creativecommons.org/licenses/by-sa/4.0/)
   - **Source:** https://commons.wikimedia.org/wiki/File:Vivaldi_-_Four_Seasons_1_Spring_mvt_1_Allegro_-_John_Harrison_violin.oga
   - **Modification:** Trimmed and transcoded excerpt for offline A/B auditioning; redistributed under the same CC BY-SA terms.
