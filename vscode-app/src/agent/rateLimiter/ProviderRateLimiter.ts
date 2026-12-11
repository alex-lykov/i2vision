// ProviderRateLimiter.ts
// Implements per‑provider rate‑limit back‑off. Providers whose tooling
// channel is `prompt` (models that emit tool calls as text‑JSON) use
// exponential back‑off; native‑channel providers are no‑ops. The gate is
// the profile's tooling descriptor, never a provider name.

import type { RateLimitProfile } from '../AgentSettings';
import { getProviderProfile, getToolingChannel } from '../../providers/ProviderProfile';

export class ProviderRateLimiter {
  private readonly cfg: RateLimitProfile;
  private backoffFactor: number;
  /** Whether this provider's type gets back‑off (prompt tooling channel). */
  private readonly applyBackoff: boolean;

  /** Provider this limiter was built for (used when a live switch rebuilds it). */
  readonly id: string;

  constructor(providerId: string, cfg?: RateLimitProfile) {
    this.id = providerId;
    this.applyBackoff = getToolingChannel(getProviderProfile(providerId)) === 'prompt';
    // Default values match the historic generic back‑off (delayMs = 3000, backoffStep = 0.5, maxBackoff = 3)
    this.cfg = cfg ?? {
      delayMs: 3000,
      maxCallsBeforePause: 0,
      pauseMs: 0,
      maxRetries: 2,
      backoffStep: 0.5,
      maxBackoff: 3,
    };
    this.backoffFactor = 1;
  }

  /** Called after a successful LLM call – resets the back‑off state. */
  reset(): void {
    this.backoffFactor = 1;
  }

  /**
   * If the error matches a retry‑able pattern and this provider's type
   * (prompt tooling channel) uses back‑off, wait for an
   * exponentially‑increasing delay before returning.
   */
  async maybeDelay(error: unknown): Promise<void> {
    if (!this.applyBackoff) {
      // No back‑off for native‑channel providers – just return immediately.
      return;
    }
    const msg = (error as any)?.message ?? '';
    // The same pattern used by the generic implementation.
    if (!/502|503|429|rate.limit|fetch.failed|connection.refus|connection.reset|network.error|timeout|ECONNREFUSED|ECONNRESET|EAI_AGAIN|socket.hang.up|aborted/i.test(msg)) {
      return;
    }
    const base = this.cfg.delayMs ?? 3000;
    const maxFactor = this.cfg.maxBackoff ?? 3;
    const delay = Math.min(base * this.backoffFactor, base * maxFactor);
    await new Promise((res) => setTimeout(res, delay));
    // Increase factor for next retry (capped).
    const step = this.cfg.backoffStep ?? 0.5;
    this.backoffFactor = Math.min(this.backoffFactor * (1 + step), maxFactor);
  }
}
