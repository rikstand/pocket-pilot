// potSplit.ts — how much of each payment of an expense comes from money put
// away for it, given what the forecast says the money put away paid this
// cycle. Earliest payment first. The account pays the rest (2 Dec 2026).

export function splitPotCover(amounts: number[], coveredCents: number): number[] {
  let left = Math.max(0, coveredCents)
  return amounts.map(a => { const c = Math.min(left, Math.max(0, a)); left -= c; return c })
}
