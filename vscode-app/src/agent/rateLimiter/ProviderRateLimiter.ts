// ProviderRateLimiter.ts
// Implements per‑provider rate‑limit back‑off. Currently only the "free-deepseek"
// provider uses exponential back‑off; other providers are no‑ops.

import type { RateLimitProfile } from '../AgentSettings';

export class ProviderRateLimiter {
  private readonly providerId: string;
  private readonly cfg: RateLimitProfile;
  private backoffFactor: number;

  /** Provider this limiter was built for (used when a live switch rebuilds it). */
  readonly id: string;

  constructor(providerId: string, cfg?: RateLimitProfile) {
    this.id = providerId;
    this.providerId = providerId;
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
   * If the error matches a retry‑able pattern and the provider is "free-deepseek",
   * wait for an exponentially‑increasing delay before returning.
   */
  async maybeDelay(error: unknown): Promise<void> {
    if (this.providerId !== 'free-deepseek') {
      // No back‑off for other providers – just return immediately.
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
