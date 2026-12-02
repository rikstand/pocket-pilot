import { describe, it, expect } from 'vitest'
import { moneyAxis } from './chartAxis'

const round = (c: number) => [1, 2, 2.5, 5].some(m => Number.isInteger(c / (m * 10 ** Math.floor(Math.log10(Math.abs(c) || 1)))))

describe('moneyAxis (rule T7)', () => {
  const cases: [number, number][] = [
    [0, 120000], [20000, 24000], [-37800, 250000], [10000, 940000],
    [-500000, 100], [0, 0], [100, 300], [5000, 5000], [-120000, -20000], [0, 120000000],
  ]
  for (const [lo, hi] of cases) {
    it(`brackets ${lo}..${hi} with three evenly spaced round lines`, () => {
      const a = moneyAxis(lo, hi)
      expect(a.lines).toHaveLength(3)
      expect(a.lines[1] - a.lines[0]).toBe(a.lines[2] - a.lines[1])
      expect(a.lines[1] - a.lines[0]).toBeGreaterThan(0)
      expect(round(a.lines[1] - a.lines[0])).toBe(true)
      expect(a.mn).toBeLessThanOrEqual(lo)
      expect(a.mx).toBeGreaterThanOrEqual(hi)
      for (const l of a.lines) {
        expect(l).toBeGreaterThanOrEqual(a.mn)
        expect(l).toBeLessThanOrEqual(a.mx)
        expect(Math.abs(l % (a.lines[1] - a.lines[0]))).toBe(0)
      }
    })
  }

  it('reads $0, $500, $1,000 for a fortnight from $0 to $1,200', () => {
    expect(moneyAxis(0, 120000).lines).toEqual([0, 50000, 100000])
  })
})
