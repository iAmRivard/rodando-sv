export class SlidingWindowRateLimiter {
  private readonly acceptedAt: number[] = [];

  constructor(
    private readonly maximum: number,
    private readonly windowMs = 1_000,
  ) {}

  accept(now: number): boolean {
    const cutoff = now - this.windowMs;
    while (this.acceptedAt.length > 0 && this.acceptedAt[0]! <= cutoff) {
      this.acceptedAt.shift();
    }
    if (this.acceptedAt.length >= this.maximum) return false;
    this.acceptedAt.push(now);
    return true;
  }
}
