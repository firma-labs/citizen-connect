import { createHash } from "node:crypto";

/**
 * The balanced shuffle of the blind comparison: which of two engines is
 * Reading 1 for the next letter of a group (typed or handwritten).
 *
 *   - If one engine has been Reading 1 less often in this group, it goes first.
 *     So within every group the two counts never differ by more than one, and
 *     each engine is Reading 1 exactly half the time on an even count.
 *   - On a tie, a coin decides. The coin is worked out from the seed, the
 *     group and how many letters came before, so the whole order is fixed the
 *     moment the seed is chosen (before testing starts) and can be re-derived
 *     by anyone who knows it. Nothing about the letter itself goes into it.
 *
 * `firstCounts[i]` is how often engine i has been Reading 1 in the group so
 * far. Returns the index of the engine that is Reading 1 this time. The two
 * engines must always be passed in the same order (see `engineOrder`).
 */
export function pickFirst(seed: string, group: string, firstCounts: readonly [number, number]): 0 | 1 {
  const [a, b] = firstCounts;
  if (a !== b) return a < b ? 0 : 1;
  const coin = createHash("sha256").update(`${seed}\n${group}\n${a + b}`).digest()[0] & 1;
  return coin === 0 ? 0 : 1;
}

/** The two engine names in a fixed order (alphabetical), whichever was configured first. */
export function engineOrder(a: string, b: string): [string, string] {
  return a <= b ? [a, b] : [b, a];
}

/** A coin fixed by the seed and a key (which briefing is shown first for one request). */
export function coin(seed: string, key: string): 0 | 1 {
  return (createHash("sha256").update(`${seed}\n${key}`).digest()[0] & 1) === 0 ? 0 : 1;
}
