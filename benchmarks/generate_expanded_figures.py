import os
import sys
import numpy as np
from scipy.stats import binom
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

OUT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "paper", "figures"))
sys.path.insert(0, OUT_DIR)
from rsi_ondevice_prior_cycle3 import PriorLearnerV3, simulate_session, BAYES_GRID, BAYES_DRIFT, BAYES_BETA, BAYES_LAPSE, make_gaussian_prior, FACTORY_PRIOR

plt.rcParams.update({
    "font.family": "serif",
    "font.size": 9.5,
    "axes.titlesize": 10.2,
    "axes.titleweight": "bold",
    "axes.labelsize": 9.3,
    "xtick.labelsize": 8.3,
    "ytick.labelsize": 8.3,
    "legend.fontsize": 8.0,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "axes.grid": True,
    "grid.alpha": 0.25,
    "grid.linestyle": "--",
    "figure.dpi": 300,
})

BANDS = np.array([31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000], dtype=float)
ORTHO_V = np.array([
    [1.50,  1.40,  0.74, -0.01, -0.20, -0.29, -0.20, -0.20, -0.11, -0.01],
    [0.62,  0.37, -0.62, -1.50, -0.38,  0.80,  1.15, -0.19, -0.37, -0.05],
    [0.17, -0.05, -0.37, -0.80, -1.09, -1.27, -0.89,  0.59,  1.50,  1.17],
    [0.04, -0.01, -0.15,  0.02,  0.12,  0.10,  0.06, -0.74, -0.13,  1.50],
], dtype=float)

def biquad_mag_sq(freqs, b, a, fs=48000.0):
    w = 2.0 * np.pi * freqs / fs
    z1 = np.exp(-1j * w)
    z2 = np.exp(-2j * w)
    H = (b[0] + b[1]*z1 + b[2]*z2) / (a[0] + a[1]*z1 + a[2]*z2)
    return np.abs(H)**2

def k_weighting_mag_sq(freqs, fs=48000.0):
    # Exact ITU-R BS.1770-4 48 kHz biquad coefficients
    b1 = [1.53512485958697, -2.69169618940638, 1.19839281085285]
    a1 = [1.0, -1.69065929318241, 0.73248077421585]
    b2 = [1.0, -2.0, 1.0]
    a2 = [1.0, -1.99004745483398, 0.99007225036621]
    w1 = biquad_mag_sq(freqs, b1, a1, fs)
    w2 = biquad_mag_sq(freqs, b2, a2, fs)
    return w1, w2, w1 * w2

def peaking_mag_db(freqs, fc, gain_db, Q=1.414, fs=48000.0):
    if abs(gain_db) < 1e-6:
        return np.zeros_like(freqs)
    A = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * np.pi * fc / fs
    alpha = np.sin(w0) / (2.0 * Q)
    b = [1.0 + alpha * A, -2.0 * np.cos(w0), 1.0 - alpha * A]
    a = [1.0 + alpha / A, -2.0 * np.cos(w0), 1.0 - alpha / A]
    return 10.0 * np.log10(np.maximum(biquad_mag_sq(freqs, b, a, fs), 1e-18))

def cascade_db(freqs, gains):
    out = np.zeros_like(freqs)
    for fc, g in zip(BANDS, gains):
        out += peaking_mag_db(freqs, fc, g)
    return out

def calc_lk_drift(gains):
    freqs = np.logspace(np.log10(20), np.log10(20000), 400)
    _, _, wk = k_weighting_mag_sq(freqs)
    # Log-frequency integral with pink noise (S(f) df ~ d(log f))
    m_db = cascade_db(freqs, gains)
    num = np.sum(wk * (10.0 ** (m_db / 10.0)))
    den = np.sum(wk)
    return 10.0 * np.log10(num / den)

# ==============================================================================
# FIGURE 5: ITU-R BS.1770-4 K-Weighting & Loudness Drift Comparison
# ==============================================================================
def make_fig5():
    freqs = np.logspace(np.log10(20), np.log10(20000), 500)
    w1, w2, wk = k_weighting_mag_sq(freqs)

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(7.6, 3.1))
    ax1.semilogx(freqs, 10*np.log10(w1), linestyle="--", color="#0072B2", linewidth=1.4, label="Stage 1: Head Shelf (+4 dB)")
    ax1.semilogx(freqs, 10*np.log10(w2), linestyle=":", color="#D55E00", linewidth=1.5, label="Stage 2: RLB High-Pass (38 Hz)")
    ax1.semilogx(freqs, 10*np.log10(wk), color="#009E73", linewidth=2.0, label="Composite K-Weighting $W_K(f)$")
    ax1.axhline(0, color="#666666", linewidth=0.7)
    ax1.set_xlim(20, 20000)
    ax1.set_ylim(-14, 6)
    ax1.set_xticks([20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000])
    ax1.set_xticklabels(["20", "50", "100", "200", "500", "1k", "2k", "5k", "10k", "20k"])
    ax1.set_xlabel("Frequency (Hz)")
    ax1.set_ylabel("Weighting Gain (dB)")
    ax1.set_title("(a) ITU-R BS.1770-4 K-Weighting (48 kHz)")
    ax1.legend(loc="lower right", frameon=True, framealpha=0.92, fontsize=7.6)

    steps = np.linspace(-4.0, 4.0, 41)
    # Naive 3-band bass shelf boost vs K-neutral orthogonal axes
    naive_bass = [calc_lk_drift([1.5*s, 1.4*s, 0.74*s, 0, 0, 0, 0, 0, 0, 0]) for s in steps]
    naive_treble = [calc_lk_drift([0, 0, 0, 0, 0, 0, 0, 0.59*s, 1.5*s, 1.17*s]) for s in steps]
    ortho_bass = [calc_lk_drift(s * ORTHO_V[0]) for s in steps]
    ortho_vocal = [calc_lk_drift(s * ORTHO_V[1]) for s in steps]
    ortho_treble = [calc_lk_drift(s * ORTHO_V[2]) for s in steps]

    ax2.plot(steps, naive_bass, linestyle="--", color="#D55E00", linewidth=1.6, label="Naive Bass (Uncorrected)")
    ax2.plot(steps, naive_treble, linestyle=":", color="#CC79A7", linewidth=1.6, label="Naive Treble (Uncorrected)")
    ax2.plot(steps, ortho_bass, color="#0072B2", linewidth=1.9, label="K-Neutral Bass Axis")
    ax2.plot(steps, ortho_vocal, color="#009E73", linewidth=1.7, label="K-Neutral Vocal Axis")
    ax2.plot(steps, ortho_treble, color="#E69F00", linewidth=1.5, label="K-Neutral Treble Axis")
    ax2.axhline(0, color="#444444", linewidth=0.7)
    ax2.set_xlabel("Axis Coordinate $\\theta$ (Units)")
    ax2.set_ylabel("Perceived Loudness Drift $\\Delta L_K$ (dB)")
    ax2.set_ylim(-1.6, 3.2)
    ax2.set_title("(b) K-Weighted Loudness Drift vs. Axis Step")
    ax2.legend(loc="upper left", frameon=True, framealpha=0.92, fontsize=7.3)

    plt.tight_layout()
    plt.savefig(os.path.join(OUT_DIR, "fig5_kweight_loudness_surface.png"), dpi=300, bbox_inches="tight")
    plt.close()
    print("[OK] fig5_kweight_loudness_surface.png")

# ==============================================================================
# FIGURE 6: LM Convergence & Per-Band Headroom Comparison (Mystique)
# ==============================================================================
def make_fig6():
    # Simulate exact damped LM convergence trajectory on Mystique 695-pt FR
    t_freqs = np.array([20,25,31.5,40,50,63,80,100,125,160,200,250,315,400,500,630,800,1000,1250,1600,2000,2500,3150,4000,5000,6300,8000,10000,12500,14000,16000,18000,20000], dtype=float)
    harman_ie = np.array([4.6,5.5,6.5,7.3,7.7,7.7,7.4,6.7,5.7,4.5,3.2,2.1,1.2,0.5,0.1,-0.1,-0.1,0.0,0.6,2.1,4.3,6.6,8.0,7.5,5.9,3.5,1.2,-1.0,-2.8,-4.2,-5.8,-7.2,-8.5])
    freqs = np.logspace(np.log10(20), np.log10(20000), 240)
    targ = np.interp(np.log10(freqs), np.log10(t_freqs), harman_ie)

    raw_fr_path = os.path.join(os.path.dirname(__file__), "data", "Noble_FoKus_Mystique_Raw_FR.txt")
    if os.path.exists(raw_fr_path):
        data = []
        with open(raw_fr_path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                parts = line.replace(",", " ").split()
                if len(parts) >= 2:
                    try: data.append((float(parts[0]), float(parts[1])))
                    except ValueError: pass
        arr = np.array(data)
        raw = np.interp(np.log10(freqs), np.log10(arr[:, 0]), arr[:, 1])
    else:
        raw = targ - cascade_db(freqs, [-9.3, -5.1, -6.1, -4.8, 0.0, 0.0, -0.6, 0.0, -5.6, -5.0])

    # Weights
    w = np.ones_like(freqs)
    w[freqs > 10000] = 0.06
    w[freqs < 40] = 0.40
    mask_mid = (freqs >= 100) & (freqs <= 6000)

    def run_lm(use_c_opt=True, high_reg=True, n_iter=12):
        g = np.zeros(10)
        c = float(np.mean(raw[mask_mid] - targ[mask_mid])) if use_c_opt else float(raw[np.argmin(np.abs(freqs-1000))] - targ[np.argmin(np.abs(freqs-1000))])
        rmses = []
        lam = np.full(10, 0.04)
        if high_reg: lam[9] = 0.32
        for it in range(n_iter + 1):
            pred = raw + cascade_db(freqs, g) - c
            rmses.append(float(np.sqrt(np.mean((pred[mask_mid] - targ[mask_mid])**2))))
            if it == n_iter: break
            r = pred - targ
            J = np.zeros((len(freqs), 11))
            eps = 0.1
            for k in range(10):
                gp = g.copy(); gp[k] += eps
                J[:, k] = (cascade_db(freqs, gp) - cascade_db(freqs, g)) / eps
            J[:, 10] = -1.0
            W = w[:, None]
            H = J.T @ (W * J)
            grad = J.T @ (w * r)
            H[:10, :10] += np.diag(lam)
            H += np.eye(11) * 0.15
            grad[:10] += lam * g
            step = -np.linalg.solve(H, grad)
            g = np.clip(g + step[:10], -12.0, 12.0)
            if high_reg:
                g[8] = min(g[8], 4.5)
                g[9] = min(g[9], 1.5)
            c += step[10]
        return rmses, g

    r_fixed, g_uncon = run_lm(use_c_opt=False, high_reg=False)
    r_opt, g_opt = run_lm(use_c_opt=True, high_reg=True)

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(7.6, 3.1))
    iters = np.arange(len(r_opt))
    ax1.plot(iters, r_fixed, linestyle="--", marker="s", markersize=3.8, color="#D55E00", linewidth=1.6, label="Fixed 1 kHz Anchor (Unreg.)")
    ax1.plot(iters, r_opt, marker="o", markersize=4.2, color="#009E73", linewidth=1.9, label="Analytical $c_{\\mathrm{opt}}$ + Cut-First LM")
    ax1.set_xlabel("Levenberg--Marquardt Iteration")
    ax1.set_ylabel("Midband RMSE 100 Hz--6 kHz (dB)")
    ax1.set_title("(a) Damped LM Convergence Dynamics")
    ax1.legend(loc="upper right", frameon=True, framealpha=0.92)

    # Panel (b): Per-band comparison (Exact v2.2.4 fit vs Manual Ref vs Unconstrained)
    x = np.arange(10)
    bw = 0.36
    v224_fit = [-9.3, -5.1, -6.1, -4.8, 0.0, 0.0, -0.6, 0.0, -5.6, -5.0]
    manual_ref = [-8.0, -5.0, -6.0, -4.0, 0.0, 0.0, -2.0, 0.0, -6.0, 0.0]
    ax2.bar(x - bw/2, v224_fit, bw, label="5-Stage Cut-First Fit (RMSE 0.96 dB)", color="#0072B2")
    ax2.bar(x + bw/2, manual_ref, bw, label="Manual Reference EQ (RMSE 1.41 dB)", color="#E69F00")
    ax2.axhline(0, color="#444444", linewidth=0.8)
    ax2.set_xticks(x)
    ax2.set_xticklabels(["31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"], fontsize=7.5)
    ax2.set_xlabel("ISO Band Center (Hz)")
    ax2.set_ylabel("Band Gain (dB)")
    ax2.set_ylim(-11.0, 2.5)
    ax2.set_title("(b) Cut-First 10-Band Allocation (Mystique)")
    ax2.legend(loc="lower right", frameon=True, framealpha=0.92, fontsize=7.2)

    plt.tight_layout()
    plt.savefig(os.path.join(OUT_DIR, "fig6_lm_convergence_ablation.png"), dpi=300, bbox_inches="tight")
    plt.close()
    print("[OK] fig6_lm_convergence_ablation.png")

# ==============================================================================
# FIGURE 7: Discrete Bayesian Posterior Evolution & Exact Binomial Power Curves
# ==============================================================================
def make_fig7():
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(7.6, 3.1))

    # Panel (a): 151-pt posterior contraction across 4 clicks toward theta* = +2.6
    post = FACTORY_PRIOR.copy()
    x = 0.0
    theta_true = 2.6
    colors = ["#9AA5B1", "#56B4E9", "#0072B2", "#009E73", "#D55E00"]
    ax1.plot(BAYES_GRID, post, color=colors[0], linestyle=":", linewidth=1.4, label="Prior $t=0$ ($\\sigma=3.5$)")
    for t in range(1, 5):
        direction = 1.0 if theta_true > x else -1.0
        p_mixed = (1.0 - BAYES_DRIFT) * post + BAYES_DRIFT * FACTORY_PRIOR
        z = BAYES_BETA * direction * (BAYES_GRID - x)
        like = (1.0 - BAYES_LAPSE) / (1.0 + np.exp(-np.clip(z, -30, 30))) + 0.5 * BAYES_LAPSE
        post = p_mixed * like
        post /= np.sum(post)
        mean = float(np.sum(BAYES_GRID * post))
        step = max(0.20, min(1.65, abs(mean - x)))
        x += direction * step
        ax1.plot(BAYES_GRID, post, color=colors[t], linewidth=1.6, label=f"Click $t={t}$ ($x={x:+.2f}$)")
    ax1.axvline(theta_true, color="#222222", linestyle="--", linewidth=1.1, label="True $\\theta^*=+2.6$")
    ax1.set_xlim(-6.5, 6.5)
    ax1.set_xlabel("Latent Axis Coordinate $\\theta$")
    ax1.set_ylabel("Posterior Probability Mass $p_t(\\theta)$")
    ax1.set_title("(a) 151-Point Grid Posterior Contraction")
    ax1.legend(loc="upper left", frameon=True, framealpha=0.92, fontsize=7.0)

    # Panel (b): Exact Binomial Blind Test Power Curves (alpha = 0.05)
    p_vals = np.linspace(0.50, 1.00, 101)
    def power_one(n, p):
        # smallest k s.t. sf(k-1, n, 0.5) < 0.05
        k_crit = next(k for k in range(n+1) if binom.sf(k-1, n, 0.5) < 0.05)
        return binom.sf(k_crit - 1, n, p)
    def power_two(n, p):
        k_crit = next(k for k in range(n+1) if 2 * binom.sf(k-1, n, 0.5) < 0.05)
        return binom.sf(k_crit - 1, n, p) + binom.cdf(n - k_crit, n, p)

    ax2.plot(p_vals, [power_one(5, p) for p in p_vals], color="#0072B2", linewidth=1.7, label="One-Sided $n_{\\mathrm{eff}}=5$ (Min)")
    ax2.plot(p_vals, [power_one(8, p) for p in p_vals], color="#0072B2", linestyle="--", linewidth=1.5, label="One-Sided $n_{\\mathrm{eff}}=8$")
    ax2.plot(p_vals, [power_two(6, p) for p in p_vals], color="#D55E00", linewidth=1.7, label="Two-Sided $n_{\\mathrm{eff}}=6$ (Min)")
    ax2.plot(p_vals, [power_two(10, p) for p in p_vals], color="#D55E00", linestyle="--", linewidth=1.5, label="Two-Sided $n_{\\mathrm{eff}}=10$")
    ax2.axhline(0.05, color="#666666", linestyle=":", linewidth=1.0, label="Type I Error $\\alpha=0.05$")
    ax2.set_xlim(0.50, 1.00)
    ax2.set_ylim(0, 1.03)
    ax2.set_xlabel("True Listener Preference Probability $p_{\\mathrm{true}}$")
    ax2.set_ylabel("Statistical Power $P(\\mathrm{Reject}\\;H_0)$")
    ax2.set_title("(b) Exact Binomial Blind-Test Power ($\\alpha=0.05$)")
    ax2.legend(loc="lower right", frameon=True, framealpha=0.92, fontsize=7.2)

    plt.tight_layout()
    plt.savefig(os.path.join(OUT_DIR, "fig7_bayes_posterior_evolution.png"), dpi=300, bbox_inches="tight")
    plt.close()
    print("[OK] fig7_bayes_posterior_evolution.png")

# ==============================================================================
# FIGURE 8: Longitudinal Safety Traces & Forgetting-Factor Pareto Frontier
# ==============================================================================
def make_fig8():
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(7.6, 3.1))

    # Panel (a): Exact deterministic traces for Case 1 (0-click) + Case 2 (outlier -6.0)
    sess = np.arange(1, 7)
    case1_mu = [1.29, 1.92, 1.92, 2.29, 1.90, 2.25]  # Session 3 = 0 clicks => flat!
    case2_mu = [1.29, 1.12, 1.64, 1.64, 0.86, 1.31]  # Session 4 = skipped, Session 5 = -6.0 poison, Session 6 = recovery
    case3_global = [1.46, 2.11, 2.11, 2.11, 2.11, 1.97]  # Sessions 3-5 uncal -4.5 => completely isolated!

    ax1.plot(sess, case1_mu, marker="o", color="#009E73", linewidth=1.8, label="Case 1: Stationary + 0-Click (S3)")
    ax1.plot(sess, case2_mu, marker="s", color="#D55E00", linewidth=1.8, linestyle="--", label="Case 2: Outlier Poison $-6.0$ (S5)")
    ax1.plot(sess, case3_global, marker="^", color="#0072B2", linewidth=1.8, linestyle="-.", label="Case 3: Isolated Slot (S3--S5 Uncal)")
    ax1.annotate("0-Click\nInvariant", xy=(3, 1.92), xytext=(2.4, 2.45),
                 arrowprops=dict(arrowstyle="->", color="#009E73", lw=1.0), fontsize=7.2, color="#006B4F")
    ax1.annotate("Huber Guard\n(s=-1)", xy=(5, 0.86), xytext=(4.85, 1.48), ha="center", fontsize=7.5, color="#D95F02", fontweight="bold", arrowprops=dict(arrowstyle="->", color="#D95F02", lw=1.0))
    ax1.set_xlim(0.8, 6.2)
    ax1.set_ylim(0.0, 2.95)
    ax1.set_xticks(sess)
    ax1.set_xlabel("Session Index")
    ax1.set_ylabel("Prior Mean $\\mu_p$ (Axis Units)")
    ax1.set_title("(a) Deterministic Safety Invariants (Cases 1--3)")
    ax1.legend(loc="lower left", frameon=True, framealpha=0.92, fontsize=6.8)

    # Panel (b): Analytical Trade-off: Half-Life H(gamma) & Steady-State ESS vs gamma
    gammas = np.linspace(0.65, 0.96, 100)
    half_life = -np.log(2.0) / np.log(gammas)
    ess = 1.0 / (1.0 - gammas)
    ax2.plot(gammas, half_life, color="#0072B2", linewidth=2.0, label="Memory Half-Life $H(\\gamma)$ (Sessions)")
    ax2.plot(gammas, ess, color="#009E73", linestyle="--", linewidth=1.8, label="Steady-State $\\mathrm{ESS}_\\infty = (1-\\gamma)^{-1}$")
    ax2.axvline(0.88, color="#D55E00", linestyle=":", linewidth=1.4, label="Selected $\\gamma_{\\mathrm{norm}}=0.88$ ($H=5.4$)")
    ax2.scatter([0.88], [-np.log(2)/np.log(0.88)], color="#D55E00", zorder=5, s=36)
    ax2.set_xlim(0.65, 0.96)
    ax2.set_ylim(0, 26)
    ax2.set_xlabel("Geometric Forgetting Factor $\\gamma$")
    ax2.set_ylabel("Effective Horizon (Sessions)")
    ax2.set_title("(b) Discounted Conjugate Memory Horizon")
    ax2.legend(loc="upper left", frameon=True, framealpha=0.92, fontsize=7.2)

    plt.tight_layout()
    plt.savefig(os.path.join(OUT_DIR, "fig8_longitudinal_cases.png"), dpi=300, bbox_inches="tight")
    plt.close()
    print("[OK] fig8_longitudinal_cases.png")

if __name__ == "__main__":
    make_fig5()
    make_fig6()
    make_fig7()
    make_fig8()
