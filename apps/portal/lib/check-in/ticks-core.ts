/**
 * Phase 3: what a staff save of the check-in does to the tick boxes (pure, for the tests).
 *
 *  - A box ticked on the form and not ticked yet is ticked (by this colleague).
 *  - A box is unticked only when the form showed it ticked when it was opened and it is unticked now: a form
 *    opened before someone else ticked the box (the customer in the portal, or another colleague) leaves
 *    that tick alone.
 *  - A box the customer ticked is never unticked by a staff save.
 *
 * `after` is the boxes ticked once the save is done: the required ones are checked against it.
 */
export type TickState = { position: number; ticked: boolean; tickedByCustomer: boolean };

export function tickChanges(boxes: readonly TickState[], ticked: readonly number[], shown: readonly number[]): { tick: number[]; untick: number[]; after: Set<number> } {
  const on = new Set(ticked);
  const wasShown = new Set(shown);
  const tick: number[] = [];
  const untick: number[] = [];
  const after = new Set<number>();
  for (const b of boxes) {
    if (on.has(b.position)) {
      if (!b.ticked) tick.push(b.position);
      after.add(b.position);
    } else if (b.ticked) {
      if (!b.tickedByCustomer && wasShown.has(b.position)) untick.push(b.position);
      else after.add(b.position);
    }
  }
  return { tick, untick, after };
}
