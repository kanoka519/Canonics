import numpy as np
import sympy as sp

# Exact Canonics v2.3.0 Bayesian 1D engine constants
BAYES_GRID = np.round(np.linspace(-7.5, 7.5, 151), 4)
BAYES_DRIFT = 0.04
BAYES_BETA = 2.2
BAYES_LAPSE = 0.10
FACTORY_SIGMA = 3.5

def make_gaussian_prior(mu, sigma):
    p = np.exp(-0.5 * ((BAYES_GRID - mu) / sigma) ** 2)
    return p / np.sum(p)

FACTORY_PRIOR = make_gaussian_prior(0.0, FACTORY_SIGMA)

# ==============================================================================
# PART 1: SymPy Analytic Verification of Update Law Invariants
# ==============================================================================
def verify_analytic_invariants():
    tau_0, gamma, w_max, tau_max = sp.symbols('tau_0 gamma w_max tau_max', positive=True)
    # Steady-state fixed point of discounted precision: tau_inf = tau_0 + gamma*(tau_inf - tau_0) + w_max
    tau_inf = sp.symbols('tau_inf', positive=True)
    sol_tau = sp.solve(sp.Eq(tau_inf, tau_0 + gamma * (tau_inf - tau_0) + w_max), tau_inf)[0]
    # Effective memory half-life in sessions: gamma^H = 0.5 => H = -ln(2)/ln(gamma)
    H_half = -sp.log(2) / sp.log(gamma)
    # Effective sample size (ESS) at steady state: 1 / (1 - gamma)
    ess_inf = 1 / (1 - gamma)

    # Substitute Canonics v2.4 candidate parameters: sigma_0=3.5, gamma=0.85, w_max=0.30, sigma_min=1.35
    subs = {tau_0: sp.Rational(1, 1) / sp.Rational(35, 10)**2, gamma: sp.Rational(85, 100), w_max: sp.Rational(30, 100)}
    tau_ss_val = float(sol_tau.subs(subs))
    sigma_ss_uncapped = float(1 / np.sqrt(tau_ss_val))
    h_val = float(H_half.subs(subs))
    ess_val = float(ess_inf.subs(subs))

    # Zero-information invariance: when w_s = 0 and gamma = 1 (or no update called on 0 clicks), mu_new == mu_old
    mu_old, tau_old, obs_mu, w_s = sp.symbols('mu_old tau_old obs_mu w_s', real=True)
    mu_update = (tau_old * mu_old + w_s * obs_mu) / (tau_old + w_s)
    zero_info_check = sp.simplify(mu_update.subs(w_s, 0) - mu_old)

    print("=== SymPy Analytic Invariant Verification ===")
    print(f"Closed-form steady-state precision tau_inf = {sol_tau}")
    print(f"With sigma_0=3.5, gamma=0.85, w_max=0.30: tau_inf={tau_ss_val:.4f}, uncapped sigma_inf={sigma_ss_uncapped:.3f} dB")
    print(f"Forgetting half-life H = {h_val:.2f} sessions, steady-state ESS = {ess_val:.2f} sessions")
    print(f"Zero-information invariance (w_s=0 => mu_new - mu_old) = {zero_info_check}")
    assert zero_info_check == 0, "Zero-information invariance failed!"
    print("All symbolic invariants PASSED.\n")


# ==============================================================================
# PART 2: Session Simulator (with Fix A: Neutral Drift Anchor option)
# ==============================================================================
def simulate_session(theta_true, prior_mu, prior_sigma, x0=0.0, n_clicks=4,
                     rng=None, user_beta=2.2, user_lapse=0.10, stop_tol=0.30,
                     early_accept_prob=0.0, early_accept_tol=1.2,
                     neutral_drift_anchor=True):
    prior = make_gaussian_prior(prior_mu, prior_sigma)
    drift_anchor = FACTORY_PRIOR if neutral_drift_anchor else prior
    post = prior.copy()
    x = float(x0)
    clicks_to_target = 0 if abs(x - theta_true) <= 0.40 else (n_clicks + 1)
    clicks_used = 0

    if early_accept_prob > 0.0 and abs(x - theta_true) <= early_accept_tol:
        if rng.random() < early_accept_prob:
            return x, 0, prior_mu, prior_sigma**2, 0.0, 0.0, clicks_to_target

    for c in range(1, n_clicks + 1):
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
        if delta_prec > 1e-4:
            like_mean = (post_mean * post_prec - prior_mu * prior_prec) / delta_prec
            like_mean = float(np.clip(like_mean, -7.5, 7.5))
            like_prec = delta_prec
        else:
            # Even if posterior widened due to surprise (neutral drift anchor kicked in!),
            # x_final itself is informative about the surprise direction!
            like_mean = x
            like_prec = 0.15

    return x, clicks_used, post_mean, post_var, like_mean, like_prec, clicks_to_target


class PriorLearnerV2:
    def __init__(self, mode):
        self.mode = mode
        tau_0 = 1.0 / (FACTORY_SIGMA ** 2)
        self.mu_global = 0.0
        self.tau_global = tau_0
        self.streak_global = 0
        # slot_id -> [mu, tau, streak]
        self.slots = {}

    def get_prior(self, slot_id, is_fr_calibrated):
        tau_0 = 1.0 / (FACTORY_SIGMA ** 2)
        if self.mode == 'C0_static':
            return 0.0, FACTORY_SIGMA, 0.0, False

        if self.mode == 'C3_cycle1_warm':
            mu_s, tau_s, _ = self.slots.get(slot_id, [0.0, tau_0, 0])
            if is_fr_calibrated:
                tg = max(0.0, self.tau_global - tau_0)
                ts = max(0.0, tau_s - tau_0)
                tc = tau_0 + 0.6 * tg + ts
                mc = (0.6 * tg * self.mu_global + ts * mu_s) / tc
            else:
                ts = max(0.0, tau_s - tau_0)
                tc = tau_0 + ts
                mc = (ts * mu_s) / tc
            sc = float(np.clip(np.sqrt(1.0 / tc), 1.25, FACTORY_SIGMA))
            x0 = float(np.clip(0.65 * mc, -4.5, 4.5))
            return float(mc), sc, x0, False

        # C4 family: Hierarchical + Neutral Drift Anchor + Consecutive-Surprise Reset
        mu_s, tau_s, st_s = self.slots.get(slot_id, [0.0, tau_0, 0])
        if is_fr_calibrated:
            tg = max(0.0, self.tau_global - tau_0)
            ts = max(0.0, tau_s - tau_0)
            tc = tau_0 + 0.6 * tg + ts
            mc = (0.6 * tg * self.mu_global + ts * mu_s) / tc
        else:
            ts = max(0.0, tau_s - tau_0)
            tc = tau_0 + ts
            mc = (ts * mu_s) / tc

        sigma_min = 1.35
        sc = float(np.clip(np.sqrt(1.0 / tc), sigma_min, FACTORY_SIGMA))

        if self.mode == 'C4_passive':
            x0 = 0.0
        elif self.mode == 'C4_warm_gated':
            # Confidence-gated warm-start: only warm-start when sigma < 2.2 AND no active surprise streak
            # Use kappa=0.85 so warm-start lands close to true taste instead of stalling at 0.9 dB error!
            if sc < 2.2 and abs(st_s) == 0:
                x0 = float(np.clip(0.85 * mc, -4.5, 4.5))
            else:
                x0 = 0.0
        else:
            raise ValueError(self.mode)
        return float(mc), sc, x0, True

    def _robust_update_slot(self, state_list, obs_mu, obs_prec, max_session_prec=0.30,
                            use_surprise_reset=True, signal_weight=1.0):
        tau_0 = 1.0 / (FACTORY_SIGMA ** 2)
        tau_max = 1.0 / (1.35 ** 2)
        mu_old, tau_old, streak = state_list
        sigma_old = float(np.sqrt(1.0 / max(tau_old, tau_0)))

        raw_innov = obs_mu - mu_old
        z_surprise = abs(raw_innov) / max(sigma_old, 1.0)

        # Update consecutive surprise streak
        if z_surprise > 1.35:
            sign_now = 1 if raw_innov > 0 else -1
            if streak * sign_now > 0:
                streak += sign_now
            else:
                streak = sign_now
        else:
            streak = 0

        if use_surprise_reset and abs(streak) >= 2:
            # Confirmed regime shift (2+ consecutive same-sign surprises)!
            # Melt old overconfident precision & relax Huber clip to adapt fast.
            gamma_eff = 0.25
            max_innov = 4.5
            w = min(obs_prec * signal_weight, max_session_prec * 1.5)
        else:
            # Normal regime or 1-session outlier (protect against R4 poisoning!)
            gamma_eff = 0.85
            max_innov = 2.0
            w = min(obs_prec * signal_weight, max_session_prec)

        tau_prev_eff = gamma_eff * max(0.0, tau_old - tau_0)
        innov = float(np.clip(raw_innov, -max_innov, max_innov))
        obs_clamped = mu_old + innov
        denom = tau_0 + tau_prev_eff + w
        # Note: shrink gently toward 0 via tau_0
        mu_new = (tau_prev_eff * mu_old + w * obs_clamped) / denom
        tau_new = min(tau_max, denom)

        # After a confirmed shift reset, decay streak back to 0 once absorbed
        if use_surprise_reset and abs(streak) >= 2:
            streak = 0

        return [float(np.clip(mu_new, -5.0, 5.0)), tau_new, streak]

    def update(self, slot_id, is_fr_calibrated, clicks_used, like_mean, like_prec, signal_weight=1.0):
        if self.mode == 'C0_static':
            return
        if clicks_used == 0 or like_prec <= 1e-4:
            return
        tau_0 = 1.0 / (FACTORY_SIGMA ** 2)
        use_reset = (self.mode != 'C3_cycle1_warm')

        cur_slot = self.slots.get(slot_id, [0.0, tau_0, 0])
        self.slots[slot_id] = self._robust_update_slot(
            cur_slot, like_mean, like_prec,
            max_session_prec=0.30, use_surprise_reset=use_reset, signal_weight=signal_weight
        )

        if is_fr_calibrated:
            g_state = [self.mu_global, self.tau_global, self.streak_global]
            g_new = self._robust_update_slot(
                g_state, like_mean, like_prec,
                max_session_prec=0.22, use_surprise_reset=use_reset, signal_weight=signal_weight
            )
            self.mu_global, self.tau_global, self.streak_global = g_new


def run_benchmark(modes, n_runs=300, n_sessions=25, seed=101):
    regimes = ['R1_stable', 'R2_cross_hp', 'R3_taste_drift', 'R4_poison_20pct', 'R5_confirm_bias', 'R6_mixed_signals']
    summary = {r: {} for r in regimes}

    for regime_name in regimes:
        results = {m: {'mae_late': [], 'clicks': [], 'p95': []} for m in modes}
        for run in range(n_runs):
            rng = np.random.default_rng(seed + run * 1009)
            learners = {m: PriorLearnerV2(m) for m in modes}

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
                    # Mix: 60% Step-2 perceptual, 20% blind A/B verified (high weight 1.4), 20% noisy manual slider (low weight 0.25)
                    theta_true = 2.4 + rng.normal(0, 0.25)
                    slot_id, is_fr = 'fr_harman_ie', True
                    u = rng.random()
                    if u < 0.20:
                        sig_weight = 1.4  # Blind A/B winner confirmed (p < 0.05)
                    elif u < 0.40:
                        manual_only = True
                        sig_weight = 0.25  # Noisy manual slider edit

                sub_seed = int(rng.integers(0, 2**31 - 1))
                for m in modes:
                    lr = learners[m]
                    mu_p, sig_p, x0, use_neutral_anchor = lr.get_prior(slot_id, is_fr)
                    sub_rng = np.random.default_rng(sub_seed)
                    if manual_only:
                        # Manual slider save has larger noise (std=1.5) and doesn't run clicks
                        obs_manual = float(np.clip(theta_true + sub_rng.normal(0, 1.5), -7.5, 7.5))
                        lr.update(slot_id, is_fr, 1, obs_manual, 0.20, signal_weight=sig_weight)
                        continue

                    x_fin, n_cl, pm, pv, lm, lp, c_targ = simulate_session(
                        theta_true, mu_p, sig_p, x0=x0, n_clicks=4,
                        rng=sub_rng, early_accept_prob=early_prob,
                        neutral_drift_anchor=use_neutral_anchor
                    )
                    lr.update(slot_id, is_fr, n_cl, lm, lp, signal_weight=sig_weight)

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

    # Compute overall composite score (average MAE_late across all 6 regimes)
    print("\n=== OVERALL COMPOSITE (Mean across all 6 regimes) ===")
    print(f"{'Mode':<18} | {'Avg MAE_late':>12} | {'Avg Clicks':>10} | {'Avg P95':>8}")
    print("-" * 58)
    for m in modes:
        avg_mae = np.mean([summary[r][m][0] for r in regimes])
        avg_cl = np.mean([summary[r][m][1] for r in regimes])
        avg_p95 = np.mean([summary[r][m][2] for r in regimes])
        print(f"{m:<18} | {avg_mae:12.3f} | {avg_cl:10.2f} | {avg_p95:8.3f}")

if __name__ == '__main__':
    verify_analytic_invariants()
    modes = ['C0_static', 'C3_cycle1_warm', 'C4_passive', 'C4_warm_gated']
    run_benchmark(modes, n_runs=300, n_sessions=25)
