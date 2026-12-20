/**
 * Layer C — Generic Policies.
 *
 * These read ONLY Layer-B data (ProviderProfile). They NEVER branch on a
 * provider *name*. A free provider (pricing === null) simply makes the
 * CostCapPolicy self-disable; the turn/loop guards in Layer A stay on.
 *
 * Cost != compute: free money != free time.
 */

import { ProviderProfile } from '../../providers/ProviderProfile';

export interface UsageSample {
  promptTokens: number;
  completionTokens: number;
}

/** Fallback context window when the profile ships a missing/invalid value. */
const FALLBACK_WINDOW = 64_000;
/** Fallback output reservation when modelDefaults.maxTokens is invalid. */
const FALLBACK_OUTPUT_RESERVE = 8_000;
/** Default compaction threshold when the session policy omits one. */
const DEFAULT_COMPACTION_THRESHOLD = 0.8;

/**
 * Generic token-budget policy — reads maxContextLength and modelDefaults from
 * the profile. The output reservation is subtracted from the raw window so a
 * response can never eat into the input budget. An invalid window falls back
 * to a finite default instead of silently disabling compaction.
 */
export class TokenBudgetPolicy {
  constructor(private readonly profile: ProviderProfile) {}

  /** Raw context window for this provider, with a finite-positive guard. */
  get window(): number {
    const raw = this.profile.maxContextLength;
    if (Number.isFinite(raw) && raw > 0) return raw;
    // eslint-disable-next-line no-console
    console.warn('budget.fallback_window_used', { provider: this.profile.id, raw });
    return FALLBACK_WINDOW;
  }

  /** Tokens reserved for the model output on each turn. */
  get outputReserve(): number {
    const maxTokens = this.profile.modelDefaults?.maxTokens;
    if (Number.isFinite(maxTokens) && (maxTokens as number) > 0) return maxTokens as number;
    return FALLBACK_OUTPUT_RESERVE;
  }

  /** Usable input budget = window − output reservation. */
  get effectiveInputWindow(): number {
    return Math.max(1, this.window - this.outputReserve);
  }

  /** Fraction of the usable input window already used (0..1). */
  usedFraction(totalTokens: number): number {
    return Math.min(1, totalTokens / this.effectiveInputWindow);
  }

  /** True when the caller should compact before the next turn. */
  shouldCompact(
    totalTokens: number,
    threshold: number = this.profile.sessionPolicy?.compactionThreshold ?? DEFAULT_COMPACTION_THRESHOLD,
  ): boolean {
    return this.usedFraction(totalTokens) >= threshold;
  }
}

/**
 * Sliding-window request-rate guard. Prevents HTTP 429s from providers with a
 * hard RPM ceiling (e.g. free proxies). Not a token policy: a 64k token
 * budget cannot prevent 30-RPM throttling. Default 30 RPM reflects the
 * official free tier reduced from 60 to 30 in Mar 2026.
 */
export class RateLimitPolicy {
  private readonly timestamps: number[] = [];

  constructor(
    private readonly requestsPerMinute: number = 30,
    private readonly windowMs: number = 60_000,
  ) {}

  /** Drop timestamps older than the rolling window. */
  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    while (this.timestamps.length > 0 && this.timestamps[0] <= cutoff) {
      this.timestamps.shift();
    }
  }

  /** True when a request may be issued now (and records it if allowed). */
  allowRequest(now: number = Date.now()): boolean {
    this.prune(now);
    if (this.timestamps.length >= this.requestsPerMinute) return false;
    this.timestamps.push(now);
    return true;
  }

  /** Milliseconds until the next request is allowed (0 = allowed now). */
  msUntilAllowed(now: number = Date.now()): number {
    this.prune(now);
    if (this.timestamps.length < this.requestsPerMinute) return 0;
    return Math.max(0, this.timestamps[0] + this.windowMs - now);
  }
}

/** Generic cost-cap policy — self-disables for free providers. */
export class CostCapPolicy {
  constructor(
    private readonly budgetUsd: number,
    private readonly profile: ProviderProfile,
  ) {}

  /** True when the provider is free (no pricing) — cost accounting is a no-op. */
  get isFree(): boolean {
    return this.profile.pricing === null || this.profile.pricing === undefined;
  }

  /** Estimate USD spent for a usage sample. 0 for free providers. */
  estimateCost(usage: UsageSample): number {
    const p = this.profile.pricing;
    if (!p) return 0;
    return (usage.promptTokens / 1000) * p.inputPer1k
         + (usage.completionTokens / 1000) * p.outputPer1k;
  }

  /** True when spend has reached the budget. Always false for free providers. */
  shouldHalt(spentUsd: number): boolean {
    if (this.isFree) return false; // free -> auto no-op
    return spentUsd >= this.budgetUsd;
  }
}
