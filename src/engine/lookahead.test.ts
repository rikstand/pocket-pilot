import { describe, it, expect } from 'vitest'
import { projectCycles, billPrompts } from './engine'
import { underFloor } from './floor'
import type { CycleInput, CreditAccount, Expense, IncomeSource } from './types'

// "Whatever's spare" looks ahead (feat/spare-looks-ahead, 2 Dec 2026).
// The made-up household from the signed-off mocks: paid $2,400 every second
// Thursday from 19 Nov, $1,500 of everyday costs a pay, a $200 floor, and a
// Visa on "whatever's spare". 28 Jan – 10 Feb adds Car rego, Home insurance
// and Power ($1,310), more than that fortnight has to spare.

const pay: IncomeSource = {
  id: 'pay', name: 'Salary', frequency: 'fortnightly', anchorDate: '2026-11-19',
  amountCents: 240000, isPotential: false, isPrimary: true,
}
const bill = (id: string, amountCents: number, anchorDate: string, frequency: Expense['frequency'] = 'once'): Expense =>
  ({ id, name: id, frequency, anchorDate, amountCents, amountVersions: [], mode: 'fixed' })
const everyday = bill('everyday', 150000, '2026-11-19', 'fortnightly')
const heavy = [bill('rego', 42000, '2027-02-01'), bill('insurance', 68000, '2027-02-03'), bill('power', 21000, '2027-02-08')]
const visa = (over: Partial<CreditAccount> = {}): CreditAccount => ({
  id: 'visa', name: 'Visa', aprBasisPoints: 2095, minPaymentPct: 3, minPaymentFloorCents: 2500, assumedSpendCents: 0,
  strategyExtraCents: 0, strategyCommitted: true, strategyMode: 'spare', currentBalanceCents: 640000,
  paymentFrequency: 'monthly', paymentAnchorDate: '2026-11-15', ...over,
})
const FLOOR = 20000
const input = (over: Partial<CycleInput> = {}): CycleInput => ({
  incomeSources: [pay], expenses: [everyday, ...heavy], openingBalanceCents: FLOOR,
  startDate: '2026-11-19', numCycles: 14, safetyFloorCents: FLOOR, creditAccount: visa(), ...over,
})
const at = (r: ReturnType<typeof projectCycles>, start: string) => r.find(c => c.startDate === start)!

describe('a spare plan that looks ahead', () => {
  const off = projectCycles(input())
  const on = projectCycles(input({ creditAccount: visa({ keepBack: true }) }))

  it('switched off, the heavy fortnight goes under the floor, as today', () => {
    expect(underFloor(at(off, '2027-01-28').committedClosingBalanceCents, FLOOR)).toBe(true)
    expect(off.every(c => c.creditKeptCents === 0)).toBe(true)
  })

  it('switched on, no payday goes under the floor', () => {
    for (const c of on) expect(underFloor(c.committedClosingBalanceCents, FLOOR)).toBe(false)
  })

  it('the pay before the heavy fortnight keeps back exactly what it lacked, and the card gets that much less', () => {
    const short = FLOOR - at(off, '2027-01-28').committedClosingBalanceCents
    const before = at(on, '2027-01-14')
    expect(Math.abs(before.creditKeptCents - short)).toBeLessThanOrEqual(100)
    expect(before.committedClosingBalanceCents).toBe(FLOOR + before.creditKeptCents)
    expect(at(off, '2027-01-14').creditExtraCents - before.creditExtraCents).toBe(before.creditKeptCents)
  })

  it('pays before that are untouched', () => {
    for (const s of ['2026-11-19', '2026-12-03', '2026-12-17', '2026-12-31'])
      expect(at(on, s).creditPaymentCents).toBe(at(off, s).creditPaymentCents)
  })

  it('the card still clears on the same payday, for a little more interest', () => {
    const cleared = (r: typeof on) => r.findIndex(c => c.creditOpeningBalanceCents > 0 && c.creditClosingBalanceCents <= 0)
    expect(cleared(on)).toBe(cleared(off))
    const interest = (r: typeof on) => r.reduce((s, c) => s + c.creditInterestCents, 0)
    expect(interest(on)).toBeGreaterThan(interest(off))
    expect(interest(on) - interest(off)).toBeLessThan(2000)
  })

  it('every screen sees the same card payment, however few cycles it asks for', () => {
    const soon = [bill('rego', 130000, '2026-12-08')]
    const one = projectCycles(input({ expenses: [everyday, ...soon], numCycles: 1, creditAccount: visa({ keepBack: true }) }))
    const year = projectCycles(input({ expenses: [everyday, ...soon], numCycles: 26, creditAccount: visa({ keepBack: true }) }))
    expect(one[0].creditKeptCents).toBeGreaterThan(0)
    expect(one[0].creditPaymentCents).toBe(year[0].creditPaymentCents)
  })

  it('a payday nothing earlier can fix still shows as under the floor', () => {
    const now = [bill('dentist', 100000, '2026-11-25')]
    const r = projectCycles(input({ expenses: [everyday, ...now], creditAccount: visa({ keepBack: true }) }))
    expect(underFloor(r[0].committedClosingBalanceCents, FLOOR)).toBe(true)
    expect(r.slice(1).every(c => !underFloor(c.committedClosingBalanceCents, FLOOR))).toBe(true)
  })

  it('a set extra or the minimum is never changed by the switch', () => {
    for (const mode of ['extra', 'minimum'] as const) {
      const a = projectCycles(input({ creditAccount: visa({ strategyMode: mode, strategyExtraCents: 30000 }) }))
      const b = projectCycles(input({ creditAccount: visa({ strategyMode: mode, strategyExtraCents: 30000, keepBack: true }) }))
      expect(b.map(c => c.creditPaymentCents)).toEqual(a.map(c => c.creditPaymentCents))
    }
  })

  it('a payment you confirmed is what went out, switch or not', () => {
    const paid = [{ cycleStart: '2027-01-14', amountCents: 50000 }]
    const r = projectCycles(input({ creditAccount: visa({ keepBack: true }), creditPayments: paid }))
    expect(at(r, '2027-01-14').creditPaymentCents).toBe(50000)
    expect(at(r, '2027-01-14').creditKeptCents).toBe(0)
  })

  it('only spare cycles keep back: a later switch to the minimum still gets a reachable floor', () => {
    const c = visa({ keepBack: true, planVersions: [{ effectiveFrom: '2027-01-28', mode: 'minimum', extraCents: 0 }] })
    const r = projectCycles(input({ creditAccount: c }))
    expect(at(r, '2027-01-28').creditUsesSpare).toBe(false)
    expect(underFloor(at(r, '2027-01-28').committedClosingBalanceCents, FLOOR)).toBe(false)
  })

  it('with the switch on, the heavy fortnight no longer asks you to put money away', () => {
    const asked = (r: CycleInput) => billPrompts(r).map(p => p.cycleStart)
    expect(asked(input())).toContain('2027-01-28')
    expect(asked(input({ creditAccount: visa({ keepBack: true }) }))).not.toContain('2027-01-28')
  })
})
