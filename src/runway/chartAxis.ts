/**
 * Amounts down the side of a money chart (rule T7): three gridlines at round
 * amounts, and the chart's top and bottom with a little room around them.
 * Everything is in cents. The lines are evenly spaced by the first round step
 * that brackets the data; the data always sits inside [mn, mx].
 */
const STEPS = [
  1000, 2000, 2500, 5000,
  10000, 20000, 25000, 50000,
  100000, 200000, 250000, 500000,
  1000000, 2000000, 2500000, 5000000,
  10000000, 20000000, 25000000, 50000000,
]

export interface MoneyAxis { lines: number[]; mn: number; mx: number }

export function moneyAxis(lo: number, hi: number): MoneyAxis {
  if (hi < lo) [lo, hi] = [hi, lo]
  for (const st of STEPS) {
    const a = Math.ceil(lo / st) * st
    if (a - lo <= st * 0.6 && a + 2 * st >= hi - st * 0.6) {
      return { lines: [a, a + st, a + 2 * st], mn: Math.min(lo, a) - st * 0.15, mx: Math.max(hi, a + 2 * st) + st * 0.1 }
    }
  }
  const st = STEPS[STEPS.length - 1]
  const a = Math.floor(lo / st) * st
  const k = Math.max(1, Math.ceil((hi - a) / st / 2))
  return { lines: [a, a + k * st, a + 2 * k * st], mn: Math.min(lo, a) - st * 0.15, mx: Math.max(hi, a + 2 * k * st) + st * 0.1 }
}

/** Where the plot starts on a 300-wide chart: room for the longest amount
 *  down the side at 9px, so "$10,000" isn't cut off. */
export const axisX0 = (labels: string[]) => Math.max(34, Math.ceil(10 + 5.8 * Math.max(0, ...labels.map(l => l.length))))
