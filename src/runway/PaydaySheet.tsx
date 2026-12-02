import { useMemo, useState } from 'react'
import Sheet, { reportError } from './Sheet'
import Preview from './Preview'
import { Segmented } from './controls'
import { useToast } from './toastContext'
import { projectFromRows, type ForecastResult } from '../lib/forecast'
import { createBillPot, deleteSavingsGoal, acceptDip, clearAcceptedDip, setCreditExtraOverride, clearCreditExtraOverride } from '../lib/repository'
import { notifyDataChanged } from '../lib/dataEvents'
import { parseDate, formatDate, addDays } from '../engine/dates'
import type { BillPrompt } from '../engine/engine'
import SpreadGoal from './SpreadGoal'
import { shortText, type PaydayPrompt } from './paydays'

const shift = (d: string, n: number) => formatDate(addDays(parseDate(d), n))

/**
 * A payday under the floor, as one row on Cycle (8d, mock pp-floor-simple.html,
 * signed off 2 Dec 2026). It replaces one row per expense in Savings: the
 * problem is the payday, so it shows on Cycle, where paydays are.
 *
 * Three ways, only the ones the engine says change something:
 *   Card pays less   that cycle's extra, by up to the shortfall
 *   Put money away   for one of that payday's expenses, when that fixes it
 *   Leave it         let the payday dip (every expense in it marked)
 *   Spread a goal out  when savings goals take it under: one goal later
 *                      (folded in from Savings, 2 Dec 2026)
 */

const causes = (d: PaydayPrompt) => {
  const ex = d.prompts.length ? `${names(d.prompts)} ${d.prompts.length > 1 ? 'are' : 'is'} due` : ''
  return d.goals ? (ex ? `${ex}, plus goal set-asides` : 'goal set-asides') : ex
}

const names = (ps: BillPrompt[]) => {
  const n = ps.map(p => p.name)
  return n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`
}

type Way = 'card' | 'away' | 'leave' | 'goal'

export default function PaydaySheet({ day: d, rows, accountId, floorCents, money, short, onClose }: {
  day: PaydayPrompt; rows: ForecastResult; accountId: string; floorCents: number
  money: (c: number) => string; short: (d: string) => string; onClose: () => void
}) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const card = rows.creditCard
  const k = rows.cycles.findIndex(c => c.startDate === d.cycleStart)
  const extraNow = rows.cycles[k]?.creditExtraCents ?? 0
  const cardLess = card ? Math.min(Math.max(0, ...d.prompts.map(p => p.cardCanReduceCents)), extraNow) : 0
  const pots = d.prompts.filter(p => p.setAside)
  const ways: { value: Way; label: string }[] = [
    ...(cardLess > 0 ? [{ value: 'card' as const, label: 'Card pays less' }] : []),
    ...(pots.length ? [{ value: 'away' as const, label: 'Put money away' }] : []),
    ...(d.goals ? [{ value: 'goal' as const, label: 'Spread a goal out' }] : []),
    // Leaving it is remembered per expense, so a payday only goals take under has no "Leave it".
    ...(d.prompts.length ? [{ value: 'leave' as const, label: 'Leave it' }] : []),
  ]
  const [w, setW] = useState<Way>(ways[0].value)
  const [potId, setPotId] = useState(pots[0]?.expenseId ?? '')
  const pot = pots.find(p => p.expenseId === potId) ?? pots[0]

  const N = Math.min(rows.cycles.length, k + 5)
  const base = useMemo(() => projectFromRows(rows, floorCents, rows.cycles.length), [rows])
  const withCard = useMemo(() => cardLess > 0 && card ? projectFromRows({ ...rows, creditOverrideRows: [
    ...(rows.creditOverrideRows ?? []).filter((o: any) => o.cycle_start !== d.cycleStart),
    { credit_account_id: card.id, account_id: accountId, cycle_start: d.cycleStart, extra_cents: extraNow - cardLess, choice: 'extra' }] }, floorCents, rows.cycles.length) : null, [rows])
  const withPot = useMemo(() => pot ? projectFromRows({ ...rows, savingsGoalRows: [...rows.savingsGoalRows, {
    id: '__pot', account_id: accountId, expense_id: pot.expenseId, name: pot.name, target_cents: 0, per_cycle_cents: 0, cycles_total: 0,
    start_cycle_start: rows.cycles[0].startDate, status: 'active', is_active: true }] }, floorCents, rows.cycles.length) : null, [rows, pot?.expenseId])
  const chosen = (w === 'card' ? withCard : w === 'away' ? withPot : null) ?? base

  const interest = (x: typeof base) => x.reduce((s, c) => s + (c.creditInterestCents ?? 0), 0)
  const clearAt = (x: typeof base) => x.findIndex(c => c.creditOpeningBalanceCents > 0 && c.creditClosingBalanceCents <= 0)
  const more = interest(chosen) - interest(base)
  const cleared = clearAt(chosen)
  const cost = w === 'leave' ? 'Nothing changes before then.'
    : card ? `${cleared >= 0 ? `Card still clears ${short(shift(chosen[cleared].endDate, 1))}` : 'Card clears later'}${more >= 1 ? ` · ${money(more)} more interest` : ''}` : ''
  const over = d.closingCents < 0

  async function go() {
    if (busy) return
    setBusy(true)
    try {
      if (w === 'card' && card) {
        const was = (rows.creditOverrideRows ?? []).find((o: any) => o.cycle_start === d.cycleStart)
        await setCreditExtraOverride(card.id, accountId, d.cycleStart, extraNow - cardLess)
        toast(`The card pays ${money(cardLess)} less that cycle`, { undo: async () => {
          was ? await setCreditExtraOverride(card.id, accountId, d.cycleStart, was.extra_cents, was.choice) : await clearCreditExtraOverride(card.id, d.cycleStart)
          notifyDataChanged() } })
      } else if (w === 'away' && pot) {
        const g = await createBillPot(accountId, { expense_id: pot.expenseId, name: pot.name, start_cycle_start: rows.cycles[0].startDate })
        toast(`Putting money away for ${pot.name}`, { undo: async () => { await deleteSavingsGoal(g.id); notifyDataChanged() } })
      } else {
        for (const p of d.prompts) await acceptDip(accountId, p.expenseId, d.cycleStart)
        toast(`Pay ${short(d.payDate)} left as it is`, { undo: async () => {
          for (const p of d.prompts) await clearAcceptedDip(p.expenseId, d.cycleStart)
          notifyDataChanged() } })
      }
      notifyDataChanged(); onClose()
    } catch (e: any) { reportError('That wasn’t saved.', e) }
    finally { setBusy(false) }
  }

  return (
    <Sheet onClose={onClose} busy={busy}>
      <div className="rw-grab" />
      <div className="rw-sh-h"><div>
        <h2 className="rw-sheet-title">Pay {short(d.payDate)}</h2>
        <div className="rw-sd">Ends {shortText(d.closingCents, floorCents, money)} · {causes(d)}</div></div>
        <button type="button" className="rw-x" aria-label="Close" onClick={onClose}>×</button></div>
      {ways.length > 1 && <Segmented value={w} onChange={setW} options={ways} small={ways.length > 3} />}
      {w === 'goal' ? <SpreadGoal k={k} rows={rows} accountId={accountId} floorCents={floorCents} money={money} short={short}
        busy={busy} setBusy={setBusy} onClose={onClose} /> : <>
      {w === 'away' && pots.length > 1 && (
        <div className="rw-chips" style={{ marginTop: 10 }}>
          {pots.map(p => <button key={p.expenseId} type="button" className={p.expenseId === pot?.expenseId ? 'on' : ''}
            aria-pressed={p.expenseId === pot?.expenseId} onClick={() => setPotId(p.expenseId)}>{p.name}</button>)}
        </div>
      )}
      {w === 'away' && <div className="rw-hint">Money put away each pay is kept for that expense and pays it when it’s due.</div>}
      <div className="rw-result" style={{ padding: '10px 2px 0' }}>
        {w === 'card' && <><b>{money(cardLess)} less</b> to the card that cycle.</>}
        {w === 'away' && pot && <><b>About {money(pot.setAside!.firstCycleCents)} a pay</b> for {pot.name}, from this pay.</>}
        {w === 'leave' && <>Pay {short(d.payDate)} ends <b className={over ? 'rw-u' : 'rw-warn'}>{shortText(d.closingCents, floorCents, money)}</b>.</>}
      </div>
      {cost && <div className="rw-sd" style={{ padding: '2px 2px 0' }}>{cost}</div>}
      <Preview nowCents={base.slice(0, N).map(c => c.committedClosingBalanceCents)} newCents={chosen.slice(0, N).map(c => c.committedClosingBalanceCents)}
        payDates={base.slice(0, N).map(c => shift(c.endDate, 1))} floorCents={floorCents} money={money} />
      <div className="rw-ctas">
        <button type="button" className="rw-cta sec" onClick={onClose}>Not now</button>
        <button type="button" className="rw-cta" disabled={busy} onClick={go}>{busy ? 'Saving…'
          : w === 'card' ? `Pay ${money(cardLess)} less` : w === 'away' ? 'Put money away' : over ? 'Leave it anyway' : 'Leave it'}</button>
      </div>
      </>}
    </Sheet>
  )
}
