import { useMemo, useState } from 'react'
import { reportError } from './Sheet'
import Preview from './Preview'
import { useToast } from './toastContext'
import { projectFromRows, toEngineExpenses, type ForecastResult } from '../lib/forecast'
import { heldToday } from '../lib/savings'
import { saveDraft } from '../lib/savingsSave'
import { makePlanner, perFor, savingsDip, type Draft } from '../lib/savingsPlan'
import { notifyDataChanged } from '../lib/dataEvents'
import { parseDate, formatDate, addDays } from '../engine/dates'

/**
 * A payday the savings goals' set-asides take under the floor (release 6b).
 * Folded into the payday sheet on Cycle as "Spread a goal out" (2 Dec 2026):
 * one goal given a later "saved by" date, so it sets aside less each cycle.
 */

const shift = (d: string, n: number) => formatDate(addDays(parseDate(d), n))

/** Plain goals (not money put away for an expense) that are running. */
export const plainGoals = (rows: ForecastResult) => rows.savingsGoalRows.filter((g: any) =>
  !g.expense_id && g.is_active !== false && (g.status ?? 'active') === 'active')

/** The forecast without the plain goals: what the paydays would be without them. */
export const withoutGoals = (rows: ForecastResult, floorCents: number) =>
  projectFromRows({ ...rows, savingsGoalRows: rows.savingsGoalRows.filter((g: any) => g.expense_id) }, floorCents, rows.cycles.length)

/** The first payday the goals take under the floor, or -1. */
export function goalDip(rows: ForecastResult, floorCents: number) {
  if (!plainGoals(rows).length) return -1
  return savingsDip(projectFromRows(rows, floorCents, rows.cycles.length), withoutGoals(rows, floorCents), floorCents)
}

export default function SpreadGoal({ k, rows, accountId, floorCents, money, short, busy, setBusy, onClose }: {
  k: number; rows: ForecastResult; accountId: string; floorCents: number
  money: (c: number) => string; short: (d: string) => string
  busy: boolean; setBusy: (b: boolean) => void; onClose: () => void
}) {
  const toast = useToast()
  const base = useMemo(() => projectFromRows(rows, floorCents, rows.cycles.length), [rows])
  const without = useMemo(() => withoutGoals(rows, floorCents), [rows])
  const today = formatDate(new Date())
  const engineExpenses = useMemo(() => toEngineExpenses(rows.expenseRows), [rows])
  const have = (g: any) => heldToday(g, engineExpenses, rows.savingsContributionRows, rows.savingsOverrideRows, today)
  const opts = useMemo(() => plainGoals(rows).map((g: any) => {
    const P = makePlanner(rows, g, accountId, floorCents, 0, have(g))
    if (!base.slice(0, k + 1).some((_c, j) => P.lineOf(base, j) > 0)) return null
    const d0: Draft = { per: g.per_cycle_cents, skip: false, catchUp: false, restart: null }
    const rem = P.remFrom(d0), fin = P.finishOf(base, g.per_cycle_cents)
    if (rem <= 0) return null
    for (let kD = Math.max(1, fin); kD < P.n + 26; kD++) {
      const d: Draft = { ...d0, per: perFor(rem, 1, kD) }
      const proj = P.project(d)
      if (savingsDip(proj, without, floorCents) < 0) return { g, P, d, proj, date: P.startOf(P.finishOf(proj, d.per)) }
    }
    return { g, P, d: null, proj: null, date: null }
  }).filter(Boolean) as any[], [rows])
  const [sel, setSel] = useState<string | null>(opts.find(o => o.d)?.g.id ?? null)
  const o = opts.find(x => x.g.id === sel)
  async function save() {
    if (!o?.d || busy) return
    setBusy(true)
    try {
      const r = await saveDraft(o.P, o.g, accountId, o.d, o.date)
      toast(`${o.g.name}: ${money(o.d.per)} a cycle, by ${short(o.date)}`, { undo: async () => { await r.undo(); notifyDataChanged() } })
      notifyDataChanged(); onClose()
    } catch (e: any) { reportError('That wasn’t saved.', e) }
    finally { setBusy(false) }
  }
  const span = Math.min(rows.cycles.length, Math.max(8, k + 3))
  return <>
    <div className="rw-result" style={{ padding: '10px 2px 8px' }}>{opts.some(x => x.d) ? 'A later date for one goal, so it sets aside less:' : 'No one goal fixes it on its own. Pause or lower one in Savings.'}</div>
    <div className="rw-group flush" role="radiogroup" aria-label="Goal to spread out">
      {opts.map(x => (
        <button key={x.g.id} type="button" className="rw-row" role="radio" aria-checked={sel === x.g.id} disabled={!x.d} onClick={() => setSel(x.g.id)}>
          <div className="rw-tx"><div className="rw-row-name">{x.g.name}</div>
            <div className="rw-sub">{x.d ? <>{money(x.d.per)} a cycle · by {short(x.date)}</> : 'Not enough on its own'}</div></div>
          <span className={`rw-pick${sel === x.g.id ? ' on' : ''}`} aria-hidden="true">{sel === x.g.id ? '✓' : ''}</span></button>))}
    </div>
    <Preview nowCents={base.slice(0, span).map(x => x.committedClosingBalanceCents)} newCents={(o?.proj ?? base).slice(0, span).map((x: any) => x.committedClosingBalanceCents)}
      payDates={Array.from({ length: span }, (_, i) => shift(rows.cycles[i].endDate, 1))} floorCents={floorCents} money={money} />
    <div className="rw-ctas">
      <button type="button" className="rw-cta sec" onClick={onClose}>Not now</button>
      <button type="button" className="rw-cta" disabled={!o?.d || busy} onClick={save}>{busy ? 'Saving…' : o?.d ? `Move ${o.g.name} to ${short(o.date)}` : 'Pick a goal'}</button>
    </div>
  </>
}
