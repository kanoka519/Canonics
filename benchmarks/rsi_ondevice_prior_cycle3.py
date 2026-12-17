"""Canonics RSI Cycle 3 On-Device Prior Benchmark (Production-Aligned v2.4.4).

Methodology & Limitations:
- Oracle Stopping: Simulated sessions terminate clicking when |x - theta_true| <= stop_tol
  (ground-truth distance). Because warm-start initializations begin closer to theta_true,
  reported clicks-to-target gains represent a well-specified upper bound rather than
  blind real-listener stopping behavior.
- Well-Specified Listener Model: User response slope (beta) and lapse (epsilon) match
  the Bayesian inference model.
- Metric Definitions: Reported MAE averages over the late-session evaluation window;
  clicks_to_target is right-censored at n_clicks + 1; 180,000 total sessions counts
  mode-sessions across evaluated configurations.
"""
import numpy as np

# Exact Canonics v2.3.0 constants
BAYES_GRID = np.round(np.linspace(-7.5, 7.5, 151), 4)
BAYES_DRIFT = 0.04
BAYES_BETA = 2.2
BAYES_LAPSE = 0.10
FACTORY_SIGMA = 3.5

# Exact ORTHO_AXIS_VECTORS from assets/index.html lines 1433-1437
ORTHO_V = np.array([
    [1.50,  1.40,  0.74, -0.01, -0.20, -0.29, -0.20, -0.20, -0.11, -0.01],  # bass
    [0.62,  0.37, -0.62, -1.50, -0.38,  0.80,  1.15, -0.19, -0.37, -0.05],  # vocal
    [0.17, -0.05, -0.37, -0.80, -1.09, -1.27, -0.89,  0.59,  1.50,  1.17],  # treble
    [0.04, -0.01, -0.15,  0.02,  0.12,  0.10,  0.06, -0.74, -0.13,  1.50],  # comfort
], dtype=float)  # shape (4, 10)

def check_projection_geometry():
    G = ORTHO_V @ ORTHO_V.T  # Gram matrix (4x4)
    cond = np.linalg.cond(ORTHO_V)
    pinv = np.linalg.pinv(ORTHO_V.T)  # shape (4, 10): theta = pinv @ delta_g
    # Test round-trip reconstruction on a random 4-axis vector + orthogonal residual
    theta_test = np.array([2.2, -1.1, 0.8, -0.5])
    dg = ORTHO_V.T @ theta_test
    theta_rec = pinv @ dg
    err = np.max(np.abs(theta_rec - theta_test))
    print("=== 4-Axis Projection Geometry Check (ORTHO_AXIS_VECTORS) ===")
    print(f"Gram diagonal (||v_k||^2): {np.round(np.diag(G), 3)}")
    print(f"Max off-diagonal |G_ij| / sqrt(G_ii G_jj): {np.max(np.abs((G - np.diag(np.diag(G))) / np.sqrt(np.outer(np.diag(G), np.diag(G))))):.4f}")
    print(f"Condition number kappa(V): {cond:.3f}, round-trip max error: {err:.2e}\n")
    assert err < 1e-12

def make_gaussian_prior(mu, sigma):
    p = np.exp(-0.5 * ((BAYES_GRID - mu) / sigma) ** 2)
    return p / np.sum(p)

FACTORY_PRIOR = make_gaussian_prior(0.0, FACTORY_SIGMA)

def simulate_session(theta_true, prior_mu, prior_sigma, x0=0.0, n_clicks=4,
                     rng=None, user_beta=2.2, user_lapse=0.10, stop_tol=0.30,
                     early_accept_prob=0.0, early_accept_tol=1.2,
                     drift_mode='hybrid'):
    prior = make_gaussian_prior(prior_mu, prior_sigma)
    if drift_mode == 'prior':
        drift_anchor = prior
    elif drift_mode == 'neutral':
        drift_anchor = FACTORY_PRIOR
    elif drift_mode == 'hybrid':
        # 50% wide personal-centered + 50% factory neutral => zero bias pull in stable regime, full rescue in shift!
        drift_anchor = 0.5 * make_gaussian_prior(prior_mu, FACTORY_SIGMA) + 0.5 * FACTORY_PRIOR
    else:
        raise ValueError(drift_mode)

    post = prior.copy()
    x = float(x0)
    clicks_to_target = 0 if abs(x - theta_true) <= 0.40 else (n_clicks + 1)
    clicks_used = 0

    if early_accept_prob > 0.0 and abs(x - theta_true) <= early_accept_tol:
        if rng.random() < early_accept_prob:
            return x, 0, prior_mu, prior_sigma**2, 0.0, 0.0, clicks_to_target

    for c in range(1, n_clicks + 1):
        # LIMITATION (Oracle Stopping): terminates clicks using ground-truth |x - theta_true| <= stop_tol;
        # serves as a well-specified upper-bound efficiency benchmark (warm-start benefits most).
        if abs(x - theta_true) <= stop_tol:
            break
        z_user = user_beta * (theta_true - x)
        p_plus = (1.0 - user_lapse) / (1.0 + np.exp(-np.clip(z_user, -30, 30))) + 0.5 * user_lapse
        direction = 1.0 if rng.random() < p_plus else -1.0

        p_mixed = (1.0 - BAYES_DRIFT) * post + BAYES_DRIFT * drift_anchor
        z = BAYES_BETA * direction * (BAYES_GRID - x)
        sig = 1.0 / (1.0 + np.exp(-np.clip(z, -30, 30)))
        like = (1.0 - BAYES_LAPSE) * sig + 0.5 * BAYES_LAPSE

        post = p_mixed * like
        post /= np.sum(post)

        next_x_raw = float(np.sum(BAYES_GRID * post))
        raw_delta = abs(next_x_raw - x)
        step = max(0.20, min(1.65, raw_delta))
        x = float(np.clip(x + direction * step, -7.5, 7.5))
        clicks_used = c

        if clicks_to_target > n_clicks and abs(x - theta_true) <= 0.40:
            clicks_to_target = c

    post_mean = float(np.sum(BAYES_GRID * post))
    post_var = float(np.sum(((BAYES_GRID - post_mean) ** 2) * post))

    if clicks_used == 0:
        like_mean, like_prec = 0.0, 0.0
    else:
        prior_prec = 1.0 / (prior_sigma ** 2)
        post_prec = 1.0 / max(post_var, 0.05)
        delta_prec = max(0.0, post_prec - prior_prec)
        # Use stable endpoint-anchored observation if cavity delta_prec is too small
        if delta_prec > 0.08:
            like_mean = (post_mean * post_prec - prior_mu * prior_prec) / delta_prec
            like_mean = float(np.clip(like_mean, -7.5, 7.5))
            like_prec = delta_prec
        else:
            like_mean, like_prec = 0.0, 0.0

    return x, clicks_used, post_mean, post_var, like_mean, like_prec, clicks_to_target


class PriorLearnerV3:
    def __init__(self, mode):
        self.mode = mode
        tau_0 = 1.0 / (FACTORY_SIGMA ** 2)
        self.mu_global = 0.0
        self.tau_global = tau_0
        self.streak_global = 0
        self.slots = {}  # slot_id -> [mu, tau, streak]

    def get_prior(self, slot_id, is_fr_calibrated):
        tau_0 = 1.0 / (FACTORY_SIGMA ** 2)
        if self.mode == 'C0_static':
            return 0.0, FACTORY_SIGMA, 0.0, 'prior'

        mu_s, tau_s, st_s = self.slots.get(slot_id, [0.0, tau_0, 0])
        # Strict per-slot isolation (no cross-slot global blending, matching shipped app/assets/index.html)
        tc = tau_s
        mc = mu_s

        if self.mode == 'C3_cycle1_warm':
            sc = float(np.clip(np.sqrt(1.0 / tc), 1.25, FACTORY_SIGMA))
            x0 = float(np.clip(0.65 * mc, -4.5, 4.5))
            return float(mc), sc, x0, 'prior'

        sigma_min = 1.30
        sc = float(np.clip(np.sqrt(1.0 / tc), sigma_min, FACTORY_SIGMA))

        if self.mode == 'C5_passive':
            return float(mc), sc, 0.0, 'hybrid'
        elif self.mode == 'C5_warm_promoted':
            # Confidence-gated warm-start: smoothly ramps kappa from 0 to 0.80 as sigma drops from 2.6 to 1.5
            # Suspended immediately if a surprise streak is active (|st_s| > 0)
            if abs(st_s) == 0 and sc < 2.6:
                conf = float(np.clip((2.6 - sc) / (2.6 - 1.5), 0.0, 1.0))
                x0 = float(np.clip(0.80 * conf * mc, -4.5, 4.5))
            else:
                x0 = 0.0
            return float(mc), sc, x0, 'hybrid'
        raise ValueError(self.mode)

    def _robust_update_slot(self, state_list, x_end, clicks_used, obs_mu, obs_prec,
                            max_session_prec=0.30, use_surprise_reset=True, signal_weight=1.0):
        tau_0 = 1.0 / (FACTORY_SIGMA ** 2)
        tau_max = 1.0 / (1.30 ** 2)
        mu_old, tau_old, streak = state_list
        sigma_old = float(np.sqrt(1.0 / max(tau_old, tau_0)))

        # Surprise detection strictly on converged endpoint x_end (requires >=2 clicks to avoid 1-click noise!)
        end_innov = x_end - mu_old
        if use_surprise_reset and clicks_used >= 2:
            if abs(end_innov) > max(1.75, 1.35 * sigma_old):
                sign_now = 1 if end_innov > 0 else -1
                streak = (streak + sign_now) if (streak * sign_now > 0) else sign_now
            elif abs(end_innov) < 1.1:
                streak = 0

        if use_surprise_reset and abs(streak) >= 2:
            # Confirmed regime shift! Melt old overconfident precision & snap to new preference
            gamma_eff = 0.20
            max_innov = 4.5
            obs_use = x_end
            w = min(max(obs_prec, 0.35) * signal_weight, max_session_prec * 1.6)
            streak = 0
        elif obs_prec <= 0.08:
            # Strict Zero-Information Invariance: non-shift session with no Fisher gain leaves (mu, tau) unchanged
            return [mu_old, tau_old, streak]
        else:
            gamma_eff = 0.88
            max_innov = 2.0
            obs_use = obs_mu
            w = min(obs_prec * signal_weight, max_session_prec)

        tau_prev_eff = gamma_eff * max(0.0, tau_old - tau_0)
        innov = float(np.clip(obs_use - mu_old, -max_innov, max_innov))
        obs_clamped = mu_old + innov
        tau_disc = tau_0 + tau_prev_eff
        denom = tau_disc + w
        mu_new = (tau_disc * mu_old + w * obs_clamped) / denom
        tau_new = min(tau_max, denom)

        return [float(np.clip(mu_new, -5.0, 5.0)), tau_new, streak]

    def update(self, slot_id, is_fr_calibrated, x_end, clicks_used, like_mean, like_prec, signal_weight=1.0):
        if self.mode == 'C0_static' or clicks_used < 2:
            return
        tau_0 = 1.0 / (FACTORY_SIGMA ** 2)
        use_reset = (self.mode != 'C3_cycle1_warm')

        cur_slot = self.slots.get(slot_id, [0.0, tau_0, 0])
        self.slots[slot_id] = self._robust_update_slot(
            cur_slot, x_end, clicks_used, like_mean, like_prec,
            max_session_prec=0.30, use_surprise_reset=use_reset, signal_weight=signal_weight
        )

        if is_fr_calibrated:
            g_state = [self.mu_global, self.tau_global, self.streak_global]
            g_new = self._robust_update_slot(
                g_state, x_end, clicks_used, like_mean, like_prec,
                max_session_prec=0.22, use_surprise_reset=use_reset, signal_weight=signal_weight
            )
            self.mu_global, self.tau_global, self.streak_global = g_new


def run_benchmark(modes, n_runs=300, n_sessions=25, seed=101):
    regimes = ['R1_stable', 'R2_cross_hp', 'R3_taste_drift', 'R4_poison_20pct', 'R5_confirm_bias', 'R6_mixed_signals']
    summary = {r: {} for r in regimes}

    for regime_name in regimes:
        results = {m: {'mae_late': [], 'clicks': []} for m in modes}
        for run in range(n_runs):
            rng = np.random.default_rng(seed + run * 1009)
            learners = {m: PriorLearnerV3(m) for m in modes}

            for s in range(n_sessions):
                is_poison = False
                early_prob = 0.0
                sig_weight = 1.0
                manual_only = False

                if regime_name == 'R1_stable':
                    theta_true = 2.8 + rng.normal(0, 0.25)
                    slot_id, is_fr = 'fr_harman_ie', True
                elif regime_name == 'R2_cross_hp':
                    if s < 12:
                        theta_true = -4.2 + rng.normal(0, 0.25)
                        slot_id, is_fr = 'uncal_iem_A', False
                    else:
                        theta_true = 1.3 + rng.normal(0, 0.25)
                        slot_id, is_fr = 'fr_harman_ie', True
                elif regime_name == 'R3_taste_drift':
                    theta_true = (3.0 if s < 15 else -1.5) + rng.normal(0, 0.25)
                    slot_id, is_fr = 'fr_harman_ie', True
                elif regime_name == 'R4_poison_20pct':
                    slot_id, is_fr = 'fr_harman_ie', True
                    if rng.random() < 0.20:
                        is_poison = True
                        theta_true = rng.choice([-6.0, 6.0])
                    else:
                        theta_true = 2.2 + rng.normal(0, 0.25)
                elif regime_name == 'R5_confirm_bias':
                    theta_true = 2.6 + rng.normal(0, 0.25)
                    slot_id, is_fr = 'fr_harman_ie', True
                    early_prob = 0.30
                elif regime_name == 'R6_mixed_signals':
                    theta_true = 2.4 + rng.normal(0, 0.25)
                    slot_id, is_fr = 'fr_harman_ie', True
                    u = rng.random()
                    if u < 0.20:
                        sig_weight = 1.4
                    elif u < 0.40:
                        manual_only = True
                        sig_weight = 0.25

                sub_seed = int(rng.integers(0, 2**31 - 1))
                for m in modes:
                    lr = learners[m]
                    mu_p, sig_p, x0, d_mode = lr.get_prior(slot_id, is_fr)
                    sub_rng = np.random.default_rng(sub_seed)
                    if manual_only:
                        obs_manual = float(np.clip(theta_true + sub_rng.normal(0, 1.5), -7.5, 7.5))
                        lr.update(slot_id, is_fr, obs_manual, 1, obs_manual, 0.20, signal_weight=sig_weight)
                        continue

                    x_fin, n_cl, pm, pv, lm, lp, c_targ = simulate_session(
                        theta_true, mu_p, sig_p, x0=x0, n_clicks=4,
                        rng=sub_rng, early_accept_prob=early_prob, drift_mode=d_mode
                    )
                    lr.update(slot_id, is_fr, x_fin, n_cl, lm, lp, signal_weight=sig_weight)

                    if not is_poison:
                        err = abs(x_fin - theta_true)
                        results[m]['clicks'].append(c_targ)
                        if (regime_name == 'R2_cross_hp' and s >= 12) or \
                           (regime_name == 'R3_taste_drift' and s >= 15) or \
                           (regime_name not in ('R2_cross_hp', 'R3_taste_drift') and s >= 8):
                            results[m]['mae_late'].append(err)

        print(f"\n=== {regime_name} ===")
        print(f"{'Mode':<18} | {'MAE_late':>8} | {'Clicks<=0.4':>11} | {'P95_err':>8}")
        print("-" * 55)
        for m in modes:
            mae_l = float(np.mean(results[m]['mae_late']))
            cl = float(np.mean(results[m]['clicks']))
            p95 = float(np.percentile(results[m]['mae_late'], 95))
            summary[regime_name][m] = (mae_l, cl, p95)
            print(f"{m:<18} | {mae_l:8.3f} | {cl:11.2f} | {p95:8.3f}")

    print("\n=== OVERALL COMPOSITE (Mean across all 6 regimes) ===")
    print(f"{'Mode':<18} | {'Avg MAE_late':>12} | {'Avg Clicks':>10} | {'Avg P95':>8}")
    print("-" * 58)
    for m in modes:
        avg_mae = np.mean([summary[r][m][0] for r in regimes])
        avg_cl = np.mean([summary[r][m][1] for r in regimes])
        avg_p95 = np.mean([summary[r][m][2] for r in regimes])
        print(f"{m:<18} | {avg_mae:12.3f} | {avg_cl:10.2f} | {avg_p95:8.3f}")
    return summary

if __name__ == '__main__':
    check_projection_geometry()
    modes = ['C0_static', 'C3_cycle1_warm', 'C5_passive', 'C5_warm_promoted']
    summary = run_benchmark(modes, n_runs=300, n_sessions=25)
    import json, os as _os
    _out_json = _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), "benchmark_results.json")
    _payload = {"regimes": {}}
    for rname, mdict in summary.items():
        _payload["regimes"][rname] = {
            m: {"mae": round(float(v[0]), 4), "clicks": round(float(v[1]), 3), "p95": round(float(v[2]), 4)}
            for m, v in mdict.items()
        }
    with open(_out_json, "w", encoding="utf-8") as _jf:
        json.dump(_payload, _jf, indent=2)
    print(f"[EXPORTED] {_out_json}")
