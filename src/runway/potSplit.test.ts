import { describe, it, expect } from 'vitest'
import { splitPotCover } from './potSplit'

describe('money put away paying an expense', () => {
  it('pays the whole bill when it holds enough', () => expect(splitPotCover([65200], 65200)).toEqual([65200]))
  it('pays part, and the account the rest', () => expect(splitPotCover([65200], 43600)).toEqual([43600]))
  it('pays the earliest payment first', () => expect(splitPotCover([30000, 30000], 40000)).toEqual([30000, 10000]))
  it('nothing put away, nothing paid', () => expect(splitPotCover([30000], 0)).toEqual([0]))
})

// The forecast reports what money put away paid, so Cycle can list the bill
// without taking it off the runway twice (Rick's Home Insurance, 2 Dec 2026).
import { projectCycles } from '../engine/engine'
describe('the forecast says what money put away paid', () => {
  const pay = { id: 'pay', name: 'Salary', frequency: 'fortnightly' as const, anchorDate: '2026-12-10', amountCents: 474400, isPotential: false, isPrimary: true }
  const ins = { id: 'ins', name: 'Home Insurance', frequency: 'annually' as const, anchorDate: '2026-12-18', amountCents: 65200, amountVersions: [], mode: 'fixed' as const }
  const pot = { id: 'pot', name: 'Home Insurance', targetCents: 0, perCycleCents: 0, startCycleStart: '2026-11-26', savedSoFarCents: 43600, overrides: [], expenseId: 'ins' }
  const out = projectCycles({ incomeSources: [pay], expenses: [ins], savingsGoals: [pot], openingBalanceCents: 10000,
    startDate: '2026-12-10', numCycles: 1, safetyFloorCents: 10000 } as any)[0]
  it('$436 put away, $216 more this pay: the $652 bill is paid in full from it', () => {
    expect(out.savingsLines.find(l => l.goalId === 'pot')?.amountCents).toBe(21600)
    expect(out.potPaidCents.ins).toBe(65200)
    // The runway's put-away band starts from what was held before this pay (v2).
    expect(out.potHeldStartCents.pot).toBe(43600)
  })
  it('so the account pays $216 (the set-aside), not $216 and $652', () => {
    expect(out.openingBalanceCents + 474400 - out.committedClosingBalanceCents).toBe(21600)
  })
})
