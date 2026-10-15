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

/** Generic token-budget policy — reads maxContextLength from the profile. */
export class TokenBudgetPolicy {
  constructor(private readonly profile: ProviderProfile) {}

  /** Total context window for this provider (0 = unknown/unbounded). */
  get window(): number {
    return this.profile.maxContextLength ?? 0;
  }

  /** Fraction of the window already used (0..1). Returns 0 if window unknown. */
  usedFraction(totalTokens: number): number {
    if (!this.window) return 0;
    return Math.min(1, totalTokens / this.window);
  }

  /** True when the caller should compact before the next turn. */
  shouldCompact(totalTokens: number, threshold = 0.8): boolean {
    if (!this.window) return false;
    return this.usedFraction(totalTokens) >= threshold;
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
