/**
 * How well the camera is keeping up, worked out from packet numbers alone: the gap
 * between the lowest and highest number seen is what the screen has shown since.
 * With two codes on screen, even numbers are on the left and odd on the right.
 */
export class LinkStats {
  private readonly seen = new Set<number>();
  private first = Infinity;
  private last = -1;
  private readonly sides = [0, 0];
  repeats = 0;

  add(seq: number): void {
    if (this.seen.has(seq)) {
      this.repeats++;
      return;
    }
    this.seen.add(seq);
    this.sides[seq % 2]!++;
    this.first = Math.min(this.first, seq);
    this.last = Math.max(this.last, seq);
  }

  /** Codes the screen has shown between the first and last one read. */
  get shown(): number {
    return this.seen.size ? this.last - this.first + 1 : 0;
  }

  /** Share of the codes shown that were read at least once, from 0 to 1. */
  get caught(): number {
    return this.seen.size ? this.seen.size / (this.last - this.first + 1) : 0;
  }

  /** The same for one side: 0 is left (even numbers), 1 is right (odd numbers). */
  caughtOn(side: 0 | 1): number {
    const shown = Math.floor((this.last - side) / 2) - Math.ceil((this.first - side) / 2) + 1;
    return shown > 0 ? this.sides[side]! / shown : 0;
  }

  /** Readings per distinct code: above 1 means the camera sees each code more than once. */
  get readsPerCode(): number {
    return this.seen.size ? (this.seen.size + this.repeats) / this.seen.size : 0;
  }
}
