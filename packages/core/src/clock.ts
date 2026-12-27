/**
 * NTP-style clock offset estimation over the data channel.
 * offset = hostClock - localClock. Samples with the lowest round-trip time
 * are the most trustworthy, so we take the median offset of the best ones.
 */

/** Date.now() without its jumps: a phone that corrects its clock would otherwise move the music. */
export class SteadyClock {
  private base = Date.now() - performance.now();
  now(): number {
    return performance.now() + this.base;
  }
  /** What to add to Date.now() to get this clock. */
  get ahead(): number {
    return this.now() - Date.now();
  }
}

export interface ClockSample {
  rtt: number;
  offset: number;
}

export class ClockSync {
  private samples: ClockSample[] = [];
  constructor(private maxSamples = 20) {}

  /** t0/t2 = local send/receive time, t1 = host time when it answered. */
  addSample(t0: number, t1: number, t2: number): void {
    const rtt = t2 - t0;
    if (rtt < 0) return;
    const sample = { rtt, offset: t1 - (t0 + rtt / 2) };
    // An offset is at most half its round trip wrong. Further away than that: one of the two clocks jumped.
    if (this.samples.length && Math.abs(sample.offset - this.offset) > (rtt + this.rtt) / 2 + 20) this.samples = [];
    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) this.samples.shift();
  }

  get ready(): boolean {
    return this.samples.length > 0;
  }

  get rtt(): number {
    if (!this.samples.length) return 0;
    return Math.min(...this.samples.map((s) => s.rtt));
  }

  get offset(): number {
    if (!this.samples.length) return 0;
    const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, Math.max(1, Math.ceil(this.samples.length / 3)));
    const offs = best.map((s) => s.offset).sort((a, b) => a - b);
    const mid = Math.floor(offs.length / 2);
    return offs.length % 2 ? offs[mid]! : (offs[mid - 1]! + offs[mid]!) / 2;
  }

  /** Current time on the host's clock. */
  hostNow(localNow: number): number {
    return localNow + this.offset;
  }

  reset(): void {
    this.samples = [];
  }
}
