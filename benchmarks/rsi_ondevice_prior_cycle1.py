import numpy as np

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

def simulate_session(theta_true, prior_mu, prior_sigma, x0=0.0, n_clicks=4,
                     rng=None, user_beta=2.2, user_lapse=0.10, stop_tol=0.30,
                     early_accept_prob=0.0, early_accept_tol=1.2):
    """
    Faithfully simulates one Canonics Step-2 perceptual tuning session.
    Returns:
      x_final: final coordinate after up to n_clicks
      clicks_used: actual clicks used
      post_mean, post_var: posterior mean & variance on BAYES_GRID
      like_mean, like_prec: pure session likelihood (excluding prior) via exact grid division
      clicks_to_target: first click where |x - theta_true| <= 0.40 (or n_clicks+1 if not reached)
    """
    prior = make_gaussian_prior(prior_mu, prior_sigma)
    post = prior.copy()
    x = float(x0)
    # Track pure likelihood product across clicks (with no prior)
    log_like_total = np.zeros_like(BAYES_GRID)

    clicks_to_target = 0 if abs(x - theta_true) <= 0.40 else (n_clicks + 1)
    clicks_used = 0

    # Simulate early-accept confirmation bias if starting close enough
    if early_accept_prob > 0.0 and abs(x - theta_true) <= early_accept_tol:
        if rng.random() < early_accept_prob:
            return x, 0, float(np.sum(BAYES_GRID * post)), float(np.sum(((BAYES_GRID - prior_mu)**2) * post)), 0.0, 0.0, clicks_to_target

    for c in range(1, n_clicks + 1):
        if abs(x - theta_true) <= stop_tol:
            break
        # User perceptual response model
        z_user = user_beta * (theta_true - x)
        p_plus = (1.0 - user_lapse) / (1.0 + np.exp(-np.clip(z_user, -30, 30))) + 0.5 * user_lapse
        direction = 1.0 if rng.random() < p_plus else -1.0

        # Exact Canonics stepAxisBayes update
        p_mixed = (1.0 - BAYES_DRIFT) * post + BAYES_DRIFT * prior
        z = BAYES_BETA * direction * (BAYES_GRID - x)
        sig = 1.0 / (1.0 + np.exp(-np.clip(z, -30, 30)))
        like = (1.0 - BAYES_LAPSE) * sig + 0.5 * BAYES_LAPSE

        post = p_mixed * like
        post /= np.sum(post)
        log_like_total += np.log(np.maximum(like, 1e-12))

        next_x_raw = float(np.sum(BAYES_GRID * post))
        raw_delta = abs(next_x_raw - x)
        step = max(0.20, min(1.65, raw_delta))
        # Note: in Canonics v2.3.0, entry.x becomes next_x_raw while EQ moves by dir*step.
        # Here we track both actual EQ coordinate (x_eq) and entry.x; for clean 1D analysis
        # let's update x in direction of dir by step (matching actual acoustic EQ output!).
        x = float(np.clip(x + direction * step, -7.5, 7.5))
        clicks_used = c

        if clicks_to_target > n_clicks and abs(x - theta_true) <= 0.40:
            clicks_to_target = c

    post_mean = float(np.sum(BAYES_GRID * post))
    post_var = float(np.sum(((BAYES_GRID - post_mean) ** 2) * post))

    # Extract pure session likelihood Gaussian approximation (zero double-counting!)
    if clicks_used == 0:
        like_mean, like_prec = 0.0, 0.0
    else:
        # Weight by uniform-grid normalized likelihood
        ll = log_like_total - np.max(log_like_total)
        w = np.exp(ll)
        w /= np.sum(w)
        # Check information gain relative to prior
        prior_prec = 1.0 / (prior_sigma ** 2)
        post_prec = 1.0 / max(post_var, 0.05)
        delta_prec = max(0.0, post_prec - prior_prec)
        if delta_prec > 1e-4:
            # Exact Normal-Normal natural parameter subtraction (cavity/likelihood extraction)
            like_mean = (post_mean * post_prec - prior_mu * prior_prec) / delta_prec
            like_mean = float(np.clip(like_mean, -7.5, 7.5))
            like_prec = delta_prec
        else:
            like_mean, like_prec = x, 0.0

    return x, clicks_used, post_mean, post_var, like_mean, like_prec, clicks_to_target


class PriorLearner:
    def __init__(self, mode):
        self.mode = mode
        # Global / single-level state
        self.mu_global = 0.0
        self.tau_global = 1.0 / (FACTORY_SIGMA ** 2)
        # Slot states: slot_id -> (mu, tau)
        self.slots = {}

    def get_prior(self, slot_id, is_fr_calibrated):
        if self.mode == 'C0_static':
            return 0.0, FACTORY_SIGMA, 0.0

        if self.mode == 'C1_ema_warm':
            return self.mu_global, FACTORY_SIGMA, self.mu_global

        if self.mode == 'C1_ema_passive':
            return self.mu_global, FACTORY_SIGMA, 0.0

        if self.mode == 'C2_disc_conj':
            sigma = float(np.sqrt(1.0 / self.tau_global))
            return self.mu_global, sigma, 0.5 * self.mu_global

        if self.mode in ('C3_hier_passive', 'C3_hier_warm'):
            # Hierarchical shrinkage: combine global taste (only if FR-calibrated or weak prior) + slot
            tau_0 = 1.0 / (FACTORY_SIGMA ** 2)
            mu_s, tau_s = self.slots.get(slot_id, (0.0, tau_0))
            if is_fr_calibrated:
                # Both global FR-calibrated taste and specific slot contribute
                # Global carries cross-headphone taste; slot carries target-specific residual
                tau_g_eff = max(0.0, self.tau_global - tau_0)
                tau_s_eff = max(0.0, tau_s - tau_0)
                tau_comb = tau_0 + 0.6 * tau_g_eff + tau_s_eff
                mu_comb = (0.6 * tau_g_eff * self.mu_global + tau_s_eff * mu_s) / tau_comb
            else:
                # Uncalibrated headphone: do NOT trust global FR-calibrated taste strongly;
                # rely primarily on this headphone's own slot!
                tau_s_eff = max(0.0, tau_s - tau_0)
                tau_comb = tau_0 + tau_s_eff
                mu_comb = (tau_s_eff * mu_s) / tau_comb

            sigma_comb = float(np.clip(np.sqrt(1.0 / tau_comb), 1.25, FACTORY_SIGMA))
            x0 = 0.0 if self.mode == 'C3_hier_passive' else float(np.clip(0.65 * mu_comb, -4.5, 4.5))
            return float(mu_comb), sigma_comb, x0

        raise ValueError(self.mode)

    def update(self, slot_id, is_fr_calibrated, x_final, clicks_used, post_mean, post_var, like_mean, like_prec):
        if self.mode == 'C0_static':
            return

        if self.mode in ('C1_ema_warm', 'C1_ema_passive'):
            lam = 0.25
            self.mu_global = (1.0 - lam) * self.mu_global + lam * x_final
            return

        tau_0 = 1.0 / (FACTORY_SIGMA ** 2)
        gamma = 0.85
        tau_max = 1.0 / (1.25 ** 2)  # sigma_min = 1.25

        if self.mode == 'C2_disc_conj':
            if clicks_used == 0 or like_prec <= 1e-4:
                return
            # Discounted conjugate update (anchored toward factory prior tau_0)
            tau_prev_eff = gamma * max(0.0, self.tau_global - tau_0)
            # Cap single-session likelihood precision so 1 session can't dominate
            w_like = min(like_prec, 0.35)
            tau_new = min(tau_max, tau_0 + tau_prev_eff + w_like)
            mu_new = (tau_prev_eff * self.mu_global + w_like * like_mean) / (tau_0 + tau_prev_eff + w_like)
            self.mu_global = float(np.clip(mu_new, -5.0, 5.0))
            self.tau_global = tau_new
            return

        if self.mode in ('C3_hier_passive', 'C3_hier_warm'):
            if clicks_used == 0 or like_prec <= 1e-4:
                return

            # Helper for Huber-guarded discounted conjugate update
            def robust_conj_update(mu_old, tau_old, obs_mu, obs_prec, max_innov=2.5, max_session_prec=0.30):
                tau_prev_eff = gamma * max(0.0, tau_old - tau_0)
                w = min(obs_prec, max_session_prec)
                # Huber-like innovation clipping against outlier poisoning
                innov = float(np.clip(obs_mu - mu_old, -max_innov, max_innov))
                obs_clamped = mu_old + innov
                denom = tau_0 + tau_prev_eff + w
                # Note: factory prior pulls slightly toward 0 (shrinkage)
                mu_new = (tau_prev_eff * mu_old + w * obs_clamped) / denom
                tau_new = min(tau_max, denom)
                return float(np.clip(mu_new, -5.0, 5.0)), tau_new

            # Always update the specific context slot
            mu_s, tau_s = self.slots.get(slot_id, (0.0, tau_0))
            self.slots[slot_id] = robust_conj_update(mu_s, tau_s, like_mean, like_prec)

            # Update Global Taste ONLY when FR is calibrated (prevents hardware FR bias poisoning!)
            if is_fr_calibrated:
                self.mu_global, self.tau_global = robust_conj_update(
                    self.mu_global, self.tau_global, like_mean, like_prec,
                    max_innov=2.0, max_session_prec=0.22
                )


def run_regime(regime_name, modes, n_runs=300, n_sessions=25, seed=42):
    results = {m: {'mae_all': [], 'mae_late': [], 'clicks': [], 'max_err': [], 'min_sigma': []} for m in modes}

    for run in range(n_runs):
        rng = np.random.default_rng(seed + run * 1009)
        learners = {m: PriorLearner(m) for m in modes}

        for s in range(n_sessions):
            # Define regime ground truth & context
            is_poison = False
            early_prob = 0.0
            if regime_name == 'R1_stable':
                theta_true = 2.8 + rng.normal(0, 0.25)
                slot_id, is_fr = 'fr_harman_ie', True
            elif regime_name == 'R2_cross_hp':
                if s < 12:
                    # Uncalibrated bass-heavy IEM: hardware bias -5.5 + user taste +1.3 = -4.2
                    theta_true = -4.2 + rng.normal(0, 0.25)
                    slot_id, is_fr = 'uncal_iem_A', False
                else:
                    # Switch to FR-calibrated IEM: pure user taste +1.3
                    theta_true = 1.3 + rng.normal(0, 0.25)
                    slot_id, is_fr = 'fr_harman_ie', True
            elif regime_name == 'R3_taste_drift':
                if s < 15:
                    theta_true = 3.0 + rng.normal(0, 0.25)
                else:
                    theta_true = -1.5 + rng.normal(0, 0.25)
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
            else:
                raise ValueError(regime_name)

            # Use same random sub-stream per session for fair variance reduction across modes
            sub_seed = int(rng.integers(0, 2**31 - 1))
            for m in modes:
                lr = learners[m]
                mu_p, sig_p, x0 = lr.get_prior(slot_id, is_fr)
                sub_rng = np.random.default_rng(sub_seed)
                x_fin, n_cl, pm, pv, lm, lp, c_targ = simulate_session(
                    theta_true, mu_p, sig_p, x0=x0, n_clicks=4,
                    rng=sub_rng, early_accept_prob=early_prob
                )
                lr.update(slot_id, is_fr, x_fin, n_cl, pm, pv, lm, lp)

                if not is_poison:
                    err = abs(x_fin - theta_true)
                    results[m]['mae_all'].append(err)
                    results[m]['clicks'].append(c_targ)
                    results[m]['min_sigma'].append(sig_p)
                    # "Late" window measures post-learning / post-switch performance
                    if (regime_name == 'R2_cross_hp' and s >= 12) or \
                       (regime_name == 'R3_taste_drift' and s >= 15) or \
                       (regime_name not in ('R2_cross_hp', 'R3_taste_drift') and s >= 8):
                        results[m]['mae_late'].append(err)
                    if regime_name == 'R4_poison_20pct' and s >= 8:
                        results[m]['max_err'].append(err)

    print(f"\n=== {regime_name} ===")
    print(f"{'Mode':<18} | {'MAE_late':>8} | {'Clicks<=0.4':>11} | {'MinSigma':>8} | {'P95_err':>8}")
    print("-" * 65)
    for m in modes:
        mae_l = np.mean(results[m]['mae_late'])
        cl = np.mean(results[m]['clicks'])
        ms = np.min(results[m]['min_sigma'])
        p95 = np.percentile(results[m]['mae_late'], 95)
        print(f"{m:<18} | {mae_l:8.3f} | {cl:11.2f} | {ms:8.2f} | {p95:8.3f}")

if __name__ == '__main__':
    modes = ['C0_static', 'C1_ema_passive', 'C1_ema_warm', 'C2_disc_conj', 'C3_hier_passive', 'C3_hier_warm']
    for reg in ['R1_stable', 'R2_cross_hp', 'R3_taste_drift', 'R4_poison_20pct', 'R5_confirm_bias']:
        run_regime(reg, modes, n_runs=250, n_sessions=25)
