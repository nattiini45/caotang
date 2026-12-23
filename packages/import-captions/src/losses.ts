/**
 * The loss tally the caption reader and the episode builder share (av-script.md §3, issue #287): one count per kind and
 * the first sample of each, so both report what the format carried or the builder changed in the same shape.
 */

/** Counts losses of each kind, keeping the first sample so the report can name it. */
export class LossTally<K extends string> {
  private readonly held = new Map<K, { count: number; sample?: string }>();

  /** Adds one loss of a kind, keeping the first sample. */
  add(kind: K, sample?: string): void {
    const held = this.held.get(kind);
    if (held === undefined) this.held.set(kind, sample === undefined ? { count: 1 } : { count: 1, sample });
    else {
      held.count += 1;
      if (held.sample === undefined && sample !== undefined) held.sample = sample;
    }
  }

  list(): { kind: K; count: number; sample?: string }[] {
    return [...this.held.entries()].map(([kind, held]) => ({ kind, count: held.count, ...(held.sample === undefined ? {} : { sample: held.sample }) }));
  }
}
