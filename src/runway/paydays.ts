import { parseDate, formatDate, addDays } from '../engine/dates'
import type { BillPrompt } from '../engine/engine'

/** Paydays ahead that end under the floor, one per payday (8d). Pure, so it
 *  can be tested without the database. */
export interface PaydayPrompt {
  cycleStart: string
  cycleEnd: string
  payDate: string            // the payday it ends before
  closingCents: number
  prompts: BillPrompt[]      // the expenses due that cycle that make it low
}

/** One per payday, in date order, from the engine's per-expense prompts. */
export function paydayPrompts(all: BillPrompt[]): PaydayPrompt[] {
  const by = new Map<string, PaydayPrompt>()
  for (const p of all) {
    const d = by.get(p.cycleStart)
    if (d) d.prompts.push(p)
    else by.set(p.cycleStart, { cycleStart: p.cycleStart, cycleEnd: p.cycleEnd, payDate: shift(p.cycleEnd, 1), closingCents: p.closingCents, prompts: [p] })
  }
  return [...by.values()].sort((a, b) => a.cycleStart.localeCompare(b.cycleStart))
}

/** "$210 overdrawn" or "$40 under your floor". */
export const shortText = (closingCents: number, floorCents: number, money: (c: number) => string) =>
  closingCents < 0 ? `${money(-closingCents)} overdrawn` : `${money(floorCents - closingCents)} under your floor`


const shift = (d: string, n: number) => formatDate(addDays(parseDate(d), n))
