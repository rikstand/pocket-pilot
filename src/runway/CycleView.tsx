import { useEffect, useRef, useState, type ReactNode } from 'react'
import { parseDate, addDays, formatDate } from '../engine/dates'
import type { Runway } from './runwaySeries'
import { underFloor, overdrawn } from '../engine/floor'
import { useDock } from './useDock'
import { dateLocale, weekdayDay } from '../lib/dateFormat'
import { Term, termWords } from './Terms'
import { moneyAxis, axisX0 } from './chartAxis'

/**
 * The Cycle screen in the new look (Journey 8): Hero E, the runway, and one
 * list ordered around today. It only draws: every number arrives from the
 * Dashboard, and every tap calls back into it, so the sheets behind each row
 * are today's sheets until their own journeys replace them.
 */

export type Mark = 'fixed' | 'estimate' | 'income' | 'savings' | 'credit' | 'bnpl'

export interface DayItem {
  key: string
  date: string
  name: string
  mark: Mark
  amountCents: number          // positive; isIn says which way
  fromPotCents?: number        // the part money put away pays (out only)
  isIn?: boolean
  estimate?: boolean           // shown with ~ until confirmed
  sub: string
  needs?: boolean              // date passed and still open
  needsText?: string           // "not confirmed", "not set aside"
  action?: { label: string; run: () => void }
  donePill?: string
  onOpen?: () => void
  payday?: boolean             // the pay that starts the next cycle
  progress?: number            // 0–1, a thin bar under the row (the card paid down)
  pill?: string                // an ink pill by the name: "This cycle only"
}

/** What actually leaves the account for a row: money put away pays the rest. */
export const outOfAccount = (i: DayItem) => i.amountCents - (i.fromPotCents ?? 0)

export interface BudgetRow {
  id: string
  name: string
  spentCents: number
  plannedCents: number
  onOpen: () => void
  onPlus?: () => void
  plusOpen?: boolean
  flag?: 'over' | 'under' | null    // usually off (budget nudge)
  history?: ('o' | 'u')[]           // last closed cycles, over or under (By type squares)
  quickAdd?: ReactNode
}

interface Props {
  start: string
  end: string
  today: string
  payDate: string
  payName: string
  floorCents: number
  closingCents: number
  // The card plan takes whatever's spare (8c-2): the extra this cycle, the day
  // it goes, and any part held back for a later payday.
  cardLine: { cents: number; name: string; date?: string; keptCents?: number; keptFor?: string | null } | null
  // Paydays ahead that end under the floor (8d): one row each under Needs you.
  paydays?: { key: string; payDate: string; warn: string; onOpen: () => void }[]
  // Money put away for expenses, one series per expense: the cycle's start,
  // then the end of each day (v2, signed off 2 Dec 2026).
  potBand?: { name: string; cents: number[] }[] | null
  runway: Runway
  items: DayItem[]
  budgets: BudgetRow[]
  showClose: boolean
  ended: boolean
  // Cycles that ended without being closed (Journey 10). Takes the close banner's place.
  catchUp?: { count: number; from: string; to: string; onOpen: () => void }
  closePaused?: number         // cycles not closed, when the saved cycles are out of order and catching up can't run
  onClose: () => void
  onForecast: () => void
  onPast?: () => void            // ‹ to closed cycles (Journey 10), when there are any
  // A future cycle opened from Forecast (Journey 6): ‹ › step between cycles,
  // and a way back to the Forecast page.
  forecastNav?: { onPrev?: () => void; onNext?: () => void; onBack: () => void; backLabel?: string }
  onNext?: () => void            // › to the next cycle (fix 24 Nov 2026); without it, › opens Forecast
  onAddToCycle: () => void
  byType: ReactNode
  money: (cents: number) => string
}

const day = (d: string, month = false) => month
  ? parseDate(d).toLocaleDateString(dateLocale(), { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')
  : weekdayDay(parseDate(d))
const nextDay = (d: string) => formatDate(addDays(parseDate(d), 1))
const short = (d: string) => parseDate(d).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' })
const LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

/* ── type marks: 9px shapes, never icons ── */
function MarkShape({ mark }: { mark: Mark }) {
  const box = { className: 'rw-mark', viewBox: '0 0 10 10', 'aria-hidden': true }
  switch (mark) {
    case 'fixed':    return <svg {...box}><circle cx="5" cy="5" r="4" fill="var(--rw-muted)" /></svg>
    case 'estimate': return <svg {...box}><circle cx="5" cy="5" r="3.6" fill="none" stroke="var(--rw-muted)" strokeWidth="1.4" strokeDasharray="2 1.6" /></svg>
    case 'income':   return <svg {...box}><path d="M5 1v8M1.5 4.5L5 1l3.5 3.5" fill="none" stroke="var(--rw-good)" strokeWidth="1.6" /></svg>
    case 'savings':  return <svg {...box}><path d="M5 1L9 5L5 9L1 5Z" fill="var(--rw-line)" /></svg>
    case 'credit':   return <svg {...box}><rect x="1" y="1" width="8" height="8" rx="1.6" fill="var(--rw-credit)" /></svg>
    case 'bnpl':     return <svg {...box}><circle cx="5" cy="5" r="3.8" fill="none" stroke="var(--rw-bnpl)" strokeWidth="1.4" /><path d="M5 1.2A3.8 3.8 0 0 1 5 8.8Z" fill="var(--rw-bnpl)" /></svg>
  }
}

/** One block per day of the cycle (J1): days gone ink, today mint, days to come faint.
 *  Decoration only; "day 6 of 14" beside it says the same in words. */
export function DayStrip({ n, today }: { n: number; today: number }) {
  return <div className="rw-dstrip" aria-hidden="true">
    {Array.from({ length: n }, (_, i) => <i key={i} className={i < today ? 'gone' : i === today ? 'now' : ''} />)}
  </div>
}

export default function CycleView(p: Props) {
  const [tab, setTab] = useState<'day' | 'type'>('day')
  const [earlyOpen, setEarlyOpen] = useState(false)
  const [allBudgets, setAllBudgets] = useState(false)
  const [flash, setFlash] = useState<string | null>(null)
  const { runway, today, money } = p

  const n = runway.days.length
  const todayIdx = runway.days.indexOf(today)            // -1 once the cycle has ended
  const tomorrow = nextDay(today)
  const balanceAfter = (date: string) => {
    const i = runway.days.indexOf(date)
    return i >= 0 ? runway.balances[i] : p.closingCents
  }

  /* ── hero E ── */
  const spare = p.closingCents - p.floorCents
  const level = overdrawn(p.closingCents) ? 'under' : underFloor(p.closingCents, p.floorCents) ? 'near' : 'ok'
  // At the floor by cents shows as $0 spare, not −$0 (25 Nov 2026).
  const heroValue = level === 'under' ? p.closingCents : level === 'ok' ? Math.max(0, spare) : spare
  // What a tapped word says, in this cycle's own figures (UX fix 18).
  const figs = { money: p.money, floorCents: p.floorCents, spareCents: p.closingCents - p.floorCents, leftCents: p.closingCents,
    payDate: p.payDate, spareCard: !!p.cardLine }
  const heroWords = level === 'under' ? 'overdrawn before pay' : level === 'near' ? 'into your floor before pay' : 'spare before pay'
  // On "whatever's spare" the hero leads with what goes to the card (signed
  // off 1 Dec 2026). A payday under the floor still leads with the warning.
  const cardLed = !!p.cardLine && level === 'ok'
  const kept = p.cardLine?.keptCents ?? 0

  /* ── the list, ordered around today ── */
  const payRow: DayItem | null = p.payDate ? {
    key: 'payday', date: p.payDate, name: p.payName, mark: 'income', amountCents: 0, isIn: true,
    sub: 'Payday · starts the next cycle', payday: true,
  } : null
  const needs = p.items.filter(i => i.needs)
  const rest = p.items.filter(i => !i.needs)
  const inCycle = todayIdx >= 0
  // Today and Tomorrow are groups of this cycle only. Viewing a later cycle on
  // the last day of this one, its first day is "tomorrow": those rows went
  // into a group that isn't drawn there and vanished — the payday, a set-aside
  // and everything else on that day (found 25 Nov 2026). Outside this cycle
  // every later row is Coming up.
  const todays = inCycle ? rest.filter(i => i.date === today) : []
  const tomorrows = inCycle ? rest.filter(i => i.date === tomorrow) : []
  const coming = rest.filter(i => inCycle ? i.date > tomorrow : i.date >= today)
  const earlier = rest.filter(i => i.date < today)
  if (payRow) (inCycle && payRow.date === tomorrow ? tomorrows : coming).push(payRow)
  const nextUp = p.items.filter(i => i.date > today).sort((a, b) => a.date.localeCompare(b.date))[0] ?? payRow

  const earlierIn = earlier.filter(i => i.isIn).reduce((s, i) => s + i.amountCents, 0)
  const earlierOut = earlier.filter(i => !i.isIn).reduce((s, i) => s + outOfAccount(i), 0)

  const dock = useDock(p.start)

  // A tap on a runway dot opens Earlier if needed and brings its row into view.
  function jump(date: string) {
    setTab('day')
    const target = p.items.find(i => i.date === date)
    if (!target) return
    if (!target.needs && target.date < today) setEarlyOpen(true)
    setFlash(target.key)
  }
  useEffect(() => {
    if (!flash) return
    const el = document.getElementById('rw-it-' + flash)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const t = window.setTimeout(() => setFlash(null), 1200)
    return () => window.clearTimeout(t)
  }, [flash, earlyOpen])

  function row(i: DayItem, mode: 'needs' | 'today' | 'up' | 'earlier') {
    const sub = mode === 'needs'
      ? <span className="rw-warn">{day(i.date)} · {i.needsText}</span>
      : mode === 'today' ? i.sub : `${day(i.date)} · ${i.sub}`
    const showAction = mode !== 'up' && i.date <= today
    const right = showAction && i.action
      ? <button type="button" className="rw-mini sec" aria-label={`${i.action.label} · ${i.name}`} onClick={() => i.action!.run()}>{i.action.label}</button>
      : showAction && i.donePill && mode === 'earlier'
        ? <span className="rw-pill good">{i.donePill}</span>
        : (
          <div className={`rw-am${i.isIn ? ' in' : ''}`}>
            {i.payday ? '' : <>{i.isIn ? '+' : ''}{i.estimate ? '~' : ''}{money(i.amountCents)}</>}
            {mode === 'up' && <small>{i.payday ? `${money(p.closingCents)} before` : `leaves ${money(balanceAfter(i.date))}`}</small>}
          </div>
        )
    const isAction = showAction && !!i.action
    const body = <>
      <MarkShape mark={i.mark} />
      <div className="rw-tx">
        <div className="rw-row-name">{i.name}{i.pill && <span className="rw-pill ink">{i.pill}</span>}</div>
        <div className="rw-sub">{sub}</div>
        {i.progress != null && <div className="rw-pb-row"><i style={{ width: Math.round(Math.min(1, Math.max(0, i.progress)) * 100) + '%' }} /></div>}
      </div>
      {!isAction && right}
    </>
    // The row opens its sheet; Set aside or Confirm sits beside it as its
    // own button, never inside it (UX review K4).
    return (
      <div key={i.key} id={'rw-it-' + i.key}
        className={`rw-row${mode === 'needs' ? ' needs' : ''}${mode === 'earlier' ? ' done' : ''}${flash === i.key ? ' flash' : ''}${i.onOpen ? '' : ' static'}`}>
        {i.onOpen ? <button type="button" className="rw-row-main" onClick={i.onOpen}>{body}</button> : body}
        {isAction && right}
      </div>
    )
  }

  const daysLeft = inCycle ? n - 1 - todayIdx : 0
  const budgetSpent = p.budgets.reduce((s, b) => s + b.spentCents, 0)
  const budgetPlanned = p.budgets.reduce((s, b) => s + b.plannedCents, 0)
  const future = n > 0 && runway.days[0] > today      // a forecast cycle, opened from Forecast
  const pace = inCycle ? (todayIdx + 1) / n : future ? 0 : 1
  const shownBudgets = allBudgets ? p.budgets : p.budgets.slice(0, 3)

  return (
    <div className="rw-page" ref={dock.ref} onScroll={dock.onScroll}>
      {/* ── which cycle: floats at the top while the page scrolls ── */}
      {p.forecastNav ? <>
      <div className={`rw-dock${dock.stuck ? ' stuck' : ''}`}><div className="rw-cnav">
        <button type="button" className="rw-cnav-b" aria-label="Earlier cycle" disabled={!p.forecastNav.onPrev} onClick={p.forecastNav.onPrev}>‹</button>
        <div className="rw-cnav-t">
          <h1>{day(p.start)} – {day(p.end, true)}</h1>
          <span>{inCycle ? `This cycle · day ${todayIdx + 1} of ${n} · ` : 'Forecast · '}{p.payName} {day(p.payDate)}</span>
        </div>
        <button type="button" className="rw-cnav-b" aria-label="Later cycle" disabled={!p.forecastNav.onNext} onClick={p.forecastNav.onNext}>›</button>
      </div><DayStrip n={n} today={inCycle ? todayIdx : future ? -1 : n} /></div>
      <div style={{ textAlign: 'center' }}>
        <button type="button" className="rw-today" onClick={p.forecastNav.onBack}>{p.forecastNav.backLabel ?? 'Back to Forecast'}</button>
      </div>
      </> : <div className={`rw-dock${dock.stuck ? ' stuck' : ''}`}><div className="rw-cnav">
        {p.onPast
          ? <button type="button" className="rw-cnav-b" aria-label="Earlier cycles" onClick={p.onPast}>‹</button>
          : <span className="rw-cnav-gap" />}
        <div className="rw-cnav-t">
          <h1>{day(p.start)} – {day(p.end, true)}</h1>
          <span>{inCycle ? `day ${todayIdx + 1} of ${n} · ` : future ? `starts ${day(p.start)} · ` : 'ended · '}{p.payName} {day(p.payDate)}</span>
        </div>
        <button type="button" className="rw-cnav-b" aria-label={p.onNext ? 'Next cycle' : 'Next cycles (Forecast)'} onClick={p.onNext ?? p.onForecast}>›</button>
      </div><DayStrip n={n} today={inCycle ? todayIdx : future ? -1 : n} /></div>}

      {/* ── hero E ── */}
      <div className="rw-hero-card">
        {cardLed ? <>
          <div className="rw-hero-v cred">{money(p.cardLine!.cents)}</div>
          <div className="rw-hero-k">extra to {p.cardLine!.name} this cycle · {day(p.payDate)}</div>
          {kept >= 100
            ? <div className="rw-hero-card-line">{money(kept)} kept for {p.cardLine!.keptFor ? `pay ${short(p.cardLine!.keptFor)}` : 'a later pay'}</div>
            : p.cardLine!.cents <= 0 && <div className="rw-hero-card-line">Nothing spare this cycle</div>}
        </> : <>
          <div className={`rw-hero-v ${level}`}>{money(heroValue)}</div>
          <div className="rw-hero-k">{termWords(heroWords, figs)} · {day(p.payDate)}</div>
          {p.cardLine && p.cardLine.cents > 0 && (
            <div className="rw-hero-card-line">{money(p.cardLine.cents)} extra to {p.cardLine.name} this cycle</div>
          )}
        </>}
        <div className="rw-hero-sub"><span><Term k="left" f={figs}>Before pay</Term> {day(p.payDate)} · <Term k="floor" f={figs}>floor</Term> {money(p.floorCents)}</span><b>{money(p.closingCents)}</b></div>
      </div>

      {p.catchUp ? (
        <div className="rw-ban warn">
          <span className="rw-ban-i">!</span>
          <span className="rw-ban-tx"><b>{p.catchUp.count === 1 ? '1 cycle wasn\u2019t closed' : `${p.catchUp.count} cycles weren\u2019t closed`}</b>
            <small>{short(p.catchUp.from)} – {short(p.catchUp.to)}</small></span>
          <button type="button" onClick={p.catchUp.onOpen}>Catch up</button>
        </div>
      ) : p.closePaused ? (
        <div className="rw-ban warn">
          <span className="rw-ban-i">!</span>
          <span className="rw-ban-tx"><b>{p.closePaused === 1 ? '1 cycle wasn\u2019t closed' : `${p.closePaused} cycles weren\u2019t closed`}</b>
            <small>A later one is already saved, so closing is paused.</small></span>
        </div>
      ) : p.showClose && (
        <div className="rw-ban">
          <span className="rw-ban-i">✓</span>
          <span className="rw-ban-tx"><b>{p.ended ? 'This cycle has ended' : 'Last day of this cycle'}</b>
            <small>{p.payName} due {day(p.payDate)}</small></span>
          <button type="button" onClick={p.onClose}>Close</button>
        </div>
      )}

      {/* ── the runway ── */}
      <div className="rw-runway">
        <RunwayChart runway={runway} todayIdx={todayIdx} ended={p.ended} floorCents={p.floorCents} items={p.items}
          band={p.cardLine && p.cardLine.cents > 0 && p.cardLine.date ? { date: p.cardLine.date, cents: p.cardLine.cents, name: p.cardLine.name } : null}
          potBand={p.potBand ?? null} money={money} onDot={jump} />
      </div>

      <div className="rw-seg">
        <button type="button" className={tab === 'day' ? 'on' : ''} onClick={() => setTab('day')}>By day</button>
        <button type="button" className={tab === 'type' ? 'on' : ''} onClick={() => setTab('type')}>By type</button>
      </div>

      {tab === 'type' ? <div className="rw-bytype">{p.byType}</div> : (
        <>
          {needs.length + (p.paydays?.length ?? 0) > 0 && (
            <>
              <div role="heading" aria-level={2} className="rw-dl needs">Needs you<b>{needs.length + (p.paydays?.length ?? 0)}</b><span>{p.paydays?.length ? 'coming up' : 'this cycle'}</span></div>
              <div className="rw-group">
                {needs.map(i => row(i, 'needs'))}
                {p.paydays?.map(d => (
                  // The row's own button, and Options beside it, never inside it.
                  <div key={d.key} className="rw-row needs">
                    <button type="button" className="rw-row-main" onClick={d.onOpen}>
                      <div className="rw-tx"><div className="rw-row-name">Pay {short(d.payDate)}</div>
                        <div className="rw-sub"><span className="rw-warn">Ends {d.warn}</span></div></div>
                    </button>
                    <button type="button" className="rw-mini sec" aria-label={`Options · pay ${short(d.payDate)}`} onClick={d.onOpen}>Options</button>
                  </div>
                ))}
              </div>
            </>
          )}

          {inCycle && (
            <>
              <div role="heading" aria-level={2} className="rw-dl today">Today · {day(today)}<span>leaves {money(balanceAfter(today))}</span></div>
              <div className="rw-group">
                {todays.length ? todays.map(i => row(i, 'today')) : (
                  <div className="rw-row static"><div className="rw-tx"><div className="rw-sub">
                    Nothing due today{nextUp ? <> · next <b className="rw-ink">{nextUp.name}</b> {day(nextUp.date)}</> : null}
                  </div></div></div>
                )}
              </div>
            </>
          )}

          {inCycle && tomorrows.length > 0 && (
            <>
              <div role="heading" aria-level={2} className="rw-dl">Tomorrow · {day(tomorrow)}<span>{tomorrow > p.end ? `${money(p.closingCents)} before pay` : `leaves ${money(balanceAfter(tomorrow))}`}</span></div>
              <div className="rw-group">{tomorrows.map(i => row(i, 'today'))}</div>
            </>
          )}

          {p.budgets.length > 0 && (
            <>
              <div role="heading" aria-level={2} className="rw-dl"><span className="rw-dl-k">Budgets</span>
                <span>{money(budgetSpent)} of {money(budgetPlanned)} · {future ? `${n} days` : daysLeft ? `${daysLeft} day${daysLeft > 1 ? 's' : ''} left` : 'last day'}</span></div>
              <div className="rw-group">
                {shownBudgets.map(b => {
                  const pct = b.plannedCents > 0 ? b.spentCents / b.plannedCents : 0
                  return (
                    <div key={b.id}>
                      <div className="rw-row">
                        <button type="button" className="rw-row-main" onClick={b.onOpen}>
                        <div className="rw-tx">
                          <div className="rw-row-name">{b.name}{b.flag && (
                            <span className={`rw-bdg ${b.flag}`} role="img" aria-label={`Usually ${b.flag} budget`}>{b.flag === 'under' ? '↓' : '↑'}</span>
                          )}</div>
                          <div className="rw-pb" aria-hidden="true">
                            <i className={pct > pace + 0.1 ? 'ahead' : ''} style={{ width: Math.min(100, pct * 100) + '%' }} />
                            <b style={{ left: pace * 100 + '%' }} />
                          </div>
                        </div>
                        <div className="rw-am">{money(b.spentCents)}<small>of {money(b.plannedCents)}</small></div>
                        </button>
                        {b.onPlus && (
                          <button type="button" className={`rw-plus${b.plusOpen ? ' on' : ''}`} aria-label={`Log spend · ${b.name}`}
                            onClick={() => b.onPlus!()}>{b.plusOpen ? '×' : '+'}</button>
                        )}
                      </div>
                      {b.plusOpen && b.quickAdd}
                    </div>
                  )
                })}
                {p.budgets.length > 3 && (
                  <button type="button" className="rw-row" onClick={() => setAllBudgets(a => !a)}>
                    <div className="rw-tx"><div className="rw-sub">{allBudgets ? 'Show fewer' : `${p.budgets.length - 3} more budget${p.budgets.length - 3 > 1 ? 's' : ''}`}</div></div>
                    <span className={`rw-chev${allBudgets ? ' open' : ''}`}>›</span>
                  </button>
                )}
              </div>
            </>
          )}

          {coming.length > 0 && (
            <>
              <div role="heading" aria-level={2} className="rw-dl">Coming up<span>{coming.length} item{coming.length > 1 ? 's' : ''}</span></div>
              <div className="rw-group">{coming.map(i => row(i, 'up'))}</div>
            </>
          )}

          {earlier.length > 0 && (
            <>
              <div role="heading" aria-level={2} className="rw-dl" style={{ paddingTop: 16 }}>Earlier this cycle<span>{earlier.length} item{earlier.length > 1 ? 's' : ''}</span></div>
              <div className="rw-group">
                <button type="button" className="rw-row" onClick={() => setEarlyOpen(o => !o)}>
                  <div className="rw-tx">
                    <div className="rw-row-name">{earlyOpen ? 'Hide' : 'Show'} earlier items</div>
                    <div className="rw-sub">{earlierIn ? `+${money(earlierIn)} in · ` : ''}{money(earlierOut)} out</div>
                  </div>
                  <span className={`rw-chev${earlyOpen ? ' open' : ''}`}>›</span>
                </button>
                {earlyOpen && earlier.map(i => row(i, 'earlier'))}
              </div>
            </>
          )}

          <div className="rw-group" style={{ marginTop: 16 }}>
            <button type="button" className="rw-row" onClick={p.onAddToCycle}>
              <div className="rw-tx">
                <div className="rw-row-name">Add to this cycle</div>
                <div className="rw-sub">A one-off, extra income or BNPL</div>
              </div>
              <span className="rw-chev">›</span>
            </button>
          </div>
        </>
      )}
    </div>
  )
}

/* ── the runway chart: one line, your balance each day ─────────────────
 * Solid up to today, dotted after. Floor dashed. The line is always mint and
 * never changes colour; warnings come only from the dots. */
function RunwayChart({ runway, todayIdx, ended, floorCents, items, band, potBand, money, onDot }: {
  runway: Runway; todayIdx: number; ended: boolean; floorCents: number; items: DayItem[]
  band: { date: string; cents: number; name: string } | null
  potBand: { name: string; cents: number[] }[] | null
  money: (c: number) => string; onDot: (date: string) => void
}) {
  const W = 300, H = 144, X1 = W - 10, T = 20, B = H - 20
  const n = runway.days.length
  // Points: the start of the cycle, then the end of each day.
  const pts = [runway.openingCents, ...runway.balances]
  // The card's share (band A): from the day the card is paid, what the balance
  // would have been had the extra stayed in the account.
  // Option A (2 Dec 2026): no label in the chart, the hero says how much. The
  // band and its key show only when it covers at least two days; a card paid
  // on the last day would be a sliver nobody can see.
  const bandAt0 = band ? runway.days.indexOf(band.date) : -1
  const bandAt = bandAt0 >= 0 && bandAt0 <= n - 2 ? bandAt0 : -1
  const ghost = bandAt >= 0 ? pts.map((c, k) => (k > bandAt ? c + band!.cents : c)) : null
  // Money put away sits in savings, so its band goes above the line, on top
  // of the card's share when there is one. Hatched grey, not teal.
  const held = potBand ? pts.map((_, k) => potBand.reduce((s, x) => s + (x.cents[k] ?? 0), 0)) : null
  const potTop = held ? (ghost ?? pts).map((c, k) => c + held[k]) : null
  const ax = moneyAxis(Math.min(...pts, floorCents, 0), Math.max(...pts, ...(ghost ?? []), ...(potTop ?? []), floorCents))
  const mn = ax.mn, mx = ax.mx
  const X0 = axisX0(ax.lines.map(money))
  const X = (k: number) => X0 + k * (X1 - X0) / n
  const Y = (c: number) => B - (c - mn) / (mx - mn) * (B - T)
  const xy = (arr: number[]) => arr.slice(bandAt).map((c, k) => `${X(bandAt + k)},${Y(c)}`)
  const bandTop = ghost ? xy(ghost) : [], bandFoot = ghost ? xy(pts) : []
  const at = (arr: number[]) => arr.map((c, k) => `${X(k)},${Y(c)}`)
  const paTop = potTop ? at(potTop).join(' ') : '', paFoot = potTop ? at(ghost ?? pts).reverse().join(' ') : ''
  const solidTo = ended ? n : todayIdx + 1                       // point index of the end of today
  const line = (from: number, to: number) => pts.slice(from, to + 1).map((c, k) => `${X(from + k)},${Y(c)}`).join(' ')
  const below0 = pts.some(c => c < 0)
  // A long cycle (monthly pay): a tick for every day and the date every 7
  // days from the start, today's date in bold (option A, 2 Dec 2026). Up to
  // 16 days keeps a letter for every day.
  const long = n > 16
  const dnum = (i: number) => parseDate(runway.days[i]).getDate()
  const dmon = (i: number) => parseDate(runway.days[i]).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' })
  const weekly = long ? runway.days.map((_, i) => i).filter(i => i % 7 === 0 && (todayIdx < 0 || Math.abs(X(i) - X(todayIdx)) > 16)) : []
  // Drag across to read the balance at the end of any day (as on Forecast).
  // A tap on a dot still jumps to its item.
  const svgRef = useRef<SVGSVGElement>(null)
  const [scrub, setScrub] = useState<number | null>(null)
  const dayAt = (clientX: number) => {
    const r = svgRef.current!.getBoundingClientRect()
    const x = (clientX - r.left) / r.width * W
    return Math.max(0, Math.min(n - 1, Math.floor((x - X0) / (X1 - X0) * n)))
  }

  // One dot per day with something on it.
  const byDay = new Map<number, DayItem[]>()
  for (const it of items) {
    const i = runway.days.indexOf(it.date)
    if (i < 0) continue
    byDay.set(i, [...(byDay.get(i) ?? []), it])
  }

  return (
    <>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Your balance each day this cycle" className="rw-rw-svg"
        onPointerMove={e => setScrub(dayAt(e.clientX))} onPointerLeave={() => setScrub(null)} onPointerCancel={() => setScrub(null)}>
        {ax.lines.map(v => <g key={v}>
          <line x1={X0} x2={X1} y1={Y(v)} y2={Y(v)} stroke="var(--rw-hairline)" />
          <text x={X0 - 5} y={Y(v) + 3.5} fontSize="9" textAnchor="end" fill="var(--rw-muted)">{money(v)}</text>
        </g>)}
        <polygon points={`${line(0, n)} ${X(n)},${B} ${X0},${B}`} fill="var(--rw-line)" opacity=".07" />
        {potTop && <>
          <defs><pattern id="rw-pa-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="2" height="5" fill="var(--rw-ink)" opacity=".28" /></pattern></defs>
          <polygon points={`${paTop} ${paFoot}`} fill="url(#rw-pa-hatch)" />
          <polyline points={paTop} fill="none" stroke="var(--rw-ink)" strokeOpacity=".45" strokeDasharray="3 2" />
        </>}
        {ghost && <>
          <polygon className="rw-band" points={`${bandTop.join(' ')} ${bandFoot.reverse().join(' ')}`} />
          <polyline className="rw-band-edge" points={bandTop.join(' ')} />
        </>}
        {below0 && <line x1={X0} x2={X1} y1={Y(0)} y2={Y(0)} stroke="var(--rw-under-floor)" strokeWidth="1.2" />}
        <line x1={X0} x2={X1} y1={Y(floorCents)} y2={Y(floorCents)} stroke="var(--rw-under-floor)" strokeDasharray="3 3" />
        <polyline points={line(0, Math.max(0, solidTo))} fill="none" stroke="var(--rw-line)" strokeWidth="2.6" strokeLinejoin="round" />
        {solidTo < n && (
          <polyline points={line(Math.max(0, solidTo), n)} fill="none" stroke="var(--rw-line)" strokeWidth="2.2"
            strokeDasharray="1.5 4.5" strokeLinecap="round" />
        )}
        {todayIdx >= 0 && (
          <>
            <line x1={X(todayIdx + 0.5)} x2={X(todayIdx + 0.5)} y1={T - 6} y2={B} stroke="var(--rw-ink)" opacity=".18" />
            <text x={Math.max(X0 + 12, Math.min(X1 - 12, X(todayIdx + 0.5)))} y={T - 8} fontSize="8.5" fontWeight="700" textAnchor="middle" fill="var(--rw-ink)" opacity=".7">today</text>
          </>
        )}
        {[...byDay.entries()].map(([i, its]) => {
          const needs = its.some(x => x.needs)
          const onlyIn = its.every(x => x.isIn)
          const big = its.reduce((s, x) => s + outOfAccount(x), 0) >= 30000
          const done = ended || i < todayIdx
          const fill = needs ? 'var(--rw-near-floor)' : onlyIn ? 'var(--rw-good)' : done ? 'var(--rw-line)' : 'var(--rw-surface)'
          return (
            <circle key={i} cx={X(i + 1)} cy={Y(runway.balances[i])} r={big ? 5 : 3.6} fill={fill}
              stroke={needs ? 'var(--rw-near-floor)' : 'var(--rw-line)'} strokeWidth="1.6"
              style={{ cursor: 'pointer' }} onClick={() => onDot(runway.days[i])}>
              <title>{its.map(x => x.name).join(', ')}</title>
            </circle>
          )
        })}
        {/* The last amount, at the size of the side amounts, above the last dot. */}
        <text x={X(n) - 7} y={Math.min(Y(pts[n]), Y(pts[n - 1]), ghost ? Y(ghost[n]) : Infinity, potTop ? Y(potTop[n]) : Infinity) - 7} fontSize="9" fontWeight="600" textAnchor="end"
          fill={overdrawn(pts[n]) ? 'var(--rw-under-floor)' : underFloor(pts[n], floorCents) ? 'var(--rw-near-floor-text)' : 'var(--rw-ink)'}>{money(pts[n])}</text>
        {scrub != null && (() => {
          const sx = X(scrub + 1), left = scrub > n / 2
          const label = weekdayDay(parseDate(runway.days[scrub]))
          return <g pointerEvents="none">
            <line x1={sx} x2={sx} y1={T} y2={B} stroke="var(--rw-ink)" opacity=".3" />
            <circle cx={sx} cy={Y(runway.balances[scrub])} r="4" fill="var(--rw-surface)" stroke="var(--rw-ink)" strokeWidth="2" />
            <rect x={left ? sx - 92 : sx + 4} y={T - 2} width="88" height="15" rx="4" fill="var(--rw-surface)" opacity=".92" />
            <text x={left ? sx - 7 : sx + 7} y={T + 9} fontSize="10" fontWeight="700" fill="var(--rw-ink)" textAnchor={left ? 'end' : 'start'}>
              {label} · {money(runway.balances[scrub])}</text>
          </g>
        })()}
        {long && <>
          {runway.days.map((d, i) => <line key={d} x1={X(i + 0.5)} x2={X(i + 0.5)} y1={B} y2={B + (i % 7 === 0 ? 5 : 3)}
            stroke="var(--rw-muted)" opacity={i % 7 === 0 ? 0.7 : 0.35} />)}
          {weekly.map(i => <text key={i} x={X(i + 0.5)} y={B + 15} fontSize="8.5" fontWeight="500" fill="var(--rw-muted)"
            textAnchor={i === 0 ? 'start' : 'middle'} dx={i === 0 ? -3 : 0}>{i === 0 ? dmon(0) : dnum(i)}</text>)}
          {todayIdx >= 0 && <text x={X(todayIdx + 0.5)} y={B + 15} fontSize="8.5" fontWeight="700" fill="var(--rw-ink)"
            textAnchor={todayIdx < 2 ? 'start' : todayIdx > n - 3 ? 'end' : 'middle'} dx={todayIdx < 2 ? -3 : 0}>{weekly.includes(0) ? dnum(todayIdx) : dmon(todayIdx)}</text>}
        </>}
        {!long && runway.days.map((d, i) => (
          <text key={d} x={X(i + 0.5)} y={B + 13} fontSize="8.5" textAnchor="middle"
            fontWeight={i === todayIdx ? 700 : 500} fill={i === todayIdx ? 'var(--rw-ink)' : 'var(--rw-muted)'}>
            {LETTERS[parseDate(d).getDay()]}
          </text>
        ))}
      </svg>
      {held && potBand && (() => {
        // Drag to read any day; otherwise today (or the last day).
        const i = scrub ?? (todayIdx >= 0 ? todayIdx : n - 1)
        const parts = potBand.filter(x => (x.cents[i + 1] ?? 0) >= 100)
        return <div className="rw-pa-read"><b>{day(runway.days[i])} · {money(pts[i + 1])}</b>
          {held[i + 1] >= 100 ? <span> · put away {money(held[i + 1])}{parts.length ? `: ${parts.map(x => `${x.name} ${money(x.cents[i + 1])}`).join(', ')}` : ''}</span> : <span> · nothing put away</span>}</div>
      })()}
      <div className="rw-legend">
        <span><i className="ln" />balance each day</span>
        <span><i className="fl" />floor {money(floorCents)}</span>
        {ghost && <span><i className="cd" />to {band!.name}</span>}
        {held && potBand && <span><i className="pa" />put away{potBand.length > 1 ? ` (${potBand.length})` : ''}</span>}
        <span><svg width="10" height="10"><circle cx="5" cy="5" r="3.5" fill="var(--rw-surface)" stroke="var(--rw-line)" strokeWidth="1.6" /></svg>to come</span>
        <span><svg width="10" height="10"><circle cx="5" cy="5" r="3.5" fill="var(--rw-near-floor)" /></svg>needs you</span>
      </div>
    </>
  )
}
