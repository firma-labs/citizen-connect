import assert from "node:assert/strict";
import { test } from "node:test";
import { engineOrder, pickFirst } from "@/lib/server/shuffle";

/** Play the shuffle for `n` letters of one group and count how often each engine was Reading 1. */
function play(seed: string, group: string, n: number) {
  const counts: [number, number] = [0, 0];
  const order: number[] = [];
  for (let i = 0; i < n; i++) {
    const first = pickFirst(seed, group, counts);
    counts[first]++;
    order.push(first);
  }
  return { counts, order };
}

test("shuffle: each engine is Reading 1 exactly half the time on an even count", () => {
  for (const seed of ["uat-1", "uat-2", "x"]) {
    for (const n of [2, 10, 50, 100]) {
      const { counts } = play(seed, "typed", n);
      assert.deepEqual(counts, [n / 2, n / 2], `${seed} ${n}`);
    }
  }
});

test("shuffle: the counts never differ by more than one, at any point", () => {
  const counts: [number, number] = [0, 0];
  for (let i = 0; i < 75; i++) {
    counts[pickFirst("uat-1", "handwritten", counts)]++;
    assert.ok(Math.abs(counts[0] - counts[1]) <= 1);
  }
});

test("shuffle: fixed by the seed, and different seeds give different orders", () => {
  assert.deepEqual(play("uat-1", "typed", 40).order, play("uat-1", "typed", 40).order);
  assert.notDeepEqual(play("uat-1", "typed", 40).order, play("uat-2", "typed", 40).order);
  assert.notDeepEqual(play("uat-1", "typed", 40).order, play("uat-1", "handwritten", 40).order);
});

test("shuffle: not simply alternating (the first of each pair is a coin toss)", () => {
  const { order } = play("uat-1", "typed", 60);
  const firsts = order.filter((_, i) => i % 2 === 0);
  assert.ok(firsts.includes(0) && firsts.includes(1));
});

test("shuffle: catches up after a letter is removed", () => {
  // Engine 0 was Reading 1 three times, engine 1 once (two of its letters were deleted): engine 1 goes first until level.
  assert.equal(pickFirst("s", "typed", [3, 1]), 1);
  assert.equal(pickFirst("s", "typed", [3, 2]), 1);
});

test("shuffle: engine names are put in one fixed order", () => {
  assert.deepEqual(engineOrder("sarvam:option-a", "anthropic:claude-opus-5"), ["anthropic:claude-opus-5", "sarvam:option-a"]);
  assert.deepEqual(engineOrder("anthropic:claude-opus-5", "sarvam:option-a"), ["anthropic:claude-opus-5", "sarvam:option-a"]);
});
