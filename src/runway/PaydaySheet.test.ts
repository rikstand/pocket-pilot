import { describe, it, expect } from 'vitest'
import { paydayPrompts, shortText } from './paydays'
import type { BillPrompt } from '../engine/engine'

const p = (expenseId: string, cycleStart: string, cycleEnd: string, closingCents: number): BillPrompt => ({
  expenseId, name: expenseId, dueDates: [cycleStart], billCents: 10000, cycleStart, cycleEnd,
  closingCents, shortCents: 20000 - closingCents, setAside: null, cardCanReduceCents: 0,
})

describe('8d: one row per payday, not per expense', () => {
  it('groups the expenses of one payday and orders paydays by date', () => {
    const out = paydayPrompts([
      p('Power', '2027-02-11', '2027-02-24', -21000),
      p('Car rego', '2027-01-28', '2027-02-10', 5000),
      p('Home insurance', '2027-01-28', '2027-02-10', 5000),
    ])
    expect(out.map(d => d.payDate)).toEqual(['2027-02-11', '2027-02-25'])
    expect(out[0].prompts.map(x => x.name)).toEqual(['Car rego', 'Home insurance'])
    expect(out[1].closingCents).toBe(-21000)
  })

  it('folds the payday the goals take under into the same row', () => {
    const out = paydayPrompts([p('Car rego', '2027-01-28', '2027-02-10', 5000)],
      { cycleStart: '2027-01-28', cycleEnd: '2027-02-10', closingCents: 5000 })
    expect(out).toHaveLength(1)
    expect(out[0].goals).toBe(true)
    const alone = paydayPrompts([], { cycleStart: '2027-03-11', cycleEnd: '2027-03-24', closingCents: 15000 })
    expect(alone[0]).toMatchObject({ payDate: '2027-03-25', goals: true, prompts: [] })
  })

  it('says overdrawn below $0, else how far under the floor', () => {
    const money = (c: number) => '$' + Math.round(c / 100)
    expect(shortText(-21000, 20000, money)).toBe('$210 overdrawn')
    expect(shortText(15000, 20000, money)).toBe('$50 under your floor')
  })
})
