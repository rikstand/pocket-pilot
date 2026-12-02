import { useEffect, useState, useRef } from 'react'
import type { CSSProperties } from 'react'
import {
  getLayBys,
  getBudgetSpendEntries,
  addBudgetSpendEntry,
  updateBudgetSpendEntry,
  deleteBudgetSpendEntry,
  setCreditExtraOverride,
  clearCreditExtraOverride,
  getSavingsGoals, getAllSavingsContributions,
  confirmSavingsContribution, unconfirmSavingsContribution,
  setSavingsOverride, clearSavingsOverride, updateSavingsGoal,
  getCreditCyclePayments,
  confirmCreditPayment,
  unconfirmCreditPayment,
  setExpenseOverride, clearExpenseOverride, setExpenseAmountFrom,
  getPayees, findOrCreatePayee,
  createBnplPlan,
  addExpense, updateExpense, addExpenseAmount, deactivateExpense,
  addIncomeSource, updateIncomeSource, addIncomeAmount, deactivateIncomeSource,
  setIncomeOverride, clearIncomeOverride, setIncomeAmountFrom,
  closeCycle, catchUp, addCreditSnapshot, acceptDip, clearAcceptedDip,
} from './lib/repository'
import { useAccount } from './lib/AccountContext'
import { moneyFormatter, currencySymbol } from './lib/money'
import {
  dueDateInCycle, committedPlanCheck, confirmedPaymentsFrom, predictedBalanceOn,
  planModeOf, isMonthlyCard,
} from './lib/creditSchedule'
import { loadForecast, projectFromRows, billPromptsFromRows, cardWithPlanOn, cycleTickLabel, cycleDateLabel, baseYearOf, baselineChecks, previewBudgetChange, toEngineExpenses, toEngineIncome } from './lib/forecast'
import type { ForecastResult } from './lib/forecast'
import { savedSoFarCents, potToday } from './lib/savings'
import { bnplPayments } from './lib/bnpl'
import { splitPotCover } from './runway/potSplit'
import { dayMonth } from './lib/dateFormat'
import { unstamped } from './lib/savingsPlan'
import { nthOccurrence, occurrencesOf, scheduleOn } from './engine/recurrence'
import { budgetAmountForCycle, cycleEndAt, nextCycleFor } from './engine/engine'
import type { CycleRule } from './engine/engine'
import type { Frequency } from './engine/types'
import { parseDate, formatDate, addDays } from './engine/dates'
import { dateLocale } from './lib/dateFormat'
import { byOldest, versionForDate } from './lib/versions'
import { ExpenseIcon, guessIcon } from './lib/icons'
import { useViewport } from './lib/useViewport'
import { useNewLook } from './lib/look'
import { LoadingMark } from './runway/Welcome'
import { useDataChanged, notifyDataChanged } from './lib/dataEvents'
import { useLog } from './runway/logContext'
import CycleView, { type DayItem, type BudgetRow, outOfAccount } from './runway/CycleView'
import CloseSheet from './runway/CloseSheet'
import PastCycles from './runway/PastCycles'
import CatchUpSheet from './runway/CatchUpSheet'
import ForecastPage, { type ForecastPoint } from './runway/ForecastPage'
import CardSheet, { type CardMode } from './runway/CardSheet'
import SavingsSheet from './runway/SavingsSheet'
import PaydaySheet from './runway/PaydaySheet'
import { goalDip } from './runway/SpreadGoal'
import { paydayPrompts, shortText, type PaydayPrompt } from './runway/paydays'
import { ItemSheet, itemFor } from './runway/ItemsPage'
import { buildRunway, type RunwayEvent } from './runway/runwaySeries'
import { budgetHistory, budgetFlag } from './runway/budgetHistory'
import { useBackLayer } from './runway/Sheet'
import SheetGuard from './runway/SheetGuard'
import ByType, { type CommittedRow, type EstimateRow } from './runway/ByType'
import EstimateSheet from './runway/EstimateSheet'
import OneOffSheet from './runway/OneOffSheet'
import type { TypeKey } from './lib/insights'
import type { Page } from './AppShell'

function fmtDate(d: string) {
  return parseDate(d).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' })
}
function daysUntil(dateStr: string) {
  const now = new Date(); now.setHours(0,0,0,0)
  return Math.max(0, Math.round((parseDate(dateStr).getTime() - now.getTime()) / 86400000))
}
function today() { return formatDate(new Date()) }
// "This cycle" is never the closed record. Closing on a cycle's last day left
// today inside the closed cycle's dates, so Cycle showed that record (old look,
// "Closed") until the next day. After an early close, the next cycle is current.
function findCurrentIdx(cycles: any[]) {
  const t = today()
  const open = (c: any) => !c.isHistorical
  let idx = cycles.findIndex(c => open(c) && c.startDate <= t && c.endDate >= t)
  if (idx < 0) idx = cycles.findIndex(c => open(c) && c.endDate >= t)
  return idx >= 0 ? idx : 0
}
function addOneDay(dateStr: string): string {
  return formatDate(addDays(parseDate(dateStr), 1))
}
// What an expense comes to in a cycle: each payment at the amount in force on
// its own date — the same rule the engine uses (getAmountOn in engine.ts), so
// the card and the closing balance cannot disagree. unit is the amount on the
// cycle's last payment, the one to call "usual" from here on.
function amountsOn(versions: any[], occs: string[]): { unit: number; total: number } {
  let total = 0
  let unit = 0
  for (const d of occs) {
    unit = versionForDate(versions, d)?.amount_cents ?? 0
    total += unit
  }
  return { unit, total }
}
function chipStyle(cls: string): { color: string, borderColor: string, background: string } | undefined {
  if (cls === 'evt') return { color: 'var(--event)', borderColor: 'var(--event)', background: 'var(--event-s)' }
  return undefined
}
// Every payment worked out from the first one, the way the engine does it, so
// a monthly plan starting on the 31st pays on the 28th in February and the
// 31st again in March — and the payment dates always match the forecast.
function computeLaybySchedule(
  firstDate: string,
  frequency: 'weekly' | 'fortnightly' | 'monthly' | 'annually',
  count: number
): string[] {
  if (!firstDate || count <= 0) return []
  const first = parseDate(firstDate)
  return Array.from({ length: count }, (_, i) => formatDate(nthOccurrence(first, frequency, 1, i)))
}
// What a budget is called per period, for its card.
const PERIOD_SHORT: Record<string, string> = {
  daily: 'day', weekly: 'wk', fortnightly: 'fn', monthly: 'mo', annually: 'yr', once: 'one-off',
}
const PERIOD_WORD: Record<string, string> = {
  daily: 'day', weekly: 'week', fortnightly: 'fortnight', monthly: 'month', annually: 'year',
}

export default function Dashboard({ userId, accountId, variant, onForecast, onCredit, onNavigate }: {
  userId: string, accountId: string, variant: 'cycle' | 'forecast'
  // By type's rows open their own pages: Expenses & income, Wishlist, Savings.
  onNavigate?: (page: Page) => void
  // The new look's Cycle screen links to Forecast with its › button.
  onForecast?: () => void
  // The card sheet's "Change my plan" (Journey 1), to Plan › Credit.
  onCredit?: () => void
}) {
  const { activeAccount } = useAccount()

  // Amounts follow the account's currency — see lib/money.ts
  const fmt = moneyFormatter(activeAccount?.currency_code)
  const sym = currencySymbol(activeAccount?.currency_code)
  const [cycles,      setCycles]      = useState<any[]>([])
  const [rawExpenses, setRawExpenses] = useState<any[]>([])
  const [rawIncome,   setRawIncome]   = useState<any[]>([])
  const [rawLayBys,   setRawLayBys]   = useState<any[]>([])
  const [activeIdx,   setActiveIdx]   = useState(0)
  const [error,       setError]       = useState('')
  const [loading,     setLoading]     = useState(true)
  const loadedFor = useRef<string | null>(null)
  const [reloadKey,   setReloadKey]   = useState(0)
  const pillsRef = useRef<HTMLDivElement>(null)
  // Desktop Cycle page puts the at-a-glance cards and the close button in a
  // column beside the sections instead of a swipe carousel above them.
  // Same cards, same data — only where they sit changes.
  const viewport = useViewport()
  const deskCycle = viewport === 'desktop' && variant === 'cycle'
  // Desktop Forecast: graph and cycles on the left, the chosen cycle's own
  // cards on the right — the same cards, with the same actions, as mobile.
  const deskForecast = viewport === 'desktop' && variant === 'forecast'
  // The new look's Cycle screen (Journey 8). Behind the switch in Settings.
  const [newLook] = useNewLook()
  // Journey 5's sheets, when the new shell provides them.
  const logSheets = useLog()

  // NEW — cycle carousel dot tracking (Available-to-spend / Next-payments swipe)
  const [activeCarouselDot, setActiveCarouselDot] = useState(0)
  const carouselRef = useRef<HTMLDivElement>(null)
  function handleCarouselScroll() {
    const el = carouselRef.current
    if (!el || el.clientWidth === 0) return
    const idx = Math.round(el.scrollLeft / el.clientWidth)
    setActiveCarouselDot(idx)
  }

  const [editCard,   setEditCard]   = useState<any>(null)
  const [editScope,  setEditScope]  = useState<'occurrence' | 'forward' | null>(null)
  const [editStep,   setEditStep]   = useState(0)
  const [editAmount, setEditAmount] = useState('')
  const [editSaving, setEditSaving] = useState(false)
  const [editError,  setEditError]  = useState('')

  const [varCard,   setVarCard]   = useState<any>(null)
  const [varAmount, setVarAmount] = useState('')
  const [varSaving, setVarSaving] = useState(false)
  // Confirming is "this cycle only" unless you also choose to make the real
  // figure the usual estimate. Off by default: one odd bill shouldn't quietly
  // reset the forecast.
  const [varAlsoUsual, setVarAlsoUsual] = useState(false)
  const [varError,  setVarError]  = useState('')

  const [closeOpen,          setCloseOpen]          = useState(false)
  const [closeStep,          setCloseStep]          = useState(0)
  // The new look's close (Journey 8). Same close underneath.
  const [rwCloseOpen,        setRwCloseOpen]        = useState(false)
  // Looking back at closed cycles (Journey 10), new look only.
  const [showPast,           setShowPast]           = useState(false)
  const [rwCatchOpen,        setRwCatchOpen]        = useState(false)
  // The new look's Forecast (Journey 6): a payday opened as its own cycle.
  const [fcOpen,             setFcOpen]             = useState(false)
  // The phone's Back closes a past cycle or a cycle opened from Forecast,
  // the same as their own ‹ buttons.
  useBackLayer(newLook && showPast, () => setShowPast(false))
  useBackLayer(newLook && fcOpen, () => { setFcOpen(false); setActiveIdx(findCurrentIdx(cycles)) })
  // A later cycle opened with › on Cycle (fix 24 Nov 2026): kept across reloads
  // (a save there shouldn't jump back), and Back returns to this cycle.
  const viewStart = useRef<string | null>(null)
  const goCycle = (idx: number) => { setActiveIdx(idx); viewStart.current = idx === findCurrentIdx(cycles) ? null : cycles[idx]?.startDate ?? null }
  const shownIdx = (list: any[]) => {
    const k = variant === 'cycle' && viewStart.current ? list.findIndex((c: any) => c.startDate === viewStart.current) : -1
    return k >= 0 ? k : findCurrentIdx(list)
  }
  useBackLayer(newLook && variant === 'cycle' && cycles.length > 0 && activeIdx > findCurrentIdx(cycles), () => goCycle(findCurrentIdx(cycles)))
  // An item opened from a cycle in the new look: the Journey 9 item sheet,
  // set to that cycle (Journey 6).
  const [rwItem,             setRwItem]             = useState<{ id: string; isIncome: boolean } | null>(null)
  // The card's sheet in the new look (Journey 1), on what the cycle needs.
  const [rwCard,             setRwCard]             = useState<CardMode | null>(null)
  const [rwSav,              setRwSav]              = useState<string | null>(null)   // savings sheet (release 6)
  const [rwDay,              setRwDay]              = useState<string | null>(null)   // a payday under the floor (8d)
  // Paydays ahead under the floor, worked out once per forecast (billPrompts
  // runs the forecast many times).
  const paydayCache = useRef<{ rows: ForecastResult; floor: number; v: PaydayPrompt[] } | null>(null)
  const [rwEst,              setRwEst]              = useState<string | null>(null)   // confirm an estimate (release 7)
  const [rwOne,              setRwOne]              = useState<{ id: string; isIncome: boolean } | null>(null)   // a one-off (release 7)
  const [closeVarActuals,  setCloseVarActuals]  = useState<Record<string, string>>({})
  const [closePayLanded,   setClosePayLanded]   = useState<boolean | null>(null)
  const [closePayAmount,   setClosePayAmount]   = useState('')
  const [closeRealBalance,   setCloseRealBalance]   = useState('')
  const [closeSaving,        setCloseSaving]        = useState(false)
  const [closeFrozen,        setCloseFrozen]        = useState(false)

  const [addOpen,     setAddOpen]     = useState(false)
  const [addStep,     setAddStep]     = useState(0)
  const [addType,     setAddType]     = useState<'oneoff' | 'income' | 'layby' | null>(null)
  const [oneoffName,   setOneoffName]   = useState('')
  const [oneoffAmount, setOneoffAmount] = useState('')
  const [oneoffDate,   setOneoffDate]   = useState('')
  const [addSaving,   setAddSaving]   = useState(false)
  const [addError,    setAddError]    = useState('')

  const [incomeName,    setIncomeName]    = useState('')
  const [incomeAmount,  setIncomeAmount]  = useState('')
  const [incomeDate,    setIncomeDate]    = useState('')
  const [incomeCertain, setIncomeCertain] = useState(false)

  const [oneOffItem,     setOneOffItem]     = useState<any>(null)
  const [oneOffName,     setOneOffName]     = useState('')
  const [oneOffAmt,      setOneOffAmt]      = useState('')
  const [oneOffCertain,  setOneOffCertain]  = useState(false)
  const [oneOffSaving,   setOneOffSaving]   = useState(false)
  const [oneOffDeleting, setOneOffDeleting] = useState(false)
  const [oneOffError,    setOneOffError]    = useState('')

  // BNPL plans. Stored as lay-bys (lay_bys table, lay_by_id) — only the
  // wording the user sees changed.
  const [laybyName,      setLaybyName]      = useState('')
  const [laybyTotal,     setLaybyTotal]     = useState('')
  const [laybyFrequency, setLaybyFrequency] = useState<'weekly'|'fortnightly'|'monthly'|'annually'>('fortnightly')
  const [laybyPayments,  setLaybyPayments]  = useState('4')
  const [laybyFirstDate, setLaybyFirstDate] = useState('')
  const [laybySaving,    setLaybySaving]    = useState(false)
  const [laybyResult,    setLaybyResult]    = useState<any>(null)

  const [rawBudgetEntries, setRawBudgetEntries] = useState<any[]>([])
  const [rawStoredCycles,  setRawStoredCycles]  = useState<any[]>([])
  // Kept whole so a budget change can be previewed by projecting a copy —
  // the same engine, the same rows, so the preview cannot disagree with the
  // forecast it turns into.
  const [forecastRows, setForecastRows] = useState<ForecastResult | null>(null)
  // Editing a budget amount in its card. val is what is typed, in dollars.
  const [budEdit,   setBudEdit]   = useState<{ expenseId: string; val: string; scope: 'once' | 'always' } | null>(null)
  const [budSaving, setBudSaving] = useState(false)
  const [dismissedBaseline, setDismissedBaseline] = useState<string[]>([])

  // How far the Forecast page looks ahead. Cycle stays on the near term — a
  // year of cycles is not what you want when deciding about this fortnight.
  const [horizonCycles, setHorizonCycles] = useState(6)

  // savings
  const [savingsGoals,   setSavingsGoals]   = useState<any[]>([])
  const [savingsDone,    setSavingsDone]    = useState<any[]>([])
  const [savTarget,      setSavTarget]      = useState<any>(null)   // goal detail
  const [savAdjust,      setSavAdjust]      = useState<any>(null)   // change amount
  const [savAdjAmount,   setSavAdjAmount]   = useState('')
  const [savAdjScope,    setSavAdjScope]    = useState<'once' | 'always'>('once')
  const [savFixTotal,    setSavFixTotal]    = useState<any>(null)   // correct total
  const [savFixAmount,   setSavFixAmount]   = useState('')
  const [savBusy,        setSavBusy]        = useState(false)
  const [openQuickAdd,     setOpenQuickAdd]     = useState<string | null>(null)
  const [quickAddAmount,   setQuickAddAmount]   = useState('')
  const [logItem,          setLogItem]          = useState<any>(null)
  const [editingEntryId,   setEditingEntryId]   = useState<string | null>(null)
  const [editEntryAmount,  setEditEntryAmount]  = useState('')
  const [editEntryPlace,   setEditEntryPlace]   = useState('')
  const [editEntryNote,    setEditEntryNote]    = useState('')
  // Logging spend: where (optional), how much, an optional note, today or
  // yesterday. qaPlace is a picked place; qaWhere is a typed one.
  const [rawPayees,  setRawPayees]  = useState<any[]>([])
  const [qaPlace,    setQaPlace]    = useState<string | null>(null)
  const [qaWhere,    setQaWhere]    = useState('')
  const [qaNote,     setQaNote]     = useState<string | null>(null)
  const [qaYesterday, setQaYesterday] = useState(false)
  const [qaSaving,   setQaSaving]   = useState(false)
  // Adding shows an Undo for a few seconds instead of asking first.
  const [undoEntry,  setUndoEntry]  = useState<{ id: string; text: string } | null>(null)

  // NEW — Salary / recurring income edit sheet (amount + frequency + payday)
  const [incomeEditItem,      setIncomeEditItem]      = useState<any>(null)
  const [incomeEditScope,     setIncomeEditScope]     = useState<'occurrence' | 'forward' | null>(null)
  const [incomeEditStep,      setIncomeEditStep]      = useState(0)
  const [incomeEditAmount,    setIncomeEditAmount]    = useState('')
  const [incomeEditFrequency, setIncomeEditFrequency] = useState<'weekly'|'fortnightly'|'monthly'|'annually'>('fortnightly')
  const [incomeEditAnchor,    setIncomeEditAnchor]    = useState('')
  const [incomeEditSaving,    setIncomeEditSaving]    = useState(false)
  const [incomeEditError,     setIncomeEditError]     = useState('')

  const [rawCredit,     setRawCredit]     = useState<any>(null)
  const [creditPaid,    setCreditPaid]    = useState<any[]>([])

  // this cycle's card payment: minimum, spare or the user's own amount
  const [adjOpen,     setAdjOpen]     = useState(false)
  // The amount typed or slid to, as text so typing "4" on the way to "45" works.
  const [adjPayStr,   setAdjPayStr]   = useState('')
  const [adjSaving,   setAdjSaving]   = useState(false)

  // confirming a card payment with what actually went out
  const [payConfOpen, setPayConfOpen] = useState(false)
  const [payConfStr,  setPayConfStr]  = useState('')
  // updating the card balance from the cycle card
  const [cardBalOpen, setCardBalOpen] = useState(false)
  const [cardBalStr,  setCardBalStr]  = useState('')
  const [cardSaving,  setCardSaving]  = useState(false)

  const [openSecs, setOpenSecs] = useState<Record<string, boolean>>({
    income: true, fixed: true, var: true, budget: true, savings: true, credit: true,
  })
  function toggleSec(k: string) { setOpenSecs(p => ({ ...p, [k]: !p[k] })) }

  useEffect(() => {
    // Everything but a reload after a save: a new account or a different view.
    const loadKey = `${accountId}|${horizonCycles}|${variant}|${newLook}`
    async function load() {
      // The loading screen is for the first load and for a change of account or view.
      // After a save the screen stays as it is and the new figures are swapped
      // in when they arrive, so you keep your place (17 Nov 2026).
      if (loadedFor.current !== loadKey) setLoading(true)
      try {
        const floorCents = activeAccount?.safety_floor_cents ?? 0

        // One shared loader builds the projection for every screen. Before this,
        // the Cycle screen, Wishlist and Settings each had their own copy of the
        // mapping, and two of them had quietly drifted — Wishlist forecast a
        // bigger balance because its copy never loaded the credit card.
        const [layBys, budgetEntries, payees, forecast] = await Promise.all([
          getLayBys(accountId),
          getBudgetSpendEntries(accountId),
          getPayees(accountId),
          // The Cycle page renders only the focused cycle, so a longer projection
          // costs nothing on screen — but the adjust sheet needs it. A payment
          // running fifteen cycles was being judged against six.
          // The new look's Forecast counts real months, not cycles, so it loads
          // enough for a year of weekly pay and cuts by date on screen.
          loadForecast(accountId, floorCents, { numCycles: variant === 'forecast' ? (newLook ? 60 : horizonCycles) : 20 }),
        ])

        const {
          cycles: projected,
          incomeRows: income,
          expenseRows: expenses,
          storedCycles,
          creditCard,
        } = forecast

        setRawCredit(creditCard)

        // Payment confirmations only exist once a card does.
        const creditPaidRows = creditCard
          ? await getCreditCyclePayments(creditCard.id)
          : []
        setCreditPaid(creditPaidRows ?? [])

        const [goalRows, contribRows] = await Promise.all([
          getSavingsGoals(accountId),
          getAllSavingsContributions(accountId),
        ])
        setSavingsGoals(goalRows ?? [])
        setSavingsDone(contribRows ?? [])
        setRawIncome(income)
        setRawExpenses(expenses)
        setRawLayBys(layBys)
        setRawBudgetEntries(budgetEntries)
        setRawPayees(payees ?? [])
        setRawStoredCycles(storedCycles)
        setForecastRows(forecast)

        const closedCycles = storedCycles.filter((c: any) => c.is_closed)
        const latestClosed = closedCycles[closedCycles.length - 1]

        let cyclesWithHistory: any[] = projected
        if (latestClosed) {
          const historicalCycle = {
            startDate: latestClosed.start_date,
            endDate: latestClosed.end_date,
            openingBalanceCents: latestClosed.opening_balance_cents,
            committedClosingBalanceCents: latestClosed.closing_balance_cents ?? 0,
            potentialClosingBalanceCents: latestClosed.closing_balance_cents ?? 0,
            committedIncomeCents: 0,
            potentialIncomeCents: 0,
            fixedExpensesCents: 0,
            variableExpensesCents: 0,
            budgetExpensesCents: 0,
            creditOpeningBalanceCents: 0,
            creditAssumedSpendCents: 0,
            creditInterestCents: 0,
            creditMinimumCents: 0,
            creditExtraCents: 0,
            creditPaymentCents: 0,
            creditClosingBalanceCents: 0,
            isHistorical: true,
          }
          cyclesWithHistory = [historicalCycle, ...projected]
        }

        const cyclesWithIds = cyclesWithHistory.map((p: any) => {
          const stored = storedCycles.find((s: any) => s.start_date === p.startDate)
          return stored ? { ...p, id: stored.id } : p
        })
        setCycles(cyclesWithIds)
        setActiveIdx(shownIdx(cyclesWithIds))
      } catch (e: any) { setError(e.message) }
      finally { loadedFor.current = loadKey; setLoading(false) }
    }
    load()
  }, [accountId, reloadKey, horizonCycles, variant, newLook])

  // Spend logged from the tab bar's + saves while this screen sits underneath.
  useDataChanged(() => setReloadKey(k => k + 1))

  useEffect(() => {
    // On desktop the cycles wrap into a grid, so there is no row to scroll.
    if (pillsRef.current && !deskForecast) {
      const btn = pillsRef.current.children[activeIdx] as HTMLElement
      btn?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' })
    }
  }, [activeIdx])

  useEffect(() => {
    if (variant === 'cycle' && cycles.length) {
      setActiveIdx(shownIdx(cycles))
    }
  }, [variant, cycles])

  // An open budget editor belongs to the cycle it was opened on. (Above the
  // early returns: hooks must run on every render.)
  useEffect(() => { setBudEdit(null) }, [activeIdx])
  // The Undo after logging spend fades after a few seconds.
  useEffect(() => {
    if (!undoEntry) return
    const t = setTimeout(() => setUndoEntry(null), 5000)
    return () => clearTimeout(t)
  }, [undoEntry])

  if (loading) return newLook ? <LoadingMark />
    : <div className="app" style={{ display:'flex', alignItems:'center', justifyContent:'center', height:'100vh' }}><p style={{ color:'var(--mut)' }}>Loading…</p></div>
  if (error)   return <div className="app" style={{ padding:24 }}><p style={{ color:'var(--floor)' }}>{error}</p></div>
  if (!cycles.length) return <div className="app" style={{ padding:24 }}><p style={{ color:'var(--mut)' }}>No cycle data.</p></div>

  const activeCycle  = cycles[activeIdx]
  const floorCents   = activeAccount?.safety_floor_cents ?? 0
  const currentIdx   = findCurrentIdx(cycles)

  function reload() { setReloadKey(k => k + 1) }


  const primaryIncome = rawIncome.find((s: any) => s.is_primary && !s.is_potential)
  // How cycles repeat — the same pick the engine makes: the flagged pay, else
  // the first certain one.
  const cycleIncome = primaryIncome ?? rawIncome.find((s: any) => !s.is_potential)
  const cyclePay    = cycleIncome ? toEngineIncome([cycleIncome])[0] : undefined
  // How pay repeats on a date, following any change to its schedule.
  function ruleAt(onDate: string): CycleRule {
    const s = cyclePay ? scheduleOn(cyclePay, onDate) : null
    return { frequency: (s?.frequency ?? 'fortnightly') as Frequency, everyN: s?.everyN ?? 1 }
  }
  // This cycle's own amount of pay, if one was set. One row per income per cycle.
  function incomeOverrideFor(incomeId: string, cycleStart: string) {
    return (forecastRows?.incomeOverrideRows ?? []).find((o: any) =>
      o.income_source_id === incomeId && o.cycle_start === cycleStart) ?? null
  }

  const closeVals    = cycles.map(c => c.committedClosingBalanceCents / 100)
  const floorDollars = floorCents / 100
  const dataMax      = Math.max(...closeVals, floorDollars, 100)
  const dataMin      = Math.min(...closeVals, 0)
  const tickStep     = dataMax > 8000 ? 2000 : dataMax > 3000 ? 1000 : 500
  const maxTick      = Math.ceil(dataMax * 1.1 / tickStep) * tickStep
  const minTick      = dataMin < 0 ? Math.floor(dataMin * 1.1 / tickStep) * tickStep : 0
  const tickRange    = maxTick - minTick
  const ticks: number[] = []
  for (let tv = minTick; tv <= maxTick; tv += tickStep) ticks.push(tv)
  const fmtAxis = (v: number) => v === 0 ? '$0' : v >= 1000 ? `$${v / 1000}k` : v > 0 ? `$${v}` : v <= -1000 ? `-$${Math.abs(v) / 1000}k` : `-$${Math.abs(v)}`
  const gTop = 16, gBot = 136, gH = gBot - gTop
  const xLeft = 40, xRight = 328, xRange = xRight - xLeft
  const xs   = closeVals.map((_: any, i: number) => xLeft + i * xRange / Math.max(closeVals.length - 1, 1))
  const yFor = (v: number) => gBot - ((v - minTick) / tickRange) * gH
  const pts  = closeVals.map((v: number, i: number) => [xs[i], yFor(v)])
  const fY   = yFor(floorDollars)
  const zeroY = yFor(0)
  const splitIdx   = currentIdx >= 0 ? currentIdx : 0
  const monthStart = fmtDate(cycles[0].startDate).split(' ')[1]
  const monthEnd   = fmtDate(cycles[cycles.length - 1].endDate).split(' ')[1]

  // Overdue-cycle fix: a cycle is only genuinely "past" (frozen) when it's the
  // stored historical snapshot from the close ritual. If a cycle's end date has
  // simply gone by without ever being closed, it's "overdue" — still editable,
  // still closeable, distinct from a truly frozen record.
  function cycleStatus(i: number) {
    const t = today(), c = cycles[i]
    if (c.isHistorical) return 'past'
    if (c.endDate < t) return 'overdue'
    if (c.startDate <= t && c.endDate >= t) return 'now'
    if (floorCents > 0 && c.committedClosingBalanceCents - floorCents < floorCents * 0.5) return 'low'
    return 'future'
  }

  // This cycle's own amount for an expense, if one was set. See
  // expense_overrides.sql — one row per expense per cycle.
  function overrideFor(expenseId: string, cycleStart: string) {
    return (forecastRows?.expenseOverrideRows ?? []).find((o: any) =>
      o.expense_id === expenseId && o.cycle_start === cycleStart) ?? null
  }

  function buildCards() {
    const cards: any[] = []
    const cycle = activeCycle

    for (const src of rawIncome) {
      // The engine's own dates: schedule changes from a date and the end date included.
      const occs = occurrencesOf(toEngineIncome([src])[0], cycle.startDate, cycle.endDate)
      if (!occs.length) continue
      // Each pay at the amount in force on its own date, as the engine does.
      // Before, the newest amount was used for every pay — so a "just this
      // cycle" change never showed, here or in the forecast.
      const amounts   = amountsOn(src.income_amount_versions, occs)
      const unitCents = amounts.unit
      const incOv     = src.frequency === 'once' ? null : incomeOverrideFor(src.id, cycle.startDate)
      const total     = incOv ? incOv.amount_cents : amounts.total
      const isOneOffIncome = src.frequency === 'once'
      const baseChips = src.is_potential ? [['pt','potential']] : [['lock','fixed']]
      cards.push({
        name: src.name, icon: '↓',
        iconClass: src.is_potential ? 'pot' : 'inc',
        chips: incOv ? [...baseChips, ['drv','this cycle only']] : baseChips,
        detail: occs.length === 1 ? `${fmtDate(occs[0])} · ${src.frequency}` : occs.map((o: string) => fmtDate(o)).join(', '),
        value: fmt(total, false),
        valueClass: src.is_potential ? 'pot' : 'pos',
        totalCents: total,
        baseTotalCents: amounts.total,
        occCount: occs.length,
        isOverride: !!incOv,
        ghost: src.is_potential, dashed: false, act: null,
        oneOff: isOneOffIncome, oneOffKind: 'income', incomeId: src.id,
        isPotential: src.is_potential ?? false,
        oneOffDateStr: fmtDate(occs[0]),
        // raw ISO date — the formatted oneOffDateStr can't be written back to
        // the DB, and a one-off edit needs a real effective_from
        oneOffDate: occs[0],
        // FIX: was hardcoded to 0/0, which meant the income edit sheet had no
        // "currently $X" to show and no baseline to diff a scoped edit against.
        expenseId: null, unitCents, originalUnitCents: unitCents,
      })
    }

    for (const exp of rawExpenses) {
      const mode = exp.mode ?? 'fixed'
      const engExp = toEngineExpenses([exp])[0]
      const occs = occurrencesOf(engExp, cycle.startDate, cycle.endDate)

      // A budget is a daily rate over the days it runs in the cycle — the
      // engine's own figure (budgetAmountForCycle), so the card, the section
      // total and the closing balance all agree. Anything else is its
      // payments, each at the amount in force on its date.
      let amounts: { unit: number; total: number }
      if (mode === 'budget' && exp.frequency !== 'once') {
        const from = exp.anchor_date > cycle.startDate ? exp.anchor_date : cycle.startDate
        const to   = exp.end_date && exp.end_date < cycle.endDate ? exp.end_date : cycle.endDate
        if (to < from) continue
        amounts = {
          unit:  versionForDate(exp.expense_amount_versions, from)?.amount_cents ?? 0,
          total: budgetAmountForCycle(engExp, cycle.startDate, cycle.endDate, ruleAt(cycle.startDate)),
        }
      } else {
        if (!occs.length) continue
        amounts = amountsOn(exp.expense_amount_versions, occs)
      }
      const unitCents = amounts.unit
      // Any expense can have a different amount for this one cycle — a
      // Christmas budget, a confirmed power bill. The card shows it, the
      // section total adds it up, and the engine projects with it.
      const override  = exp.lay_by_id ? null : overrideFor(exp.id, cycle.startDate)
      const baseTotal = amounts.total
      const total     = override ? override.amount_cents : baseTotal

      let icon = '▤', iconClass = 'fix', chips: string[][] = [['lock','fixed']], act: string | null = null
      if (mode === 'variable') {
        icon = '~'; iconClass = 'var'; act = 'var'
        // A confirmed figure is stored as this cycle's amount, so it stops
        // looking like a guess.
        chips = override ? [['lock','confirmed']] : [['est','estimate']]
      }
      else if (mode === 'budget') {
        icon = '≈'; iconClass = 'base'
        chips = override ? [['bl','baseline'], ['drv','this cycle only']] : [['bl','baseline']]
      }
      else {
        act = 'edit'
        if (override) chips = [['lock','fixed'], ['drv','this cycle only']]
      }

      const isOneOffExp = exp.frequency === 'once' && !exp.lay_by_id
      if (isOneOffExp) act = 'oneoff'

      let detail = ''
      if (mode === 'variable') {
        detail = '~ typical ' + exp.frequency.replace('ly','')
      } else if (mode === 'budget') {
        detail = `${fmt(unitCents,false)}/${PERIOD_SHORT[exp.frequency] ?? exp.frequency}`
      } else {
        detail = occs.length === 1 ? `${fmtDate(occs[0])} · ${exp.frequency}` : occs.map((o: string) => fmtDate(o)).join(', ')
        if (exp.category) detail += ' · ' + exp.category
      }

      let displayIconClass = iconClass
      let iconSvg = exp.icon || guessIcon(exp.name)
      let laybyPct: number | null = null
      const isLayby = !!exp.lay_by_id
      if (isLayby) {
        icon = '◫'
        iconSvg = exp.icon || 'gift'
        displayIconClass = 'evt'
        chips = [['evt', 'BNPL']]
        act = null

        const layby = rawLayBys.find((l: any) => l.id === exp.lay_by_id)
        const sortedVersions = [...(exp.expense_amount_versions ?? [])].sort(byOldest)
        const lastOccDate = occs[occs.length - 1]
        const idx = sortedVersions.findIndex((sv: any) => sv.effective_from === lastOccDate)
        const paymentNumber  = idx >= 0 ? idx + 1 : sortedVersions.length
        const totalPayments  = layby?.payments_total ?? sortedVersions.length
        const paidThroughCents = sortedVersions
          .slice(0, idx >= 0 ? idx + 1 : sortedVersions.length)
          .reduce((s: number, sv: any) => s + sv.amount_cents, 0)
        const targetCents    = layby?.target_amount_cents ?? 0
        const remainingCents = Math.max(0, targetCents - paidThroughCents)

        const firstIdx = sortedVersions.findIndex((sv: any) => sv.effective_from === occs[0])
        const paymentLabel = occs.length > 1 && firstIdx >= 0
          ? `Payments ${firstIdx + 1}–${paymentNumber} of ${totalPayments}`
          : `Payment ${paymentNumber} of ${totalPayments}`
        const dateStr = occs.map((o: string) => fmtDate(o)).join(', ')

        detail = `${paymentLabel} · ${dateStr} · ${fmt(remainingCents, false)} left`
        laybyPct = targetCents > 0
          ? Math.min(100, Math.round((paidThroughCents / targetCents) * 100))
          : 0
      }

      cards.push({
        name: exp.name, icon, iconClass, displayIconClass, iconSvg, chips, detail,
        value: '−' + fmt(total, false), valueClass: '', totalCents: total,
        ghost: false, dashed: mode === 'variable' && !override, act,
        expenseId: exp.id,
        frequency: exp.frequency,
        oneOff: isOneOffExp, oneOffKind: 'expense',
        oneOffDateStr: fmtDate(occs[0]),
        oneOffDate: occs[0],
        laybyPct,
        unitCents,
        // For a budget, how many periods' worth this cycle holds (2 for a
        // weekly budget on fortnightly pay, about 0.46 for a monthly one), so
        // a "from now on" edit saves the amount per period.
        occCount: mode === 'budget' && exp.frequency !== 'once'
          ? (unitCents > 0 ? amounts.total / unitCents : 1)
          : occs.length,
        baseTotalCents: baseTotal,
        isOverride: !!override,
        originalUnitCents: unitCents,
        estimatedCents: unitCents,
      })
    }
    return cards
  }

  // NEW — flattened, per-occurrence fixed/BNPL payments for the carousel.
  // Distinct from buildCards(), which aggregates occurrences into one card per expense.
  // This returns one entry per individual future occurrence, chronologically ordered,
  // mixing plain fixed expenses and BNPL payments together (per design decision).
  function buildFixedOccurrences() {
    type PaymentItem = {
      name: string, date: string, amountCents: number,
      isLayby: boolean, icon: string, subLabel: string,
    }
    const items: PaymentItem[] = []
    const t = today()

    for (const exp of rawExpenses) {
      if ((exp.mode ?? 'fixed') !== 'fixed') continue
      const occs = occurrencesOf(toEngineExpenses([exp])[0], activeCycle.startDate, activeCycle.endDate)
      if (!occs.length) continue
      const isLayby = !!exp.lay_by_id
      const sortedVersions = [...(exp.expense_amount_versions ?? [])].sort(byOldest)
      const layby = isLayby ? rawLayBys.find((l: any) => l.id === exp.lay_by_id) : null
      // A one-cycle amount is a total for the cycle; spread it over the
      // payments in it, with any leftover cent on the last one.
      const override = isLayby ? null : overrideFor(exp.id, activeCycle.startDate)
      const perOverride = override ? Math.floor(override.amount_cents / occs.length) : 0

      for (const occDate of occs) {
        if (occDate < t) continue // only upcoming occurrences count as "remaining"

        let amountCents: number
        let subLabel: string
        if (isLayby) {
          const match = sortedVersions.find((sv: any) => sv.effective_from === occDate)
          amountCents = match?.amount_cents ?? 0
          const idx = sortedVersions.findIndex((sv: any) => sv.effective_from === occDate)
          const totalPayments = layby?.payments_total ?? sortedVersions.length
          subLabel = `payment ${idx >= 0 ? idx + 1 : '?'} of ${totalPayments}`
        } else if (override) {
          const isLast = occDate === occs[occs.length - 1]
          amountCents = isLast ? override.amount_cents - perOverride * (occs.length - 1) : perOverride
          subLabel = 'this cycle only'
        } else {
          const v = versionForDate(exp.expense_amount_versions, occDate)
          amountCents = v?.amount_cents ?? 0
          subLabel = 'fixed'
        }

        items.push({
          name: exp.name,
          date: occDate,
          amountCents,
          isLayby,
          icon: exp.icon || (isLayby ? 'gift' : guessIcon(exp.name)),
          subLabel,
        })
      }
    }

    items.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
    return items
  }

  const varExpensesInCycle = rawExpenses
    .filter(e => e.mode === 'variable')
    .map(exp => {
      // End date included, as everywhere else: an estimate that has stopped
      // isn't asked about at close.
      const occs = occurrencesOf(toEngineExpenses([exp])[0], activeCycle.startDate, activeCycle.endDate)
      if (!occs.length) return null
      // A figure confirmed during the cycle beats the estimate.
      const override = overrideFor(exp.id, activeCycle.startDate)
      const estimatedCents = override ? override.amount_cents : amountsOn(exp.expense_amount_versions, occs).total
      return { id: exp.id, name: exp.name, estimatedCents }
    })
    .filter(Boolean) as { id: string, name: string, estimatedCents: number }[]

  

  const confirmedVarTotalCents = varExpensesInCycle.reduce((sum, e) =>
    sum + Math.round(parseFloat(closeVarActuals[e.id] || '0') * 100), 0)
  const closeRealCents = Math.round(parseFloat(closeRealBalance || '0') * 100)
  // A real balance can be $0 or overdrawn, so "entered" is about the field,
  // not about the number being positive. The old > 0 check blocked both.
  const closeBalanceEntered = closeRealBalance.trim() !== '' && !isNaN(parseFloat(closeRealBalance))

  // The pay for the NEXT cycle lands the night before it starts. If it's
  // already sitting in the balance being entered, hold it back so the next
  // cycle opens pre-pay — the engine then counts it as income on payday.
  const nextCycleStartDate = addOneDay(activeCycle.endDate)
  // A one-cycle amount set for next cycle's pay wins over the usual amount.
  const nextPayOverride    = primaryIncome ? incomeOverrideFor(primaryIncome.id, nextCycleStartDate) : null
  const scheduledPayCents  = primaryIncome
    ? (nextPayOverride?.amount_cents ?? versionForDate(primaryIncome.income_amount_versions, nextCycleStartDate)?.amount_cents ?? 0)
    : 0
  const payDueLabel       = parseDate(nextCycleStartDate).toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short' })
  // What "Yes" would do, shown on the option before it is chosen.
  const yesPayCents       = Math.round(parseFloat(closePayAmount || '0') * 100)
  const yesOpenCents      = closeRealCents - yesPayCents
  const payLandedCents    = closePayLanded ? yesPayCents : 0
  const adjustedRealCents = closeRealCents - payLandedCents
  const unaccountedCents  = closeBalanceEntered ? adjustedRealCents - activeCycle.committedClosingBalanceCents : 0

  const laybyTotalCents      = Math.round(parseFloat(laybyTotal || '0') * 100)
  const laybyCountNum        = parseInt(laybyPayments || '0', 10) || 0
  const laybyDates           = computeLaybySchedule(laybyFirstDate, laybyFrequency, laybyCountNum)
  const laybyPerPaymentCents = laybyCountNum > 0 ? Math.floor(laybyTotalCents / laybyCountNum) : 0
  const laybyRemainderCents  = laybyTotalCents - laybyPerPaymentCents * laybyCountNum
  const laybyEndDate         = laybyDates[laybyDates.length - 1]

  function openEdit(cd: any) {
    setEditCard(cd); setEditScope(null); setEditStep(0)
    // Start from what this cycle actually has, per payment.
    const nowPer = cd.occCount > 0 ? Math.round(cd.totalCents / cd.occCount) : cd.unitCents
    setEditAmount(nowPer ? String(nowPer / 100) : '')
    setEditError('')
  }
  function openVar(cd: any) {
    setVarCard(cd)
    // The whole cycle's figure: a confirmed one if there is one, else the estimate.
    setVarAmount(cd.totalCents ? String(cd.totalCents / 100) : '')
    setVarAlsoUsual(false)
    setVarError('')
  }
  function openClose() {
    const initVars: Record<string, string> = {}
    for (const e of varExpensesInCycle) initVars[e.id] = String(e.estimatedCents / 100)
    setCloseVarActuals(initVars)
    setClosePayLanded(null)
    setClosePayAmount(scheduledPayCents ? String(scheduledPayCents / 100) : '')
    setCloseRealBalance(''); setCloseStep(0); setCloseOpen(true)
  }

  function openAddToCycle() {
    setAddType(null); setAddStep(0)
    setOneoffName(''); setOneoffAmount(''); setOneoffDate(activeCycle.startDate)
    setIncomeName(''); setIncomeAmount(''); setIncomeDate(activeCycle.startDate); setIncomeCertain(false)
    setLaybyName(''); setLaybyTotal(''); setLaybyFrequency('fortnightly')
    setLaybyPayments('4'); setLaybyFirstDate('')
    setAddError(''); setAddOpen(true)
  }
  function closeAddSheet() {
    setAddOpen(false); setAddType(null); setAddStep(0); setAddError('')
  }
  function selectAddType(t: 'oneoff' | 'income' | 'layby') {
    setAddType(t); setAddStep(1); setAddError('')
    if (t === 'income') {
      setIncomeName(''); setIncomeAmount('')
      setIncomeDate(activeCycle.startDate); setIncomeCertain(false)
    }
    if (t === 'layby') {
      setLaybyName(''); setLaybyTotal(''); setLaybyFrequency('fortnightly')
      setLaybyPayments('4'); setLaybyFirstDate(activeCycle.startDate)
    }
  }

  // NEW — open the Salary / recurring income edit sheet
  // A one-off (income or expense) opens its own sheet.
  function openOneOff(cd: any, certain: boolean) {
    setOneOffError(''); setOneOffName(cd.name)
    setOneOffAmt(String(cd.totalCents / 100))
    setOneOffCertain(certain)
    setOneOffItem(cd)
  }

  function openIncomeEdit(cd: any) {
    const src = rawIncome.find((s: any) => s.id === cd.incomeId)
    if (!src) return
    setIncomeEditItem({ ...cd, src })
    setIncomeEditScope(null); setIncomeEditStep(0)
    // Start from what this cycle actually has, per pay.
    const nowPer = cd.occCount > 0 ? Math.round(cd.totalCents / cd.occCount) : cd.unitCents
    setIncomeEditAmount(nowPer ? String(nowPer / 100) : '')
    setIncomeEditFrequency(src.frequency)
    setIncomeEditAnchor(src.anchor_date)
    setIncomeEditError('')
  }

  // Save pay edits — the same two choices as an expense, stored the same way.
  // "Just this cycle" is this cycle's own amount (income_overrides).
  // "From this date onward" is a new dated amount from this cycle.
  // Nothing writes the old amount back at the next cycle's start any more:
  // the engine only ever read the newest amount, so that put-back row made a
  // one-cycle change vanish from the forecast — and it could overwrite a
  // change already made to the next cycle.
  //
  // Frequency and payday aren't versioned (income_sources has no history for
  // them), so they still apply straight away. "Schedule change from a date"
  // is its own branch.
  async function applyIncomeEdit() {
    if (!incomeEditItem) return
    const it = incomeEditItem
    const amountCents = Math.round(parseFloat(incomeEditAmount || '0') * 100)
    const occCount    = Math.max(1, it.occCount ?? 1)
    const shownPer    = Math.round((it.totalCents ?? it.unitCents) / occCount)
    const amountChanged = amountCents > 0 && amountCents !== shownPer
    if (amountChanged && !incomeEditScope) {
      setIncomeEditError('Choose when the new amount applies.'); return
    }
    setIncomeEditSaving(true); setIncomeEditError('')
    try {
      const start = activeCycle.startDate
      if (amountCents > 0 && incomeEditScope === 'occurrence') {
        const cycleTotal = amountCents * occCount
        // Back to the usual amount removes the exception rather than storing
        // one that happens to match.
        if (cycleTotal === it.baseTotalCents) {
          if (it.isOverride) await clearIncomeOverride(it.incomeId, start)
        } else if (amountChanged) {
          await setIncomeOverride(it.incomeId, accountId, start, cycleTotal)
        }
      } else if (amountCents > 0 && incomeEditScope === 'forward') {
        if (amountCents !== it.unitCents) await setIncomeAmountFrom(it.incomeId, start, amountCents)
        // This cycle now follows the new amount. Later one-cycle amounts are
        // kept — they were set on purpose.
        if (it.isOverride) await clearIncomeOverride(it.incomeId, start)
      }

      const freqChanged   = incomeEditFrequency !== incomeEditItem.src.frequency
      const anchorChanged = incomeEditAnchor    !== incomeEditItem.src.anchor_date
      if (freqChanged || anchorChanged) {
        await updateIncomeSource(incomeEditItem.incomeId, { frequency: incomeEditFrequency, anchor_date: incomeEditAnchor })
      }

      setIncomeEditItem(null); reload()
    } catch (e: any) { setIncomeEditError(e.message) }
    finally { setIncomeEditSaving(false) }
  }

  async function saveOneOff() {
    const amountCents = Math.round(parseFloat(oneoffAmount || '0') * 100)
    if (!oneoffName.trim() || !amountCents || !oneoffDate) {
      setAddError('Name, amount and date are required.'); return
    }
    setAddSaving(true); setAddError('')
    try {
      await addExpense(accountId, userId, {
        name: oneoffName.trim(), frequency: 'once', anchorDate: oneoffDate,
        mode: 'fixed', amountCents,
      })
      closeAddSheet(); reload()
    } catch (e: any) { setAddError(e.message) }
    finally { setAddSaving(false) }
  }

  async function saveIncome() {
    const amountCents = Math.round(parseFloat(incomeAmount || '0') * 100)
    if (!incomeName.trim() || !amountCents || !incomeDate) {
      setAddError('Name, amount and date are required.'); return
    }
    setAddSaving(true); setAddError('')
    try {
      await addIncomeSource(accountId, userId, {
        name: incomeName.trim(), frequency: 'once', anchorDate: incomeDate,
        amountCents, isPotential: !incomeCertain,
      })
      closeAddSheet(); reload()
    } catch (e: any) { setAddError(e.message) }
    finally { setAddSaving(false) }
  }

  // Amount changes are written as a NEW version row rather than updated in
  // place. The old code ran an UPDATE filtered only by expense_id /
  // income_source_id — no effective_from — so every version row for the parent
  // was rewritten to the new amount, flattening any history the record had
  // accumulated. Inserting also matches how every other edit path in the app
  // works, and leaves the trail an activity log will want.
  //
  // effective_from is the occurrence's own date, not today: a future-dated
  // one-off written at today's date would be superseded by the original row
  // sitting on the later anchor date, and versionForDate would return the stale
  // amount for the cycle that actually contains the occurrence.
  async function saveOneOffEdits() {
    const amountCents = Math.round(parseFloat(oneOffAmt || '0') * 100)
    if (!oneOffName.trim() || !amountCents) {
      setOneOffError('Name and amount are required.'); return
    }
    setOneOffSaving(true); setOneOffError('')
    try {
      const effectiveFrom = oneOffItem.oneOffDate
      const amountChanged = amountCents !== oneOffItem.unitCents

      if (oneOffItem.oneOffKind === 'income') {
        await updateIncomeSource(oneOffItem.incomeId, { name: oneOffName.trim(), is_potential: !oneOffCertain })
        if (amountChanged) await addIncomeAmount(oneOffItem.incomeId, amountCents, effectiveFrom)
      } else {
        await updateExpense(oneOffItem.expenseId, { name: oneOffName.trim() })
        if (amountChanged) await addExpenseAmount(oneOffItem.expenseId, accountId, amountCents, effectiveFrom)
      }
      setOneOffItem(null); reload()
    } catch (e: any) { setOneOffError(e.message) }
    finally { setOneOffSaving(false) }
  }

  async function deleteOneOff() {
    if (!oneOffItem || oneOffDeleting) return
    setOneOffDeleting(true); setOneOffError('')
    try {
      if (oneOffItem.oneOffKind === 'income') await deactivateIncomeSource(oneOffItem.incomeId)
      else await deactivateExpense(oneOffItem.expenseId)
      setOneOffItem(null); reload()
    } catch (e: any) { setOneOffError(e.message) }
    finally { setOneOffDeleting(false) }
  }

  async function saveLayby() {
    if (!laybyName.trim() || !laybyTotalCents || laybyCountNum <= 0 || !laybyFirstDate) {
      setAddError('Name, total, payments, and first payment date are required.'); return
    }
    setLaybySaving(true); setAddError('')
    try {
      // Same save as a BNPL plan started from the wishlist — see
      // createBnplPlan in repository.ts. The last payment takes the rounding.
      await createBnplPlan(accountId, userId, {
        name: laybyName.trim(),
        frequency: laybyFrequency,
        payments: laybyDates.map((date, i) => ({
          date,
          amountCents: i === laybyDates.length - 1
            ? laybyPerPaymentCents + laybyRemainderCents
            : laybyPerPaymentCents,
        })),
      })

      setLaybyResult({ name: laybyName.trim(), totalCents: laybyTotalCents, perPaymentCents: laybyPerPaymentCents, count: laybyCountNum, endDate: laybyEndDate })
      setAddStep(2)
    } catch (e: any) { setAddError(e.message) }
    finally { setLaybySaving(false) }
  }

  // "Just this cycle" is stored as this cycle's own amount (an override).
  // "From this date onward" is a new amount version. Nothing here writes a
  // version at the NEXT cycle's start any more — that "put the old amount
  // back" row is what used to wipe out a change already made to next cycle.
  async function applyEdit() {
    if (!editScope || !editAmountCents || editSaving) return
    setEditSaving(true); setEditError('')
    try {
      const start = activeCycle.startDate
      if (editScope === 'occurrence') {
        const cycleTotal = editAmountCents * Math.max(1, editCard.occCount ?? 1)
        // Back to the usual amount removes the exception rather than storing
        // one that happens to match.
        if (cycleTotal === editCard.baseTotalCents) await clearExpenseOverride(editCard.expenseId, start)
        else await setExpenseOverride(editCard.expenseId, accountId, start, cycleTotal)
      } else {
        await setExpenseAmountFrom(editCard.expenseId, accountId, start, editAmountCents)
        // This cycle now follows the new amount. Later one-cycle amounts are
        // kept — they were set on purpose.
        if (editCard.isOverride) await clearExpenseOverride(editCard.expenseId, start)
      }
      setEditCard(null); reload()
    } catch (e: any) { setEditError(e.message) }
    finally { setEditSaving(false) }
  }

  // The one close: this cycle's closing balance (next cycle's opening) and
  // the estimates' real amounts, in one database call. Used by both looks.
  async function submitClose(close: { closingCents: number; enteredCents: number; payIn: boolean; actuals: { expense_id: string; actual_amount_cents: number }[] }) {
    const nextStart = addOneDay(activeCycle.endDate)
    const chained   = nextCycleFor(activeCycle.startDate, cyclePay, rawStoredCycles[0]?.start_date)
    const nextEnd   = chained.start === nextStart ? chained.end : cycleEndAt(nextStart, ruleAt(nextStart), 0)
    await closeCycle(accountId, {
      cycleId:        activeCycle.id ?? null,
      closingCents:   close.closingCents,
      projectedCents: activeCycle.committedClosingBalanceCents ?? null,
      nextStart,
      nextEnd,
      actuals:        close.actuals,
      enteredCents:   close.enteredCents,
      payIn:          close.payIn,
    })
  }

  // Journey 10: every missed cycle closes in one call. The earlier ones on their
  // forecast, the last on the real figure; estimates confirmed during a cycle
  // are kept as its actuals, the rest stay unconfirmed.
  async function submitCatchUp(missed: any[], lastCloseCents: number, enteredCents: number | null, payIn: boolean | null) {
    const closes = missed.map((c: any, i: number) => {
      const next = cycles[cycles.indexOf(c) + 1]
      const isLast = i === missed.length - 1
      const actuals = rawExpenses
        .filter((e: any) => e.mode === 'variable')
        .flatMap((e: any) => {
          const ov = overrideFor(e.id, c.startDate)
          if (!ov || !occurrencesOf(toEngineExpenses([e])[0], c.startDate, c.endDate).length) return []
          return [{ expense_id: e.id, actual_amount_cents: ov.amount_cents }]
        })
      return {
        start_date: c.startDate, end_date: c.endDate,
        closing_cents: isLast ? lastCloseCents : c.committedClosingBalanceCents,
        projected_cents: c.committedClosingBalanceCents,
        next_start: next.startDate, next_end: next.endDate,
        on_forecast: !isLast, actuals,
      }
    })
    await catchUp(accountId, missed[0].id, closes, enteredCents, payIn)
  }

  async function applyFreeze() {
    // closeSaving guards a double tap: the button only looked disabled while
    // saving, so a second tap could start a second close.
    if (closeSaving || !closeBalanceEntered || closePayLanded === null) return
    setCloseSaving(true)
    try {
      const actuals = varExpensesInCycle
        .map(e => ({ expense_id: e.id, actual_amount_cents: Math.round(parseFloat(closeVarActuals[e.id] || '') * 100) }))
        .filter(a => Number.isFinite(a.actual_amount_cents))

      // The next cycle's dates come from the engine, counted along the
      // account's own chain of cycles from its first one — so they always
      // match the forecast, and monthly cycles keep their day of the month
      // instead of drifting after February. It still starts the day after
      // this one ends, so the chain never has a gap.
      const nextStart = addOneDay(activeCycle.endDate)
      const chained   = nextCycleFor(activeCycle.startDate, cyclePay, rawStoredCycles[0]?.start_date)
      const nextEnd   = chained.start === nextStart ? chained.end : cycleEndAt(nextStart, ruleAt(nextStart), 0)

      // One call, one transaction — see closeCycle in repository.ts.
      //
      // The balance passed is the one with next cycle's pay taken out. It is
      // both this cycle's closing balance and the next one's opening balance.
      await closeCycle(accountId, {
        cycleId:        activeCycle.id ?? null,
        closingCents:   adjustedRealCents,
        // The same figure the close sheet shows as "We projected … before pay".
        projectedCents: activeCycle.committedClosingBalanceCents ?? null,
        nextStart,
        nextEnd,
        actuals,
        enteredCents:   closeRealCents,
        payIn:          closePayLanded,
      })

      setCloseFrozen(true)
      setTimeout(() => {
        setCloseOpen(false)
        setCloseFrozen(false)
        reload()
      }, 1500)
    } catch (e: any) {
      console.error(e)
      // Nothing was saved, so the same close can simply be tried again.
      alert('Could not close this cycle, so nothing was changed. You can try again.\n\n' + e.message)
    } finally {
      setCloseSaving(false)
    }
  }

  // A confirmed figure is this cycle's own amount. The estimate is left
  // alone, so next cycle goes back to it without anything being written there.
  async function applyConfirm() {
    if (!varAmountCents || varSaving) return
    setVarSaving(true); setVarError('')
    try {
      const start = activeCycle.startDate
      await setExpenseOverride(varCard.expenseId, accountId, start, varAmountCents)
      // Optionally the real figure becomes the usual estimate from this cycle
      // on. The override stays, so this cycle still shows as confirmed.
      if (varAlsoUsual) {
        const per = Math.round(varAmountCents / Math.max(1, varCard.occCount ?? 1))
        await setExpenseAmountFrom(varCard.expenseId, accountId, start, per)
      }
      setVarCard(null); reload()
    } catch (e: any) { setVarError(e.message) }
    finally { setVarSaving(false) }
  }

  function entriesForExpenseInCycle(expenseId: string) {
    return rawBudgetEntries.filter(e =>
      e.expense_id === expenseId &&
      e.spent_date >= activeCycle.startDate &&
      e.spent_date <= activeCycle.endDate
    )
  }
  function toggleQuickAdd(expenseId: string) {
    setOpenQuickAdd(prev => prev === expenseId ? null : expenseId)
    setQuickAddAmount('')
    setQaPlace(null); setQaWhere(''); setQaNote(null); setQaYesterday(false)
  }

  /* ── places ── */
  function payeeName(id: string | null | undefined) {
    if (!id) return null
    return rawPayees.find((p: any) => p.id === id)?.name ?? null
  }
  // The places you use most for THIS budget, so Groceries offers
  // supermarkets and Fuel offers petrol stations.
  function placesFor(expenseId: string) {
    const counts: Record<string, number> = {}
    for (const e of rawBudgetEntries) {
      if (e.expense_id !== expenseId || !e.payee_id) continue
      counts[e.payee_id] = (counts[e.payee_id] ?? 0) + 1
    }
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([id, n]) => ({ id, n, name: payeeName(id) }))
      .filter(p => p.name)
      .slice(0, 4)
  }
  // What an entry is called in the log: the place, else the note, else an old
  // label that meant something. "Quick add" was a placeholder, not a name.
  function entryTitle(e: any) {
    const legacy = e.label && e.label !== 'Quick add' ? e.label : null
    return payeeName(e.payee_id) ?? e.note ?? legacy ?? 'Spend'
  }
  function entrySub(e: any) {
    return e.payee_id && e.note ? e.note : null
  }

  // Yesterday only when it's still inside this cycle — otherwise the spend
  // would land in a cycle that may already be closed.
  const yesterdayStr = formatDate(addDays(parseDate(today()), -1))
  const yesterdayInCycle = yesterdayStr >= activeCycle.startDate

  async function saveQuickAdd(expenseId: string, expenseName: string) {
    const cents = Math.round(parseFloat(quickAddAmount || '0') * 100)
    if (!cents || qaSaving) return
    setQaSaving(true)
    try {
      let payeeId = qaPlace
      if (!payeeId && qaWhere.trim()) {
        const p = await findOrCreatePayee(accountId, qaWhere)
        payeeId = p?.id ?? null
      }
      const when = qaYesterday && yesterdayInCycle ? yesterdayStr : today()
      const row = await addBudgetSpendEntry(accountId, expenseId, cents, '', when, { payeeId, note: qaNote })
      const where = payeeId ? (payeeName(payeeId) ?? qaWhere.trim()) : null
      setUndoEntry({
        id: row.id,
        text: `${where ? where + ' · ' : ''}${fmt(cents, false)} added to ${expenseName}`,
      })
      setOpenQuickAdd(null); setQuickAddAmount('')
      setQaPlace(null); setQaWhere(''); setQaNote(null); setQaYesterday(false)
      reload()
    } catch (e: any) { alert('Could not log spend: ' + e.message) }
    finally { setQaSaving(false) }
  }
  async function undoLastEntry() {
    if (!undoEntry) return
    const id = undoEntry.id
    setUndoEntry(null)
    try { await deleteBudgetSpendEntry(id); reload() }
    catch (e: any) { alert('Could not undo: ' + e.message) }
  }

  function openLog(cd: any) { setLogItem(cd); setEditingEntryId(null) }
  function closeLog() { setLogItem(null); setEditingEntryId(null) }
  function startEditEntry(entry: any) {
    setEditingEntryId(entry.id)
    setEditEntryAmount(String(entry.amount_cents / 100))
    setEditEntryPlace(payeeName(entry.payee_id) ?? '')
    setEditEntryNote(entry.note ?? (entry.label && entry.label !== 'Quick add' && !entry.payee_id ? entry.label : ''))
  }
  async function saveEditEntry(entry: any) {
    const cents = Math.round(parseFloat(editEntryAmount || '0') * 100)
    if (!cents) return
    try {
      const p = editEntryPlace.trim() ? await findOrCreatePayee(accountId, editEntryPlace) : null
      await updateBudgetSpendEntry(entry.id, cents, '', { payeeId: p?.id ?? null, note: editEntryNote })
      setEditingEntryId(null); reload()
    } catch (e: any) { alert('Could not update entry: ' + e.message) }
  }
  async function deleteEntry(entry: any) {
    try { await deleteBudgetSpendEntry(entry.id); reload() }
    catch (e: any) { alert('Could not delete entry: ' + e.message) }
  }

  const cards        = buildCards()
  const incomeCards  = cards.filter(c => c.iconClass === 'inc' || c.iconClass === 'pot')
  const fixedCards   = cards.filter(c => c.iconClass === 'fix')
  const varCards     = cards.filter(c => c.iconClass === 'var')
  const budgetCards  = cards.filter(c => c.iconClass === 'base')
  const incomeTotalCents = incomeCards.filter(c => !c.ghost).reduce((s, c) => s + (c.totalCents ?? 0), 0)
  const fixedTotalCents  = fixedCards.reduce((s, c) => s + (c.totalCents ?? 0), 0)
  const varTotalCents    = varCards.reduce((s, c) => s + (c.totalCents ?? 0), 0)
  // Past roughly three months the projection is built entirely on today's
  // income and expenses. Drawing it as firmly as next fortnight would claim
  // more than the app knows, so it fades.
  const farFromIdx = currentIdx + 7

  const budgetTotalCents = budgetCards.reduce((s, c) => s + (c.totalCents ?? 0), 0)

  // Budgets set higher than you ever actually spend make every cycle look
  // tighter than it is, and push wishlist items out of reach for no real
  // reason. The app does not quietly start forecasting on averages — a budget
  // is a ceiling — it just says when the ceiling no longer matches reality.
  const baselineAll    = baselineChecks(rawExpenses, rawBudgetEntries, rawStoredCycles)
  const baselineAdvice = baselineAll.filter(b => !dismissedBaseline.includes(b.expenseId))
  // ── credit line for the focused cycle ──────────────────────────────
  // Derived from the cycle result, not from buildCards(): a credit payment is
  // not an expense row, so it never enters the `cards` array. Rendering it as
  // its own section keeps that distinction visible rather than disguising a
  // derived value as a stored one.
  const creditPaymentCents = activeCycle.creditPaymentCents ?? 0
  const creditMinimumCents = activeCycle.creditMinimumCents ?? 0
  const creditExtraCents   = activeCycle.creditExtraCents ?? 0
  const creditLeftCents    = activeCycle.creditClosingBalanceCents ?? 0
  // ── savings for this cycle ────────────────────────────────────────
  // The amounts come from the engine, which derives them from each goal. This
  // just works out progress and state for display.
  const savingsLines = (activeCycle.savingsLines ?? []) as any[]
  const savingsTotalCents = activeCycle.savingsTotalCents ?? 0
  const showSavings = !activeCycle.isHistorical && savingsLines.length > 0

  function goalRow(goalId: string) {
    return savingsGoals.find((g: any) => g.id === goalId)
  }

  /** What has actually been confirmed, or a corrected figure if one was given. */
  function savedSoFar(goalId: string): number {
    // The same sum the forecast uses (lib/savings), so the two can't disagree.
    return savedSoFarCents(goalRow(goalId), savingsDone, forecastRows?.savingsOverrideRows ?? [])
  }

  /** A goal's or a pot's "$X of $Y" and how far along it is, for its Cycle row. */
  function progressOf(goal: any): { sub: string; progress: number } | null {
    if (!goal.expense_id) {
      const have = savedSoFar(goal.id)
      return goal.target_cents > 0 ? { sub: `${fmt(have, false)} of ${fmt(goal.target_cents, false)}`, progress: have / goal.target_cents } : null
    }
    const row = rawExpenses.find((e: any) => e.id === goal.expense_id)
    if (!row) return null
    const exp = toEngineExpenses([row])[0]
    const { heldCents: have, next } = potToday(goal, exp, savingsDone, forecastRows?.savingsOverrideRows ?? [], today())
    if (!next || next.cents <= 0) return null
    return { sub: `${fmt(have, false)} of ${fmt(next.cents, false)} · due ${dayMonth(parseDate(next.date))}`, progress: have / next.cents }
  }

  function isSetAside(goalId: string): boolean {
    return savingsDone.some((c: any) =>
      c.savings_goal_id === goalId && c.cycle_start === activeCycle.startDate)
  }

  /** Where the plan says you should be by now — the tick on the progress bar. */
  function planSaysBy(goalId: string): number {
    const g = goalRow(goalId)
    if (!g) return 0
    const start = parseDate(g.start_cycle_start).getTime()
    const here  = parseDate(activeCycle.startDate).getTime()
    const days = Math.max(1,
      Math.round((parseDate(activeCycle.endDate).getTime() -
                  parseDate(activeCycle.startDate).getTime()) / 86400000) + 1)
    const elapsed = Math.max(0, Math.round((here - start) / 86400000 / days))
    return Math.min(g.target_cents, elapsed * g.per_cycle_cents)
  }

  // Shown whenever a committed card still has a balance, even in a cycle
  // with nothing planned — that is where you would choose to pay anyway.
  const showCredit = !activeCycle.isHistorical
    && (creditPaymentCents > 0 || (activeCycle.creditOpeningBalanceCents ?? 0) > 0)

  // The card with the plan in force for this cycle written into its plan
  // columns: a plan set from a later date (credit_plan_versions) takes over
  // when its cycle comes. Everything below that describes the plan reads it.
  const creditPlanCard = rawCredit && forecastRows
    ? cardWithPlanOn(rawCredit, forecastRows.creditPlanRows ?? [], activeCycle.startDate)
    : rawCredit

  // Does the committed card plan still fit? Committing stores the extra as a
  // number, and the forecast keeps moving. Same check, same inputs as the
  // Credit page (committedPlanCheck), so the two can never disagree.
  const creditPlanCheck = rawCredit?.strategy_committed && forecastRows
    ? committedPlanCheck(
        creditPlanCard,
        projectFromRows({ ...forecastRows, creditCard: null, creditOverrideRows: [] }, floorCents, 24),
        floorCents,
        confirmedPaymentsFrom(forecastRows.creditPaymentRows)
      )
    : null
  // Progress is against the balance when the strategy was committed, not the
  // original purchase — a revolving balance has no single starting point.
  const creditPct = rawCredit?.current_balance_cents
    ? Math.min(100, Math.max(0, Math.round((1 - creditLeftCents / rawCredit.current_balance_cents) * 100)))
    : 0

  // ── credit: what state is this cycle's payment in? ────────────────
  // Three states, and only one action is ever offered:
  //   before the due date  -> adjust
  //   due date passed      -> confirm it went out
  //   confirmed            -> nothing, and the cycle is locked
  const creditCycleDays = activeCycle.endDate && activeCycle.startDate
    ? Math.round((parseDate(activeCycle.endDate).getTime() - parseDate(activeCycle.startDate).getTime()) / 86400000) + 1
    : 14

  const creditDueDate = rawCredit ? dueDateInCycle(rawCredit, activeCycle.startDate, creditCycleDays) : null
  const creditIsPaid  = creditPaid.some((p: any) => p.cycle_start === activeCycle.startDate)
  const creditDuePassed = !!creditDueDate && creditDueDate < today()
  const creditState: 'before' | 'due' | 'paid' =
    creditIsPaid ? 'paid' : creditDuePassed ? 'due' : 'before'

  // ── this cycle's choice ────────────────────────────────────────
  // The plan (Credit page) decides every cycle by default; any single cycle
  // can be changed here to the minimum, whatever is spare, or your own
  // amount. A change here is for this cycle only.
  const planMode = creditPlanCard ? planModeOf(creditPlanCard) : 'minimum'
  const extraOnDueOnly = !!rawCredit && isMonthlyCard(rawCredit) && rawCredit.extra_timing === 'due_cycle'
  // Does the plan's extra go out in this cycle? Not in a cycle without the
  // due date when the user chose to pay extra once a month.
  const planExtraHere = !extraOnDueOnly || !!creditDueDate
  const cycleOverride = (forecastRows?.creditOverrideRows ?? [])
    .find((o: any) => o.cycle_start === activeCycle.startDate) ?? null
  const projectedCycles = cycles.filter((c: any) => !c.isHistorical)

  // ── spare: the most this cycle can pay without breaking the floor later ──
  // Not simply "what this cycle has above the floor". On a set-extra or
  // minimum plan, later cycles still need the money that builds up above the
  // floor — sweeping it all now overdrew the account a few cycles later. A
  // payment made now lowers every later cycle by the same amount, so the
  // most it can grow is the smallest headroom from here to the end of the
  // forecast. On a spare plan that headroom is zero, so spare = the plan.
  //
  // Shown as "most that fits", the right end of the sheet's slider. Close to
  // the Credit page's "max that fits", but NOT its "Whatever's spare" figure:
  // that one is what this cycle would pay if EVERY cycle paid spare, where
  // later cycles shrink to make room. This one keeps your plan for them.
  const creditFromIdx = projectedCycles.findIndex((c: any) => c.startDate === activeCycle.startDate)
  const creditHeadroomCents = creditFromIdx >= 0
    ? Math.min(...projectedCycles.slice(creditFromIdx).map((c: any) => c.committedClosingBalanceCents - floorCents))
    : 0
  const creditOwedBeforePayCents = creditLeftCents + creditPaymentCents
  const creditSpareCents = Math.max(
    creditMinimumCents,
    Math.min(creditOwedBeforePayCents, creditPaymentCents + creditHeadroomCents)
  )

  // A preview is the real forecast with this cycle's choice swapped in — the
  // same trick as the budget preview — so it can never disagree with what
  // saving would do, including what a spare plan does in later cycles.
  function creditPreview(row: any | null): any[] {
    if (!forecastRows) return []
    const others = (forecastRows.creditOverrideRows ?? [])
      .filter((o: any) => o.cycle_start !== activeCycle.startDate)
    return projectFromRows(
      { ...forecastRows, creditOverrideRows: row ? [...others, row] : others },
      floorCents, projectedCycles.length
    )
  }
  function paymentHere(preview: any[]): number {
    return preview.find((c: any) => c.startDate === activeCycle.startDate)?.creditPaymentCents ?? 0
  }

  // ── the amount for this cycle: one number, one slider ──
  // Left end: the minimum. Right end: the most that fits (creditSpareCents).
  // A tick marks the plan. Anything else is a one-cycle amount.
  const planPreview   = adjOpen ? creditPreview(null) : []
  const planHereCents = paymentHere(planPreview)
  const adjPayCents   = Math.max(0, Math.round((parseFloat(adjPayStr) || 0) * 100))
  // Within a dollar of the plan counts as the plan: the slider moves in
  // whole dollars and the plan often has cents.
  const adjIsPlan     = Math.abs(adjPayCents - planHereCents) < 100
  // Planning less than the minimum is not offered: it is the card agreement.
  // What actually went out is recorded when the payment is confirmed.
  const adjTooLow     = !adjIsPlan && adjPayCents < creditMinimumCents
  const adjOverMax    = !adjIsPlan && adjPayCents > creditSpareCents + 50
  function adjRow(): any | null {
    if (adjIsPlan) return null
    return { cycle_start: activeCycle.startDate, extra_cents: Math.max(0, adjPayCents - creditMinimumCents), choice: 'extra' }
  }
  const adjPreview    = !adjOpen ? [] : adjIsPlan ? planPreview : creditPreview(adjRow())
  // The slider's range and where the plan sits on it.
  const sliderMin = creditMinimumCents
  const sliderMax = Math.max(sliderMin + 100, creditSpareCents)
  const sliderPct = (v: number) => Math.min(100, Math.max(0, (v - sliderMin) / (sliderMax - sliderMin) * 100))
  // The slider moves in whole dollars from the dollar below the minimum, so
  // dragging gives $418, not $418.10. It never goes under the minimum itself.
  const sliderFloor = Math.floor(sliderMin / 100) * 100
  // An amount as the field shows it: whole dollars as "418", cents as "498.72".
  const payStr = (c: number) => (c % 100 === 0 ? String(c / 100) : (c / 100).toFixed(2))
  const planPct   = sliderPct(planHereCents)
  // What a confirmed payment recorded, for the paid state.
  const creditPaidRow = creditPaid.find((p: any) => p.cycle_start === activeCycle.startDate)
  const creditPaidCents = creditPaidRow?.amount_cents ?? creditPaymentCents

  // Your account, cycle by cycle, under the choice — from this cycle on.
  const CREDIT_BARS = 18
  const adjFrom = adjPreview.findIndex((c: any) => c.startDate === activeCycle.startDate)
  const adjShown: any[] = adjFrom >= 0 ? adjPreview.slice(adjFrom, adjFrom + CREDIT_BARS) : []
  const creditBankSeries: number[] = adjShown.map((c: any) => c.committedClosingBalanceCents)
  const creditWorstBank = creditBankSeries.length ? Math.min(...creditBankSeries) : 0
  const creditWorstIdx  = creditBankSeries.indexOf(creditWorstBank)
  const creditBaseYear  = baseYearOf(cycles)

  // When the card clears, and the interest over the forecast, under the
  // choice and as things stand — over the same cycles, so they compare.
  function clearedIn(list: any[]): any | null {
    return list.find((c: any) => (c.creditOpeningBalanceCents ?? 0) > 0 && (c.creditClosingBalanceCents ?? 0) <= 0) ?? null
  }
  function interestIn(list: any[]): number {
    return list.reduce((sum: number, c: any) => sum + (c.creditInterestCents ?? 0), 0)
  }
  // Compared with the PLAN (no choice for this cycle), not with whatever this
  // cycle currently holds — "1 cycle later than your plan" says plainly that
  // a one-cycle change only moves the payoff by a little.
  const planFrom = planPreview.findIndex((c: any) => c.startDate === activeCycle.startDate)
  const planAhead: any[] = planFrom >= 0 ? planPreview.slice(planFrom) : []
  const adjAhead: any[] = adjFrom >= 0 ? adjPreview.slice(adjFrom) : []
  const adjCleared = clearedIn(adjAhead)
  const planCleared = clearedIn(planAhead)
  const clearedShift = adjCleared && planCleared
    ? adjAhead.indexOf(adjCleared) - planAhead.indexOf(planCleared)
    : null
  const adjInterestDiff = interestIn(adjAhead) - interestIn(planAhead)

  /* ── savings actions ──────────────────────────────────────────────
   * Unlike a credit payment there is no due date — you can move savings any
   * day of the cycle — so "set aside" is offered straight away rather than
   * waiting for a date to pass.
   */
  async function toggleSetAside(goalId: string) {
    setSavBusy(true)
    try {
      if (isSetAside(goalId)) {
        await unconfirmSavingsContribution(goalId, activeCycle.startDate)
      } else {
        // A pot for a bill changes amount cycle to cycle, so record what this
        // cycle set aside. A goal's amount is known from the goal.
        const line = savingsLines.find((l: any) => l.goalId === goalId)
        await confirmSavingsContribution(goalId, accountId, activeCycle.startDate,
          line?.expenseId ? line.amountCents : null)
      }
      reload()
    } catch (e: any) { alert('Could not update: ' + e.message) }
    finally { setSavBusy(false) }
  }

  function openSavAdjust(goal: any) {
    const line = savingsLines.find((l: any) => l.goalId === goal.id)
    setSavAdjAmount(String((line?.amountCents ?? goal.per_cycle_cents) / 100))
    setSavAdjScope('once')
    setSavAdjust(goal)
  }

  async function saveSavAdjust() {
    if (!savAdjust) return
    const cents = Math.max(0, Math.round(parseFloat(savAdjAmount || '0') * 100))
    setSavBusy(true)
    try {
      if (savAdjScope === 'always') {
        // New standing amount. Clear this cycle's exception too, or the old
        // one-off would override the plan you just set.
        // Fix earlier confirmed cycles at what they count for now first, or the
        // new amount would rewrite what's already saved (found 24 Nov 2026).
        for (const c of unstamped({ savingsContributionRows: savingsDone, savingsOverrideRows: forecastRows?.savingsOverrideRows ?? [] }, savAdjust))
          await confirmSavingsContribution(savAdjust.id, accountId, c.cycle_start, c.amount_cents)
        await updateSavingsGoal(savAdjust.id, { per_cycle_cents: cents })
        await clearSavingsOverride(savAdjust.id, activeCycle.startDate)
      } else if (cents === savAdjust.per_cycle_cents) {
        await clearSavingsOverride(savAdjust.id, activeCycle.startDate)
      } else {
        await setSavingsOverride(savAdjust.id, accountId, activeCycle.startDate, cents)
      }
      setSavAdjust(null); reload()
    } catch (e: any) { alert('Could not save: ' + e.message) }
    finally { setSavBusy(false) }
  }

  function openSavFix(goal: any) {
    setSavFixAmount(String(savedSoFar(goal.id) / 100))
    setSavFixTotal(goal)
  }

  async function saveSavFix() {
    if (!savFixTotal) return
    const cents = Math.max(0, Math.round(parseFloat(savFixAmount || '0') * 100))
    setSavBusy(true)
    try {
      // A correction is a statement about reality, so it wins over the ticks.
      await updateSavingsGoal(savFixTotal.id, {
        adjusted_total_cents: cents,
        adjusted_at: new Date().toISOString(),
      })
      setSavFixTotal(null); setSavTarget(null); reload()
    } catch (e: any) { alert('Could not save: ' + e.message) }
    finally { setSavBusy(false) }
  }

  async function stopSaving(goal: any) {
    setSavBusy(true)
    try {
      await updateSavingsGoal(goal.id, { status: 'cancelled' })
      setSavTarget(null); reload()
    } catch (e: any) { alert('Could not stop: ' + e.message) }
    finally { setSavBusy(false) }
  }

  async function completeGoal(goal: any) {
    setSavBusy(true)
    try {
      await updateSavingsGoal(goal.id, { status: 'completed' })
      setSavTarget(null); reload()
    } catch (e: any) { alert('Could not close: ' + e.message) }
    finally { setSavBusy(false) }
  }

  // One sheet for everything about this cycle's card payment. Opens on what
  // the cycle is doing now.
  function openCreditAdjust() {
    setAdjPayStr(payStr(creditPaymentCents))
    setAdjOpen(true)
  }

  async function saveCreditAdjust() {
    if (!rawCredit || adjTooLow) return
    const row = adjRow()
    // The plan, or an amount the plan already pays here: nothing to keep,
    // so drop any exception rather than storing a copy of the plan.
    const standing = creditPlanCard.strategy_extra_cents ?? 0
    const sameAsPlan = !row ||
      (row.extra_cents === 0 && (planMode === 'minimum' || !planExtraHere)) ||
      (planMode === 'extra' && planExtraHere && row.extra_cents === standing)
    setAdjSaving(true)
    try {
      if (sameAsPlan) {
        if (cycleOverride) await clearCreditExtraOverride(rawCredit.id, activeCycle.startDate)
      } else {
        await setCreditExtraOverride(rawCredit.id, accountId, activeCycle.startDate, row.extra_cents, row.choice)
      }
      setAdjOpen(false)
      reload()
    } catch (e: any) {
      alert('Could not save: ' + e.message)
    } finally { setAdjSaving(false) }
  }

  // From the sheet to one of the two small sheets it links to.
  function sheetToConfirm() { setAdjOpen(false); openConfirmPay() }
  function sheetToBalance() { setAdjOpen(false); openCardBalance() }

  // Confirming asks what actually went out, prefilled with the plan. That
  // amount is what the forecast uses for this cycle from then on.
  function openConfirmPay() {
    setPayConfStr(String(creditPaymentCents / 100))
    setPayConfOpen(true)
  }
  async function markCreditPaid() {
    if (!rawCredit) return
    const cents = Math.round(parseFloat(payConfStr || '') * 100)
    if (!Number.isFinite(cents) || cents < 0) return
    setCardSaving(true)
    try {
      await confirmCreditPayment(rawCredit.id, accountId, activeCycle.startDate, cents)
      setPayConfOpen(false)
      reload()
    } catch (e: any) { alert('Could not confirm: ' + e.message) }
    finally { setCardSaving(false) }
  }

  // What the card should owe today, by the forecast. Saved alongside the
  // balance you type, so "predicted vs real" on the Credit page compares the
  // same day rather than the start of the cycle.
  function predictedCardToday(): number {
    if (!rawCredit) return 0
    return predictedBalanceOn(
      rawCredit, activeCycle.creditOpeningBalanceCents ?? 0, activeCycle.startDate,
      creditCycleDays, today(), creditPaymentCents,
      confirmedPaymentsFrom(creditPaid)
    )
  }
  function openCardBalance() {
    setCardBalStr(String(predictedCardToday() / 100))
    setCardBalOpen(true)
  }
  async function saveCardBalance() {
    if (!rawCredit) return
    const cents = Math.round(parseFloat(cardBalStr || '') * 100)
    if (!Number.isFinite(cents) || cents < 0) return
    setCardSaving(true)
    try {
      await addCreditSnapshot(rawCredit.id, accountId, cents, today(), 'manual', predictedCardToday())
      setCardBalOpen(false)
      reload()
    } catch (e: any) { alert('Could not update balance: ' + e.message) }
    finally { setCardSaving(false) }
  }

  async function undoCreditPaid() {
    if (!rawCredit) return
    try {
      await unconfirmCreditPayment(rawCredit.id, activeCycle.startDate)
      reload()
    } catch (e: any) { alert('Could not undo: ' + e.message) }
  }

  const aboveFloor   = activeCycle.committedClosingBalanceCents - floorCents
  const status       = cycleStatus(activeIdx)
  // Spend logging and 'behind plan' describe real money, so they belong to
  // the current cycle only. Future cycles show the plan; closed ones show
  // what was logged, read-only.
  const isCurrentCycle = status === 'now'
  const isFutureCycle  = status === 'future' || status === 'low'
  // Budget amounts can be planned on any cycle that isn't closed.
  const canEditBudget  = status !== 'past'

  function openBudEdit(cd: any) {
    setOpenQuickAdd(null)
    setBudEdit({ expenseId: cd.expenseId, val: String(cd.totalCents / 100), scope: 'once' })
  }

  async function saveBudEdit(cd: any, valCents: number, perCents: number) {
    if (!budEdit) return
    setBudSaving(true)
    try {
      const start = activeCycle.startDate
      if (budEdit.scope === 'once') {
        // Setting it back to the usual amount removes the exception rather
        // than storing one that happens to match.
        if (valCents === cd.baseTotalCents) await clearExpenseOverride(cd.expenseId, start)
        else await setExpenseOverride(cd.expenseId, accountId, start, valCents)
      } else {
        await setExpenseAmountFrom(cd.expenseId, accountId, start, perCents)
        // This cycle now follows the new amount. Later one-offs are kept —
        // they were set on purpose.
        if (cd.isOverride) await clearExpenseOverride(cd.expenseId, start)
      }
      setBudEdit(null)
      reload()
    } catch (e: any) { alert('Could not change the budget: ' + e.message) }
    finally { setBudSaving(false) }
  }

  /* The editor that opens inside a budget card. The bars are the same
     "Your account, each cycle" view the wishlist and credit sheets use. */
  function budgetEditor(cd: any, spentCents: number) {
    if (!budEdit || budEdit.expenseId !== cd.expenseId) return null
    const valCents = Math.max(0, Math.round((parseFloat(budEdit.val) || 0) * 100))
    const perCents = cd.occCount > 0 ? Math.round(valCents / cd.occCount) : valCents
    const projected = cycles.filter((c: any) => !c.isHistorical)
    const after = forecastRows
      ? previewBudgetChange(forecastRows, floorCents, projected.length, {
          expenseId: cd.expenseId, cycleStart: activeCycle.startDate,
          totalCents: valCents, perOccurrenceCents: perCents, scope: budEdit.scope,
        })
      : []
    const from = after.findIndex(c => c.startDate === activeCycle.startDate)
    const shown = from >= 0 ? after.slice(from, from + 12) : []
    const beforeHere = projected.find((c: any) => c.startDate === activeCycle.startDate)
    const lastIdx = shown.length - 1
    const beforeLast = lastIdx >= 0 ? projected.find((c: any) => c.startDate === shown[lastIdx].startDate) : null
    const dHere = shown[0] && beforeHere ? shown[0].committedClosingBalanceCents - beforeHere.committedClosingBalanceCents : 0
    const dLast = beforeLast ? shown[lastIdx].committedClosingBalanceCents - beforeLast.committedClosingBalanceCents : 0
    const closes = shown.map(c => c.committedClosingBalanceCents)
    const low = closes.length ? Math.min(...closes) : 0
    const lowAt = closes.indexOf(low)
    const top = Math.max(...closes, floorCents * 1.4, 1)
    const belowSpent = isCurrentCycle && valCents < spentCents
    const suggestion = baselineAll.find(b => b.expenseId === cd.expenseId)
    const by = baseYearOf(cycles)
    const signed = (v: number) => (v > 0 ? '+' : '−') + fmt(Math.abs(v), false)

    return (
      <div className="budg-edit" onClick={e => e.stopPropagation()}>
        <div className="pay-controls" style={{ marginTop: 0 }}>
          <div className="pc">
            <div className="stepper">
              <button onClick={() => setBudEdit({ ...budEdit, val: String(Math.max(0, valCents - 1000) / 100) })}>−</button>
              <input className="v" type="number" inputMode="decimal" value={budEdit.val} autoFocus
                onChange={e => setBudEdit({ ...budEdit, val: e.target.value })} />
              <button onClick={() => setBudEdit({ ...budEdit, val: String((valCents + 1000) / 100) })}>+</button>
            </div>
          </div>
        </div>

        {suggestion && suggestion.averageCents !== valCents && (
          <div className="pay-suggest">
            <span className="ps-x">You average <b>{fmt(suggestion.averageCents, false)}</b> over the last {suggestion.cyclesCounted} closed cycles.</span>
            <button onClick={() => setBudEdit({ ...budEdit, val: String(suggestion.averageCents / 100), scope: 'always' })}>use {fmt(suggestion.averageCents, false)}</button>
          </div>
        )}

        <div className="budg-scope">
          <button className={budEdit.scope === 'once' ? 'on' : ''} onClick={() => setBudEdit({ ...budEdit, scope: 'once' })}>
            Just this cycle<small>{fmtDate(activeCycle.startDate)} only</small>
          </button>
          <button className={budEdit.scope === 'always' ? 'on' : ''} onClick={() => setBudEdit({ ...budEdit, scope: 'always' })}>
            From now on<small>changes the baseline</small>
          </button>
        </div>
        {budEdit.scope === 'always' && Math.abs(cd.occCount - 1) > 0.01 && (
          <p className="hint" style={{ marginTop: 6 }}>Saved as {fmt(perCents, false)} a {PERIOD_WORD[cd.frequency] ?? 'period'}, the way this budget is set.</p>
        )}
        {cd.isOverride && budEdit.scope === 'once' && valCents !== cd.baseTotalCents && (
          <button className="budg-reset" onClick={() => setBudEdit({ ...budEdit, val: String(cd.baseTotalCents / 100) })}>
            back to the usual {fmt(cd.baseTotalCents, false)}
          </button>
        )}

        {shown.length > 0 && <>
          <div className="pay-bars-k"><span>Your account, each cycle</span><span>lowest {fmt(low, false)}</span></div>
          <div className="pay-bars">
            {floorCents > 0 && (
              <div className="pay-floor" style={{ bottom: (18 + (floorCents / top) * 52) + 'px' }}>
                <span>floor {fmt(floorCents, false)}</span>
              </div>
            )}
            {closes.map((v, i) => (
              <div key={i}
                className={`pay-bar${v < 0 ? ' breach' : v < floorCents ? ' low' : ''}`}
                style={{ height: Math.max((Math.max(v, 0) / top) * 52, 3) + 'px' }}>
                <span className="pb-x">{cycleTickLabel(shown[i].startDate, by)}</span>
              </div>
            ))}
          </div>
          <div className={`pay-note${low < 0 ? ' bad' : low < floorCents ? ' warn' : ''}`}>
            {low < 0
              ? <>The cycle starting <b>{cycleDateLabel(shown[lowAt].startDate, by)}</b> would go <b>{fmt(-low, false)} overdrawn</b>.</>
              : low < floorCents
                ? <>The cycle starting <b>{cycleDateLabel(shown[lowAt].startDate, by)}</b> drops to <b>{fmt(low, false)}</b>, under your {fmt(floorCents, false)} floor.</>
                : dHere === 0 && dLast === 0
                  ? <>No change yet. The lowest cycle is {fmt(low, false)}.</>
                  : budEdit.scope === 'once'
                    ? <>This cycle closes <b>{signed(dHere)}</b> {dHere > 0 ? 'higher' : 'lower'}, and every cycle after it carries the same {signed(dHere)}.</>
                    : <>This cycle closes <b>{signed(dHere)}</b> {dHere > 0 ? 'higher' : 'lower'}, and the gap grows each cycle: <b>{signed(dLast)}</b> by {cycleDateLabel(shown[lastIdx].startDate, by)}.</>}
          </div>
        </>}

        {belowSpent && (
          <p className="budg-guard">You've already spent {fmt(spentCents, false)} on {cd.name.toLowerCase()} this cycle, so it can't go lower than that.</p>
        )}

        <div className="navrow" style={{ marginTop: 12 }}>
          <button onClick={() => setBudEdit(null)}>Cancel</button>
          <button className="pri" disabled={belowSpent || budSaving}
            style={{ opacity: belowSpent || budSaving ? 0.4 : 1 }}
            onClick={() => saveBudEdit(cd, valCents, perCents)}>
            {budSaving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    )
  }
  const editAmountCents = Math.round(parseFloat(editAmount || '0') * 100)
  const varAmountCents  = Math.round(parseFloat(varAmount  || '0') * 100)

  // NEW — Available-to-spend carousel card calculations
  const fixedOccurrences  = buildFixedOccurrences()
  const nextPayments      = fixedOccurrences.slice(0, 3)
  const budgetSpentSoFarCents = budgetCards.reduce(
    (sum, c) => sum + entriesForExpenseInCycle(c.expenseId).reduce((s: number, e: any) => s + e.amount_cents, 0),
    0
  )
  // Built from the engine's own committedClosingBalanceCents (which already correctly
  // nets every fixed/BNPL payment — past and future — plus the full estimate total)
  // rather than recomputing fixed-remaining by occurrence date, which under-subtracted
  // any fixed/BNPL payment that had already happened earlier in the cycle.
  // We add back the unspent portion of the budget baseline, since "available to spend"
  // only counts budget spend actually logged, not the full baseline.
  // availableToSpendCents needs no change for credit: committedClosingBalanceCents
  // already has the card payment netted out by the engine, so the headline
  // number is correct the moment a strategy is committed.
  const availableToSpendCents = activeCycle.committedClosingBalanceCents + (budgetTotalCents - budgetSpentSoFarCents)
  const daysToNextCycle = daysUntil(addOneDay(activeCycle.endDate))

  const cycleTotalDaysNum = Math.max(1, Math.round(
    (parseDate(activeCycle.endDate).getTime() - parseDate(activeCycle.startDate).getTime()) / 86400000
  ) + 1)
  const cycleDayNum = Math.min(cycleTotalDaysNum, Math.max(1, Math.round(
    (parseDate(today()).getTime() - parseDate(activeCycle.startDate).getTime()) / 86400000
  ) + 1))
  const cycleDayPct = Math.min(100, Math.round((cycleDayNum / cycleTotalDaysNum) * 100))

  const budgetPctRaw = budgetTotalCents > 0 ? Math.round((budgetSpentSoFarCents / budgetTotalCents) * 100) : 0
  const budgetPctClamped = Math.min(100, budgetPctRaw)
  const budgetRingColor = budgetPctRaw >= 100 ? 'var(--floor)' : budgetPctRaw >= 80 ? 'var(--warn)' : 'var(--pos)'

  const OUTER_R = 25, OUTER_C = 2 * Math.PI * OUTER_R
  const INNER_R = 17, INNER_C = 2 * Math.PI * INNER_R
  const outerDashoffset = OUTER_C * (1 - cycleDayPct / 100)
  const innerDashoffset = INNER_C * (1 - budgetPctClamped / 100)

  const certIconBase: CSSProperties = {
    width: 30, height: 30, borderRadius: 9, display: 'grid', placeItems: 'center',
    fontSize: 15, fontWeight: 700, flex: '0 0 auto',
    background: 'var(--pos-s)', color: 'var(--pos)',
  }

  // ── pieces shared by the phone and desktop Cycle layouts ─────────
  const nextPaymentsCard = (
    <div className="cyc-card">
      <div className="cyc-card-hdr">
        <div className="cyc-card-title next">Next payments</div>
      </div>
      {nextPayments.length === 0 && (
        <div style={{ fontSize: 12, color: 'var(--mut)' }}>Nothing scheduled this cycle.</div>
      )}
      {nextPayments.map((p, i) => (
        <div className="np-row" key={i}>
          <div className="np-ic" style={{
            background: p.isLayby ? 'var(--event-s)' : 'var(--acc-s)',
            color: p.isLayby ? 'var(--event)' : 'var(--acc)',
          }}>
            <ExpenseIcon name={p.icon} size={16} />
          </div>
          <div className="np-tx">
            <div className="np-nm">{p.name}</div>
            <div className="np-dt">{fmtDate(p.date)} · {p.subLabel}</div>
          </div>
          <div className="np-amt">{fmt(p.amountCents, false)}</div>
        </div>
      ))}
    </div>
  )

  const availableCard = (
    <div className="cyc-card ring-corner">
      <div className="cyc-card-hdr">
        <div className="cyc-card-title spend">Available to spend</div>
      </div>
      <svg className="ring-svg-dual" width="58" height="58" viewBox="0 0 58 58">
        <circle className="ring-track" cx="29" cy="29" r={OUTER_R} strokeWidth="3" />
        <circle className="ring-fill cyc" cx="29" cy="29" r={OUTER_R} strokeWidth="3"
          strokeDasharray={OUTER_C} strokeDashoffset={outerDashoffset} />
        <circle className="ring-track" cx="29" cy="29" r={INNER_R} strokeWidth="6" />
        <circle className="ring-fill" cx="29" cy="29" r={INNER_R} strokeWidth="6"
          style={{ stroke: budgetRingColor }}
          strokeDasharray={INNER_C} strokeDashoffset={innerDashoffset} />
      </svg>
      <div className="rs-hero">{fmt(availableToSpendCents, false)}</div>
      <div className="rs-sub">next cycle in {daysToNextCycle} days</div>
      <div className="rs-breakdown">
        <div className="rs-line">
          <div className="rs-dot" style={{ background: budgetRingColor }} />
          <div className="rs-line-lbl">Budget tracked</div>
          <div className="rs-line-val">{fmt(budgetSpentSoFarCents, false)} of {fmt(budgetTotalCents, false)}</div>
        </div>
      </div>
    </div>
  )

  const closeBlock = (status === 'now' || status === 'overdue') ? (
    <>
      <button className="closebtn" onClick={openClose}>
        {status === 'overdue' ? 'Close this overdue cycle →' : 'Close this cycle →'}
      </button>
      <div className="closehint">
        {status === 'overdue'
          ? 'This cycle ended already — closing it locks in your real balance and starts the next one.'
          : "Confirms the real balance that becomes next cycle's opening."}
      </div>
    </>
  ) : null

  // The cycle header, every section (each keeps its own open/close
  // accordion) and the add button. Rendered on its own on the phone and
  // Forecast page; beside the glance column on the desktop Cycle page.
  // Logging spend against a budget, inline under its row. Shared by the
  // grouped cards and the new Cycle screen until Journey 5's sheet replaces it.
  function quickAddForm(cd: any) {
      const places = placesFor(cd.expenseId)
      return (
        <div className="qa" onClick={e => e.stopPropagation()}>
          {places.length > 0 && (
            <div className="qa-places">
              {places.map(p => (
                <button key={p.id} type="button" className={`qa-place${qaPlace === p.id ? ' on' : ''}`}
                  onClick={() => { setQaPlace(qaPlace === p.id ? null : p.id); setQaWhere('') }}>
                  {p.name}<small>{p.n}×</small>
                </button>
              ))}
            </div>
          )}
          {!qaPlace && (
            <>
              <input className="qa-where" list={'qa-places-' + cd.expenseId}
                placeholder="Where? (optional)" value={qaWhere}
                onChange={e => setQaWhere(e.target.value)} />
              <datalist id={'qa-places-' + cd.expenseId}>
                {rawPayees.map((p: any) => <option key={p.id} value={p.name} />)}
              </datalist>
            </>
          )}
          <div className="qa-row">
            <span className="pre">{sym}</span>
            <input className="qa-amt" type="number" inputMode="decimal" placeholder="0.00" autoFocus
              value={quickAddAmount} onChange={e => setQuickAddAmount(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') saveQuickAdd(cd.expenseId, cd.name) }} />
            <button className="budg-qa-save" disabled={qaSaving}
              onClick={() => saveQuickAdd(cd.expenseId, cd.name)}>{qaSaving ? '…' : 'Add'}</button>
          </div>
          {qaNote !== null && (
            <input className="qa-where" placeholder="Note (optional)" value={qaNote}
              onChange={e => setQaNote(e.target.value)} />
          )}
          <div className="qa-meta">
            {yesterdayInCycle
              ? <button type="button" onClick={() => setQaYesterday(y => !y)}>{qaYesterday ? 'yesterday' : 'today'} ▾</button>
              : <span>today</span>}
            {qaNote === null && <button type="button" onClick={() => setQaNote('')}>+ note</button>}
          </div>
        </div>
      )
    }

  const cycleBody = (
    <>
    <div className="cyc">
      <div className="cyc-h">
        <div className="ttl">{fmtDate(activeCycle.startDate)} – {fmtDate(activeCycle.endDate)}</div>
        <div className={`stt ${status==='past'?'frozen':status==='overdue'?'low':status}`}>
          {status==='now'?'Current':status==='past'?'Closed':status==='overdue'?'Needs closing':status==='low'?'Near floor':'Forecast'}
        </div>
      </div>
      {variant === 'forecast' && activeIdx !== currentIdx && (
        <button className="back-to-now" onClick={() => setActiveIdx(currentIdx)}>
          ← back to current cycle
        </button>
      )}
      <div className="carry">
        <span className="o">opens <b>{fmt(activeCycle.openingBalanceCents,false)}</b></span>
        <span className="arr">→</span>
        <span className="c">closes <b>{fmt(activeCycle.committedClosingBalanceCents,false)}</b></span>
      </div>
      {floorCents > 0 ? (
        <div className={`nudge${aboveFloor>=0?' ok':''}`}>
          {aboveFloor>=0
            ? <><b>{fmt(aboveFloor,false)}</b> above your floor {status==='past'?'that cycle':'this cycle'}.</>
            : <>{status==='past'?'Closed':'Closes'} <b>{fmt(Math.abs(aboveFloor),false)}</b> below your floor.</>}
        </div>
      ) : activeCycle.committedClosingBalanceCents < 0 ? (
        <div className="nudge">
          {status==='past'?'Closed':status==='overdue'?'Would close':'Closes'} <b>{fmt(Math.abs(activeCycle.committedClosingBalanceCents),false)}</b> negative {status==='past'?'that cycle':'this cycle'}.
        </div>
      ) : null}
    </div>

    {incomeCards.length > 0 && (
      <>
        <div className="section-hdr sh-inc tappable" onClick={() => toggleSec('income')}>
          <span className="sh-label">Money in</span>
          <span className="sh-right">
            <span className="sh-total">+{fmt(incomeTotalCents, false)}</span>
            <span className={`chv${openSecs.income ? ' up' : ''}`}>▾</span>
          </span>
        </div>
        {openSecs.income && (
          <div className="cards">
            {incomeCards.map((cd, i) => (
              <div key={'inc'+i} className={`card${cd.dashed?' dashed':''}${cd.ghost?' ghost':''}`}
                style={{ cursor: 'pointer' }}
                onClick={() => {
                  if (cd.oneOff) {
                    setOneOffError(''); setOneOffName(cd.name)
                    setOneOffAmt(String(cd.totalCents / 100))
                    setOneOffCertain(!(cd.isPotential ?? true))
                    setOneOffItem(cd)
                  } else {
                    openIncomeEdit(cd)
                  }
                }}
              >
                <div className={`ic ${cd.displayIconClass ?? cd.iconClass}`}>{cd.iconSvg ? <ExpenseIcon name={cd.iconSvg} size={20} /> : cd.icon}</div>
                <div className="tx">
                  <div className="nm">{cd.name}{cd.chips.map(([cls, label]: string[], j: number) => (<span key={j} className={`chip ${cls}`} style={chipStyle(cls)}>{label}</span>))}</div>
                  <div className="dt">{cd.detail}</div>
                  <div className="act-row"><span className="act">{cd.oneOff ? 'manage →' : 'edit →'}</span></div>
                </div>
                <div className={`vl ${cd.valueClass}`}>{cd.value}</div>
              </div>
            ))}
          </div>
        )}
      </>
    )}

    {fixedCards.length > 0 && (
      <>
        <div className="section-hdr sh-fix tappable" onClick={() => toggleSec('fixed')}>
          <span className="sh-label">Fixed expenses</span>
          <span className="sh-right">
            <span className="sh-total">−{fmt(fixedTotalCents, false)}</span>
            <span className={`chv${openSecs.fixed ? ' up' : ''}`}>▾</span>
          </span>
        </div>
        {openSecs.fixed && (
          <div className="cards">
            {fixedCards.map((cd, i) => (
              <div key={'fix'+i} className={`card${cd.dashed?' dashed':''}${cd.ghost?' ghost':''}`}
                style={cd.oneOff ? { cursor: 'pointer' } : undefined}
                onClick={cd.oneOff ? () => {
                  setOneOffError(''); setOneOffName(cd.name)
                  setOneOffAmt(String(cd.totalCents / 100))
                  setOneOffCertain(false)
                  setOneOffItem(cd)
                } : undefined}
              >
                <div className={`ic ${cd.displayIconClass ?? cd.iconClass}`}>{cd.iconSvg ? <ExpenseIcon name={cd.iconSvg} size={20} /> : cd.icon}</div>
                <div className="tx">
                  <div className="nm">{cd.name}{cd.chips.map(([cls, label]: string[], j: number) => (<span key={j} className={`chip ${cls}`} style={chipStyle(cls)}>{label}</span>))}</div>
                  <div className="dt">{cd.detail}</div>
                  <div className="act-row">
                    {cd.act === 'edit' && <span className="act" onClick={() => openEdit(cd)}>edit →</span>}
                    {cd.act === 'oneoff' && <span className="act">manage →</span>}
                    {cd.laybyPct != null && (
                      <div className="exp-prog" style={{ flex: 1, marginTop: 0 }}>
                        <div className="fill" style={{ width: cd.laybyPct + '%', background: 'var(--event)' }} />
                      </div>
                    )}
                  </div>
                </div>
                <div className={`vl ${cd.valueClass}`}>{cd.value}</div>
              </div>
            ))}
          </div>
        )}
      </>
    )}

    {showSavings && (
      <>
        <div className="section-hdr sh-sav tappable" onClick={() => toggleSec('savings')}>
          <span className="sh-label">Savings</span>
          <span className="sh-right">
            <span className="sh-total">−{fmt(savingsTotalCents, false)}</span>
            <span className={`chv${openSecs.savings ? ' up' : ''}`}>▾</span>
          </span>
        </div>
        {openSecs.savings && (
          <div className="cards">
            {savingsLines.map((line: any) => {
              const goal = goalRow(line.goalId)
              if (!goal) return null
              const done   = isSetAside(line.goalId)
              const saved  = savedSoFar(line.goalId)
              const target = goal.target_cents
              const plan   = planSaysBy(line.goalId)
              const pct     = target > 0 ? Math.min(100, Math.round((saved / target) * 100)) : 0
              const planPct = target > 0 ? Math.min(100, Math.round((plan  / target) * 100)) : 0
              const behind  = plan - saved
              return (
                <div key={line.goalId} className="card" onClick={() => setSavTarget(goal)}>
                  <div className="ic sav">◷</div>
                  <div className="tx">
                    <div className="nm">
                      {goal.name}
                      {done
                        ? <span className="chip sav-ok">set aside ✓</span>
                        : <span className="chip sav-pend">{isFutureCycle ? 'planned' : 'not yet'}</span>}
                      {isCurrentCycle && behind > 0 && !done && <span className="chip sav-behind">behind</span>}
                      {line.isOverride && <span className="chip drv">this cycle only</span>}
                    </div>
                    <div className="dt">
                      {fmt(saved, false)} of {fmt(target, false)} · {fmt(line.amountCents, false)} this cycle
                      {isCurrentCycle && behind > 0 && <> · <b style={{ color: 'var(--warn)' }}>{fmt(behind, false)} behind plan</b></>}
                    </div>
                    <div className="act-row">
                      {/* The tick on the bar is where the plan says you should be.
                          The gap between it and the green is the honest part. */}
                      <div className="exp-prog sav-prog" style={{ flex: 1, marginTop: 0 }}>
                        <div className="fill" style={{ width: pct + '%', background: 'var(--pos)' }} />
                        {planPct > 0 && planPct < 100 && (
                          <div className="plan-tick" style={{ left: planPct + '%' }} />
                        )}
                      </div>
                      {/* Setting money aside is a real event, like logging spend —
                          only on a cycle that's happening, never a future one. */}
                      {!isFutureCycle && (
                        <button className="act" type="button"
                          style={{ color: done ? 'var(--mut)' : 'var(--pos)' }}
                          disabled={savBusy}
                          onClick={e => { e.stopPropagation(); toggleSetAside(line.goalId) }}>
                          {done ? 'undo' : 'set aside →'}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="vl">−{fmt(line.amountCents, false)}</div>
                </div>
              )
            })}
          </div>
        )}
      </>
    )}

    {showCredit && (
      <>
        <div className="section-hdr sh-crd tappable" onClick={() => toggleSec('credit')}>
          <span className="sh-label">Credit payments</span>
          <span className="sh-right">
            <span className="sh-total">−{fmt(creditPaymentCents, false)}</span>
            <span className={`chv${openSecs.credit ? ' up' : ''}`}>▾</span>
          </span>
        </div>
        {openSecs.credit && (
          <div className="cards">
            {/* The card says what goes out and shows a button only when you
                need to act. Everything else is one tap away, in one sheet. */}
            <div className="card crd-tap" role="button" tabIndex={0}
              aria-label={`${rawCredit?.name ?? 'Credit card'}: this cycle's payment`}
              onClick={openCreditAdjust}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openCreditAdjust() } }}>
              <div className="ic crd">▭</div>
              <div className="tx">
                <div className="nm">
                  {rawCredit?.name ?? 'Credit card'}
                  {creditState === 'paid'
                    ? <span className="chip pd">paid ✓</span>
                    : creditState === 'due'
                      ? <span className="chip due">not confirmed</span>
                      : cycleOverride
                        ? <span className="chip crd">this cycle only</span>
                        : <span className="chip drv">{planMode === 'spare' && planExtraHere ? 'spare' : 'plan'}</span>}
                </div>
                <div className="dt">
                  {creditPaymentCents > 0
                    ? <>
                        min {fmt(creditMinimumCents, false)}
                        {creditExtraCents > 0 && <> + extra {fmt(creditExtraCents, false)}</>}
                        {' · '}{fmt(creditLeftCents, false)} left
                        {creditDueDate && <> · due {fmtDate(creditDueDate)}</>}
                      </>
                    : <>
                        nothing planned this cycle · {fmt(creditLeftCents, false)} owing
                        {extraOnDueOnly && <> · extra goes with the monthly payment</>}
                      </>}
                </div>
                <div className="act-row">
                  <div className="exp-prog" style={{ flex: 1, marginTop: 0 }}>
                    <div className="fill" style={{ width: creditPct + '%', background: 'var(--credit)' }} />
                  </div>
                  {creditState === 'due' && (
                    <button className="act" type="button" style={{ color: 'var(--floor)' }}
                      onClick={e => { e.stopPropagation(); openConfirmPay() }}>confirm →</button>
                  )}
                  {creditState === 'paid' && (
                    <button className="act" type="button" style={{ color: 'var(--mut)' }}
                      onClick={e => { e.stopPropagation(); undoCreditPaid() }}>undo</button>
                  )}
                </div>
              </div>
              <div className="vl">
                −{fmt(creditState === 'paid' ? creditPaidCents : creditPaymentCents, false)}
                {creditState === 'paid' && <small>paid</small>}
              </div>
              <span className="crd-chev" aria-hidden="true">›</span>
            </div>
          </div>
        )}
        {openSecs.credit && status === 'now' && creditPlanCheck?.breach && (
          <div className="pay-note bad credit-fitnote">
            <b>Your card plan no longer fits.</b>{' '}
            {creditPlanCheck.minimumAloneBreaks
              ? <>Even the minimum alone takes the cycle starting {fmtDate(creditPlanCheck.breach.startDate)} under
                  your {fmt(floorCents, false)} floor.</>
              : <>The cycle starting {fmtDate(creditPlanCheck.breach.startDate)} would close
                  at {fmt(creditPlanCheck.breach.closingCents, false)}, under your {fmt(floorCents, false)} floor.
                  Up to {fmt(creditPlanCheck.maxExtraCents, false)} extra a cycle fits now — recommit on the Credit page.</>}
          </div>
        )}
      </>
    )}

    {varCards.length > 0 && (
      <>
        <div className="section-hdr sh-var tappable" onClick={() => toggleSec('var')}>
          <span className="sh-label">Estimates</span>
          <span className="sh-right">
            <span className="sh-total">−{fmt(varTotalCents, false)}</span>
            <span className={`chv${openSecs.var ? ' up' : ''}`}>▾</span>
          </span>
        </div>
        {openSecs.var && (
          <div className="cards">
            {varCards.map((cd, i) => (
              <div key={'var'+i} className={`card${cd.dashed?' dashed':''}${cd.ghost?' ghost':''}`}>
                <div className={`ic ${cd.displayIconClass ?? cd.iconClass}`}>{cd.iconSvg ? <ExpenseIcon name={cd.iconSvg} size={20} /> : cd.icon}</div>
                <div className="tx">
                  <div className="nm">{cd.name}{cd.chips.map(([cls, label]: string[], j: number) => (<span key={j} className={`chip ${cls}`} style={chipStyle(cls)}>{label}</span>))}</div>
                  <div className="dt">{cd.detail}</div>
                  <div className="act-row">{cd.act === 'var' && <span className="act" onClick={() => openVar(cd)}>confirm →</span>}</div>
                </div>
                <div className={`vl ${cd.valueClass}`}>{cd.value}</div>
              </div>
            ))}
          </div>
        )}
      </>
    )}

    {budgetCards.length > 0 && (
      <>
        <div className="section-hdr sh-bud tappable" onClick={() => toggleSec('budget')}>
          <span className="sh-label">Budget</span>
          <span className="sh-right">
            <span className="sh-total">−{fmt(budgetTotalCents, false)}</span>
            <span className={`chv${openSecs.budget ? ' up' : ''}`}>▾</span>
          </span>
        </div>
        {openSecs.budget && !newLook && baselineAdvice.length > 0 && (
          <div className="cards" style={{ paddingBottom: 0 }}>
            {baselineAdvice.map(b => (
              <div key={'bl' + b.expenseId} className="baseline-tip">
                <div className="bt-ic">◷</div>
                <div className="bt-tx">
                  <div className="bt-n">{b.name} is set higher than you spend</div>
                  <div className="bt-d">
                    Budgeted <b>{fmt(b.baselineCents, false)}</b>, averaged{' '}
                    <b>{fmt(b.averageCents, false)}</b> over {b.cyclesCounted} closed cycles.
                    The forecast assumes the full {fmt(b.baselineCents, false)} every cycle,
                    so it reads tighter than it is.
                  </div>
                </div>
                <button className="bt-x"
                  onClick={() => setDismissedBaseline(d => [...d, b.expenseId])}
                  aria-label="Dismiss">×</button>
              </div>
            ))}
          </div>
        )}
        {openSecs.budget && (
          <div className="cards">
            {budgetCards.map((cd, i) => {
              const entries = entriesForExpenseInCycle(cd.expenseId)
              const spent = entries.reduce((s, e) => s + e.amount_cents, 0)
              const rawPct = cd.totalCents > 0 ? Math.round((spent / cd.totalCents) * 100) : 0
              const pct = Math.min(100, rawPct)
              const barState = rawPct >= 100 ? 'over' : rawPct >= 80 ? 'warn' : ''
              const quickAddOpen = openQuickAdd === cd.expenseId
              return (
                <div key={'bud'+i} className="budg-card">
                  <div className="budg-top" onClick={() => { if (!isFutureCycle) openLog(cd) }}>
                    <div className={`ic ${cd.displayIconClass ?? cd.iconClass}`}>{cd.iconSvg ? <ExpenseIcon name={cd.iconSvg} size={20} /> : cd.icon}</div>
                    <div className="budg-tx">
                      <div className="nm">{cd.name}{cd.chips.map(([cls, label]: string[], j: number) => (<span key={j} className={`chip ${cls}`} style={chipStyle(cls)}>{label}</span>))}</div>
                      {(() => {
                        // The budget amount is its own tap target — dashed, and
                        // well away from the + — so logging a coffee never
                        // opens the editor.
                        const amt = canEditBudget
                          ? <button type="button" className={`budg-amt${budEdit?.expenseId === cd.expenseId ? ' on' : ''}`}
                              onClick={e => { e.stopPropagation(); budEdit?.expenseId === cd.expenseId ? setBudEdit(null) : openBudEdit(cd) }}>
                              {fmt(cd.totalCents, false)}
                            </button>
                          : <>{fmt(cd.totalCents, false)}</>
                        return isFutureCycle
                          ? <div className="budg-sofar">{amt} planned</div>
                          : <div className="budg-sofar"><b>{fmt(spent, false)}</b> of {amt}</div>
                      })()}
                      {!isFutureCycle && <>
                            <div className="budg-barwrap"><div className={`budg-bar ${barState}`} style={{ width: pct + '%' }} /></div>
                          </>}
                    </div>
                    {isCurrentCycle && (
                      <button className={`budg-plus${quickAddOpen ? ' on' : ''}`} onClick={e => { e.stopPropagation(); setBudEdit(null); toggleQuickAdd(cd.expenseId) }}>{quickAddOpen ? '×' : '+'}</button>
                    )}
                  </div>
                  {quickAddOpen && isCurrentCycle && quickAddForm(cd)}
                  {budgetEditor(cd, spent)}
                </div>
              )
            })}
          </div>
        )}
      </>
    )}

    {status !== 'past' && (
      <div style={{ padding:'14px 16px 0' }}>
        <button className="addbtn" onClick={openAddToCycle}>+ Add to this cycle</button>
      </div>
    )}
    </>
  )

  // Horizon picker, graph and the cycle pills. Above the cycle on the phone;
  // the left column on desktop.
  const forecastTop = (
    <>
      <div className="horizon">
        {([[6, '3 months'], [13, '6 months'], [26, '12 months']] as [number, string][]).map(
          ([n, label]) => (
            <button key={n}
              className={horizonCycles === n ? 'on' : ''}
              onClick={() => setHorizonCycles(n)}>
              {label}<small>{n} cycles</small>
            </button>
          ))}
      </div>

      <div className="graphwrap">
        <div className="graph-cap">
          <span>Projected close · {cycles.length} cycles</span>
          <span>{monthStart} → {monthEnd}</span>
        </div>
        {cycles.length > farFromIdx + 1 && (
          <div className="horizon-note">
            Solid to {cycles[farFromIdx] ? fmtDate(cycles[farFromIdx].startDate) : 'about 3 months'} ·
            faded after that, where the projection is only today's income and expenses carried forward
          </div>
        )}
        <svg className="proj" viewBox="0 0 340 152" aria-label="Balance projection">
          <line className="axln" x1={xLeft} y1={gTop} x2={xLeft} y2={gBot} />
          <line className="axln" x1={xLeft} y1={gBot} x2={xRight} y2={gBot} />
          {ticks.map(tv => (
            <g key={tv}>
              {tv !== minTick && (
                <line className={tv === 0 && minTick < 0 ? 'axln' : 'gridln'}
                  x1={xLeft} y1={yFor(tv)} x2={xRight} y2={yFor(tv)} />
              )}
              <text className="axtx" x={xLeft - 4} y={yFor(tv) + 3} textAnchor="end">{fmtAxis(tv)}</text>
            </g>
          ))}
          {floorCents > 0 && <>
            <line className="floorln" x1={xLeft} y1={fY} x2={xRight} y2={fY} />
            <text className="floortx" x={xLeft + 4} y={fY - 4}>{fmt(floorCents,false)} FLOOR</text>
          </>}
          <path className="area" d={`M${pts[0][0]},${pts[0][1]} ${pts.map((p:number[]) => `${p[0]},${p[1]}`).join(' ')} L${pts[pts.length-1][0]},${zeroY} L${pts[0][0]},${zeroY} Z`} />
          <polyline className="pastln" points={pts.slice(0, splitIdx+1).map((p:number[]) => `${p[0]},${p[1]}`).join(' ')} />
          <polyline className="futln"
            points={pts.slice(splitIdx, Math.max(splitIdx + 1, Math.min(farFromIdx + 1, pts.length)))
              .map((p:number[]) => `${p[0]},${p[1]}`).join(' ')} />
          {pts.length > farFromIdx + 1 && (
            <polyline className="futln far"
              points={pts.slice(farFromIdx).map((p:number[]) => `${p[0]},${p[1]}`).join(' ')} />
          )}
          {pts.map((p:number[], i:number) => {
            const s = cycleStatus(i)
            const isLow = s==='low', isPast = s==='past', isActive = i===activeIdx
            const isFar = i > farFromIdx
            // At 27 cycles the dots sit about 12px apart, so past the
            // boundary only every second one is drawn.
            if (isFar && !isActive && (i - farFromIdx) % 2 !== 0) return null
            return (
              <g key={i} onClick={() => setActiveIdx(i)} style={{ cursor:'pointer' }}>
                {isActive && <circle className={`focusring${isLow?' low':''}`} cx={p[0]} cy={p[1]} r="8" />}
                <circle className={`wp${isPast?' past':''}${isLow?' low':''}${isFar?' far':''}`}
                  cx={p[0]} cy={p[1]} r={isFar ? 3.4 : 4.2} />
                {isActive && (
                  <text className={`dotlbl${isLow?' low':''}`} x={p[0]} y={p[1] - 12} textAnchor="middle">
                    {fmt(cycles[i].committedClosingBalanceCents, false)}
                  </text>
                )}
              </g>
            )
          })}
        </svg>
      </div>

      <div className="pills" ref={pillsRef}>
        {cycles.map((c, i) => {
          const s = cycleStatus(i)
          return (
            <button key={i}
              className={`pill${s==='low'?' low':''}${s==='past'?' past':''}${i===activeIdx?' active':''}${i > farFromIdx ? ' far' : ''}`}
              onClick={() => setActiveIdx(i)}
            >
              <div className="pd">{fmtDate(c.startDate)}</div>
              <div className="pe">{fmt(c.committedClosingBalanceCents,false)}</div>
              <div className="ps">{s==='now' ? 'this cycle' : `→ ${fmtDate(c.endDate)}`}</div>
            </button>
          )
        })}
      </div>
    </>
  )

  // ── render ────────────────────────────────────────────────────────
  /* ── the new look's Cycle screen (Journey 8) ─────────────────────────
   * Built from the same rows and the same engine result as the cards below,
   * one entry per payment so each lands on its own day. Every tap opens the
   * sheet the card would have opened. */
  // On "whatever's spare", money held back this cycle for a later payday
  // (8c-1). It's for the first later payday that holds nothing back itself:
  // that cycle is the one that spends it.
  function keptFor(idx: number): string | null {
    if (!((cycles[idx] as any)?.creditKeptCents > 0)) return null
    for (let j = idx + 1; j < cycles.length; j++) if (!((cycles[j] as any).creditKeptCents > 0)) return addOneDay(cycles[j].endDate)
    return null
  }
  // The card plan in force in a cycle takes whatever's spare.
  const spareIn = (start: string) => !!rawCredit?.strategy_committed && !!forecastRows
    && planModeOf(cardWithPlanOn(rawCredit, forecastRows.creditPlanRows ?? [], start)) === 'spare'

  function cycleViewData() {
    const c = activeCycle
    const HOW: Record<string, string> = { daily: 'Daily', weekly: 'Weekly', fortnightly: 'Fortnightly', monthly: 'Monthly', annually: 'Yearly', once: 'One-off' }
    // Said from the schedule in force in this cycle, so a "Change how often"
    // from a date shows once it starts (code review, 18 Nov 2026).
    const howOften = (eng: any) => {
      const s = scheduleOn(eng, c.startDate), n = s.everyN ?? 1
      return n > 1 ? `Every ${n} ${PERIOD_WORD[s.frequency] ?? s.frequency}s` : (HOW[s.frequency] ?? s.frequency)
    }
    const t = today()
    const items: DayItem[] = []
    const events: RunwayEvent[] = []
    const potUsed: { expenseId: string; date: string; cents: number }[] = []   // what money put away paid, by day
    const estMap = new Map<string, { id: string; name: string; cents: number; first: string; how: string }>()
    const cardFor = (pred: (cd: any) => boolean) => [...incomeCards, ...fixedCards, ...varCards].find(pred)
    // The new look opens the item sheet for this cycle, when the forecast knows it.
    const inRows = !!forecastRows?.cycles.some((x: any) => x.startDate === c.startDate)
    const openItem = (id: string, isIncome: boolean) => inRows ? () => setRwItem({ id, isIncome }) : undefined
    // A one-cycle amount is a total for the cycle: spread over its payments,
    // any leftover cent on the last one.
    const spread = (total: number, occs: string[], i: number) => {
      const each = Math.floor(total / occs.length)
      return i === occs.length - 1 ? total - each * (occs.length - 1) : each
    }

    for (const src of rawIncome) {
      const occs = occurrencesOf(toEngineIncome([src])[0], c.startDate, c.endDate)
      if (!occs.length) continue
      const ov = src.frequency === 'once' ? null : incomeOverrideFor(src.id, c.startDate)
      const cd = cardFor(x => x.incomeId === src.id)
      occs.forEach((d: string, i: number) => {
        const cents = ov ? spread(ov.amount_cents, occs, i) : (versionForDate(src.income_amount_versions, d)?.amount_cents ?? 0)
        if (!src.is_potential) events.push({ date: d, cents, name: src.name })
        items.push({
          key: `inc-${src.id}-${d}`, date: d, name: src.name, mark: 'income', amountCents: cents, isIn: true,
          sub: src.is_potential ? 'Not certain yet' : ov ? 'This cycle only' : howOften(toEngineIncome([src])[0]),
          onOpen: src.frequency !== 'once' && !src.is_potential && openItem(src.id, true)
            || (src.frequency === 'once' && inRows ? () => setRwOne({ id: src.id, isIncome: true }) : undefined)
            || (cd ? () => (src.frequency === 'once' ? openOneOff(cd, !(cd.isPotential ?? true)) : openIncomeEdit(cd)) : undefined),
        })
      })
    }

    for (const exp of rawExpenses) {
      const mode = exp.mode ?? 'fixed'
      if (mode === 'budget') continue
      const occs = occurrencesOf(toEngineExpenses([exp])[0], c.startDate, c.endDate)
      if (!occs.length) continue
      const isLayby = !!exp.lay_by_id
      const ov = isLayby ? null : overrideFor(exp.id, c.startDate)
      const cd = cardFor(x => x.expenseId === exp.id)
      const sorted = isLayby ? [...(exp.expense_amount_versions ?? [])].sort(byOldest) : []
      const amountOn = (d: string, i: number) => ov ? spread(ov.amount_cents, occs, i)
          : isLayby ? (sorted.find((v: any) => v.effective_from === d)?.amount_cents ?? 0)
          : (versionForDate(exp.expense_amount_versions, d)?.amount_cents ?? 0)
      // Money put away for this expense pays it first; only the rest leaves
      // the account, as in the forecast. Without this the bill and the
      // set-aside both came off the runway (Rick, 2 Dec 2026).
      const fromPot = splitPotCover(occs.map(amountOn), c.potPaidCents?.[exp.id] ?? 0)
      occs.forEach((d: string, i: number) => { if (fromPot[i] > 0) potUsed.push({ expenseId: exp.id, date: d, cents: fromPot[i] }) })
      occs.forEach((d: string, i: number) => {
        const cents = amountOn(d, i)
        events.push({ date: d, cents: -(cents - fromPot[i]), name: exp.name })
        const isEstimate = mode === 'variable'
        if (isEstimate) {
          const e = estMap.get(exp.id) ?? { id: exp.id, name: exp.name, cents: 0, first: d, how: howOften(toEngineExpenses([exp])[0]) }
          e.cents += cents; estMap.set(exp.id, e)
        }
        const open = isEstimate && !ov
        let sub = howOften(toEngineExpenses([exp])[0])
        // BNPL counts payments made, the same as its sheet (28 Nov 2026).
        let progress: number | undefined
        if (isLayby) {
          const { paid, ahead } = bnplPayments(exp, t)
          const total = paid.length + ahead.length
          sub = `BNPL · ${paid.length} of ${total} paid · ${fmt(ahead.reduce((a, p) => a + p.cents, 0), false)} left`
          progress = total ? paid.length / total : undefined
        } else if (isEstimate) sub = ov ? (c.startDate > t ? 'Changed for this cycle' : 'Confirmed') : 'Estimate'
        else if (ov) sub = 'This cycle only'
        if (fromPot[i] > 0) sub += fromPot[i] >= cents ? ' · paid from money put away' : ` · ${fmt(fromPot[i], false)} from money put away`
        items.push({
          key: `exp-${exp.id}-${d}`, date: d, name: exp.name, mark: isLayby ? 'bnpl' : isEstimate ? 'estimate' : 'fixed',
          amountCents: cents, fromPotCents: fromPot[i], estimate: open, sub, progress,
          needs: open && d < t, needsText: 'not confirmed',
          action: open && (inRows || cd) ? { label: 'Confirm', run: inRows ? () => setRwEst(exp.id) : () => openVar(cd) } : undefined,
          donePill: isEstimate && ov && c.startDate <= t ? '✓' : undefined,
          onOpen: !isLayby && exp.frequency !== 'once' && cd?.act !== 'oneoff' && openItem(exp.id, false)
            || (exp.frequency === 'once' && !isLayby && inRows ? () => setRwOne({ id: exp.id, isIncome: false }) : undefined)
            || (isEstimate && inRows ? () => setRwEst(exp.id) : undefined)
            || (!cd ? undefined
            : cd.act === 'oneoff' ? () => openOneOff(cd, false)
            : isEstimate ? () => openVar(cd)
            : cd.act === 'edit' ? () => openEdit(cd) : undefined),
        })
      })
    }

    // Savings leave at the start of the cycle; set aside any day of it.
    if (showSavings) {
      for (const line of savingsLines) {
        events.push({ date: c.startDate, cents: -line.amountCents, name: goalRow(line.goalId)?.name ?? 'Savings' })
        const goal = goalRow(line.goalId)
        if (!goal) continue
        const done = isSetAside(line.goalId)
        // Anything with a finish line shows how far along it is (28 Nov 2026):
        // a goal against its target, a pot against its expense's next payment.
        const bar = progressOf(goal)
        items.push({
          key: `sav-${line.goalId}`, date: c.startDate, name: goal.name, mark: 'savings', amountCents: line.amountCents,
          sub: bar?.sub ?? (goal.expense_id ? 'Set aside before it’s due' : `${fmt(savedSoFar(line.goalId), false)} of ${fmt(goal.target_cents, false)}`),
          progress: bar?.progress,
          needs: !done && c.startDate <= t, needsText: 'not set aside',
          action: done ? undefined : { label: 'Set aside', run: () => toggleSetAside(line.goalId) },
          donePill: done ? 'Set aside ✓' : undefined,
          onOpen: () => newLook ? setRwSav(goal.id) : setSavTarget(goal),
        })
      }
    }
    // A goal skipped this cycle has no amount here, but it still shows, so
    // the skip can be seen and undone (release 6).
    if (newLook && !c.isHistorical) {
      for (const goal of savingsGoals as any[]) {
        if ((goal.status ?? 'active') !== 'active' || goal.is_active === false) continue
        if (savingsLines.some((l: any) => l.goalId === goal.id)) continue
        const skipped = (forecastRows?.savingsOverrideRows ?? []).some((o: any) =>
          o.savings_goal_id === goal.id && o.cycle_start === c.startDate && o.amount_cents === 0)
        if (!skipped) continue
        items.push({
          key: `sav-${goal.id}`, date: c.startDate, name: goal.name, mark: 'savings', amountCents: 0,
          sub: 'Skipped this cycle', onOpen: () => setRwSav(goal.id),
        })
      }
    }

    // The card payment, on its due date when the cycle has one. Shown while
    // the card has a balance, even with nothing due: that's where you'd pay
    // extra anyway (Journey 1).
    if (showCredit && rawCredit) {
      const d = creditDueDate ?? c.endDate
      const sheetHere = !!forecastRows?.cycles.some((x: any) => x.startDate === c.startDate)
      if (creditPaymentCents > 0) events.push({ date: d, cents: -creditPaymentCents, name: rawCredit.name ?? 'Card' })
      const paidHere = creditState === 'paid'
      const parts = [
        creditPaymentCents <= 0 ? 'Nothing due this cycle'
          : creditExtraCents > 0 ? `Min ${fmt(creditMinimumCents, false)} + extra ${fmt(creditExtraCents, false)}` : 'Minimum',
        `${fmt(Math.max(0, creditLeftCents), false)} left`,
      ]
      items.push({
        key: 'card', date: d, name: rawCredit.name ?? 'Card', mark: 'credit',
        amountCents: paidHere ? creditPaidCents : creditPaymentCents,
        sub: parts.join(' · '),
        pill: cycleOverride && !paidHere ? 'This cycle only' : undefined,
        progress: creditPct / 100,
        needs: creditState === 'due', needsText: 'not confirmed',
        action: creditState === 'due' ? { label: 'Confirm', run: sheetHere ? () => setRwCard('confirm') : openConfirmPay } : undefined,
        donePill: paidHere ? 'Paid ✓' : undefined,
        onOpen: sheetHere ? () => setRwCard(paidHere ? 'paid' : 'pay') : openCreditAdjust,
      })
    }

    items.sort((a, b) => a.date.localeCompare(b.date))

    const closedCycles = rawStoredCycles.filter((x: any) => x.is_closed)
    const budgets: BudgetRow[] = budgetCards.map(cd => {
      const entries = entriesForExpenseInCycle(cd.expenseId)
      const row = rawExpenses.find((x: any) => x.id === cd.expenseId)
      const hist = row ? budgetHistory(toEngineExpenses([row])[0], closedCycles, rawBudgetEntries,
        forecastRows?.expenseOverrideRows ?? [], ruleAt) : []
      const flag = row ? budgetFlag(hist, cd.baseTotalCents) : null
      return {
        flag: flag?.dir ?? null,
        history: hist.map(h => (h.spentCents > h.plannedCents ? 'o' : 'u') as 'o' | 'u'),
        id: cd.expenseId, name: cd.name,
        spentCents: entries.reduce((sum: number, e: any) => sum + e.amount_cents, 0),
        plannedCents: cd.totalCents,
        onOpen: logSheets ? () => logSheets.budget(cd.expenseId) : () => openLog(cd),
        onPlus: !isCurrentCycle && status !== 'overdue' ? undefined
          : logSheets ? () => logSheets.log(cd.expenseId)
          : isCurrentCycle ? () => { setBudEdit(null); toggleQuickAdd(cd.expenseId) } : undefined,
        plusOpen: !logSheets && openQuickAdd === cd.expenseId,
        quickAdd: !logSheets && isCurrentCycle ? <div className="rw-qa">{quickAddForm(cd)}</div> : null,
      }
    })

    // Money put away for expenses, day by day (v2, signed off 2 Dec 2026):
    // what each pot held at the start, plus this cycle's set-aside on the
    // first day, less what it paid on each expense's day. One series per pot.
    const potBand = (() => {
      const days: string[] = []
      for (let d = c.startDate; d <= c.endDate; d = formatDate(addDays(parseDate(d), 1))) days.push(d)
      const pots = (savingsGoals as any[]).filter(g => g.expense_id && (g.status ?? 'active') === 'active' && g.is_active !== false)
      const series = pots.map(g => {
        let held = c.potHeldStartCents?.[g.id] ?? 0
        const pts = [held]
        const line = (c.savingsLines ?? []).find((l: any) => l.goalId === g.id)?.amountCents ?? 0
        for (const d of days) {
          if (d === c.startDate) held += line
          held -= potUsed.filter(u => u.expenseId === g.expense_id && u.date === d).reduce((x, u) => x + u.cents, 0)
          pts.push(Math.max(0, held))
        }
        return { name: g.name ?? rawExpenses.find((e: any) => e.id === g.expense_id)?.name ?? 'Expense', cents: pts }
      }).filter(x => x.cents.some(v => v >= 100))
      return series.length ? series : null
    })()

    const runway = buildRunway({
      start: c.startDate, end: c.endDate, today: t, openingCents: c.openingBalanceCents, events,
      budgets: budgetCards.map(cd => ({
        plannedCents: cd.totalCents,
        entries: entriesForExpenseInCycle(cd.expenseId).map((e: any) => ({ date: e.spent_date, cents: e.amount_cents })),
      })),
      expectedClosingCents: c.committedClosingBalanceCents,
    })
    // Normally 0. Anything else means a payment the list doesn't date (a bill
    // paid from a savings pot, say); the line still ends on the forecast.
    if (Math.abs(runway.gapCents) >= 100) console.warn('Runway differs from the forecast by', runway.gapCents, 'cents')

    const spareCard = !!rawCredit?.strategy_committed && planModeOf(creditPlanCard) === 'spare'

    // By type (release 7): this cycle's items by type, from the same rows as By day.
    const shortDay = (dt: string) => dayMonth(parseDate(dt))
    const group = (mark: string, type: TypeKey, name: string, onOpen?: () => void): CommittedRow | null => {
      const its = items.filter(i => i.mark === mark && !i.isIn)
      if (!its.length) return null
      const names = [...new Set(its.map(i => i.name))]
      return { key: type, type, name, cents: its.reduce((sum, i) => sum + outOfAccount(i), 0), onOpen,
        sub: type === 'card' ? its[0].sub ?? '' : names.slice(0, 3).join(' · ') + (names.length > 3 ? ` + ${names.length - 3} more` : '') }
    }
    const cardItem = items.find(i => i.mark === 'credit')
    const committed = [
      group('fixed', 'fixed', 'Fixed', onNavigate ? () => onNavigate('items') : undefined),
      group('bnpl', 'bnpl', 'BNPL', onNavigate ? () => onNavigate('wishlist') : undefined),
      group('savings', 'savings', 'Savings', onNavigate ? () => onNavigate('savings') : undefined),
      group('credit', 'card', rawCredit?.name ?? 'Card', cardItem?.onOpen),
    ].filter((x): x is CommittedRow => !!x)
    const estimates: EstimateRow[] = [...estMap.values()].map(e => {
      const hist = (forecastRows?.expenseOverrideRows ?? []).filter((o: any) => o.expense_id === e.id && o.cycle_start < c.startDate)
        .sort((a: any, b: any) => a.cycle_start.localeCompare(b.cycle_start)).slice(-6).map((o: any) => o.amount_cents as number)
      return { id: e.id, name: e.name, cents: e.cents, sub: `${shortDay(e.first)} · ${e.how}`,
        usual: hist.length >= 3 ? Math.round(hist.reduce((a, b) => a + b, 0) / hist.length / 100) * 100 : null,
        onOpen: inRows ? () => setRwEst(e.id) : () => {} }
    })
    const n = Math.round((parseDate(c.endDate).getTime() - parseDate(c.startDate).getTime()) / 86400000) + 1
    const pace = t < c.startDate ? 0 : t > c.endDate ? 1
      : (Math.round((parseDate(t).getTime() - parseDate(c.startDate).getTime()) / 86400000) + 1) / n

    return { items, budgets, runway, events, potBand,
      cardLine: spareCard ? { cents: creditExtraCents, name: rawCredit?.name ?? 'your card', date: creditDueDate ?? c.endDate,
        keptCents: c.creditKeptCents ?? 0, keptFor: keptFor(activeIdx) } : null,
      committed, estimates, pace, spare: spareCard, inRows }
  }

  const money = (cents: number) => (cents < 0 ? '−' : '') + fmt(Math.abs(cents), false)

  // Journey 6: one point per payday from this cycle on, each with the cost
  // most behind it. "Not every cycle" = in fewer than half the cycles shown.
  function forecastPoints(): { points: ForecastPoint[]; card: { name: string; paidOffIdx: number | null } | null } {
    const t = today()
    const fc = cycles.map((c: any, idx: number) => ({ c, idx })).filter(({ c }: any) => !c.isHistorical && c.endDate >= t)
    const nonBudget = rawExpenses.filter((e: any) => (e.mode ?? 'fixed') !== 'budget')
    const occ = new Map<string, string[][]>()
    for (const e of nonBudget) occ.set(e.id, fc.map(({ c }: any) => occurrencesOf(toEngineExpenses([e])[0], c.startDate, c.endDate)))
    const share = (id: string) => { const o = occ.get(id) ?? []; return o.length ? o.filter(d => d.length).length / o.length : 0 }
    const dips = forecastRows?.acceptedDipRows ?? []

    const points: ForecastPoint[] = fc.map(({ c, idx }: any, k: number) => {
      const costs: { name: string; expenseId: string | null; cents: number; date: string; irregular: boolean }[] = []
      for (const e of nonBudget) {
        const ds = occ.get(e.id)![k]
        if (!ds.length) continue
        const ov = e.lay_by_id ? null : overrideFor(e.id, c.startDate)
        const sorted = e.lay_by_id ? [...(e.expense_amount_versions ?? [])].sort(byOldest) : []
        const cents = ov ? ov.amount_cents : ds.reduce((sum: number, d: string) => sum + (e.lay_by_id
          ? (sorted.find((v: any) => v.effective_from === d)?.amount_cents ?? 0)
          : (versionForDate(e.expense_amount_versions, d)?.amount_cents ?? 0)), 0)
        costs.push({ name: e.name, expenseId: e.id, cents, date: ds[0], irregular: share(e.id) < 0.5 })
      }
      for (const line of (c.savingsLines ?? []) as any[]) {
        costs.push({ name: goalRow(line.goalId)?.name ?? 'Savings', expenseId: null, cents: line.amountCents, date: c.startDate, irregular: false })
      }
      if (rawCredit && c.creditPaymentCents > 0) {
        const days = Math.round((parseDate(c.endDate).getTime() - parseDate(c.startDate).getTime()) / 86400000) + 1
        costs.push({ name: rawCredit.name ?? 'Card', expenseId: null, cents: c.creditPaymentCents,
          date: dueDateInCycle(rawCredit, c.startDate, days) ?? c.endDate, irregular: false })
      }
      const irregular = costs.filter(x => x.irregular)
      const pool = irregular.length ? irregular : costs
      const driver = pool.length ? pool.reduce((a, b) => (b.cents > a.cents ? b : a)) : null
      return {
        idx, start: c.startDate, end: c.endDate, payDate: addOneDay(c.endDate),
        closeCents: c.committedClosingBalanceCents, driver,
        accepted: dips.some((a: any) => a.cycle_start === c.startDate),
        toCardCents: rawCredit && spareIn(c.startDate) && (c.creditOpeningBalanceCents ?? 0) > 0 ? (c.creditExtraCents ?? 0) : null,
        keptCents: c.creditKeptCents ?? 0,
        keptFor: keptFor(idx),
      }
    })
    const first = fc[0]?.c
    const card = rawCredit && first && first.creditOpeningBalanceCents > 0
      ? { name: rawCredit.name ?? 'Card',
          paidOffIdx: (() => { const i = fc.findIndex(({ c }: any) => c.creditClosingBalanceCents <= 0); return i >= 0 ? i : null })() }
      : null
    return { points, card }
  }

  const hasClosed = rawStoredCycles.some((x: any) => x.is_closed)
  const PAY_WORD: Record<string, string> = { weekly: 'weekly', fortnightly: 'fortnightly', monthly: 'monthly' }
  const cycleView = variant === 'cycle' && newLook && showPast
    ? <PastCycles accountId={accountId} onBackToNow={() => setShowPast(false)} />
    : variant === 'forecast' && newLook && !fcOpen ? (() => {
    const f = forecastPoints()
    if (!f.points.length) return null
    return (
      <ForecastPage points={f.points} card={f.card} floorCents={floorCents} today={today()} money={money}
        payWord={(cycleIncome?.every_n ?? 1) === 1 ? (PAY_WORD[cycleIncome?.frequency] ?? '') : ''}
        onOpen={idx => { setActiveIdx(idx); setFcOpen(true); window.scrollTo(0, 0) }}
        onLetDip={async (expenseId, cycleStart) => { await acceptDip(accountId, expenseId, cycleStart); reload() }}
        onUndoDip={async (expenseId, cycleStart) => { await clearAcceptedDip(expenseId, cycleStart); reload() }} />
    )
  })()
    : (variant === 'cycle' || variant === 'forecast') && newLook && !activeCycle.isHistorical ? (() => {
    const d = cycleViewData()
    // Cycles that ended without being closed, before this one (Journey 10).
    // The oldest is the open cycle in the database; the rest are only forecast.
    const t = today()
    const isForecast = variant === 'forecast'
    const missed = status === 'now' && !isForecast ? cycles.filter((c: any) => !c.isHistorical && c.endDate < t) : []
    // Only from a clean chain: the open cycle is the oldest missed one and
    // nothing is stored after it. Anything else needs repairing first.
    const canCatchUp = missed.length > 0 && !!missed[0].id
      && !rawStoredCycles.some((x: any) => x.start_date > missed[0].startDate)
    // Paydays ahead that end under the floor, on this cycle only (8d).
    const onNow = status === 'now' && !isForecast && activeIdx === currentIdx && !!forecastRows
    if (onNow && (paydayCache.current?.rows !== forecastRows || paydayCache.current?.floor !== floorCents))
      paydayCache.current = { rows: forecastRows!, floor: floorCents, v: (() => {
        // The payday the savings goals take under joins the same list (2 Dec 2026).
        const gk = goalDip(forecastRows!, floorCents), gc = gk >= 0 ? forecastRows!.cycles[gk] : null
        return paydayPrompts(billPromptsFromRows(forecastRows!, floorCents, forecastRows!.cycles.length),
          gc ? { cycleStart: gc.startDate, cycleEnd: gc.endDate, closingCents: gc.committedClosingBalanceCents } : null)
      })() }
    const paydays = onNow ? paydayCache.current?.v ?? [] : []
    const openDay = paydays.find(pd => pd.cycleStart === rwDay)
    return (<>
      <CycleView
        paydays={paydays.map(pd => ({ key: pd.cycleStart, payDate: pd.payDate, warn: shortText(pd.closingCents, floorCents, money), onOpen: () => setRwDay(pd.cycleStart) }))}
        start={activeCycle.startDate} end={activeCycle.endDate} today={today()}
        payDate={nextCycleStartDate} payName={primaryIncome?.name ?? cycleIncome?.name ?? 'Pay'}
        floorCents={floorCents} closingCents={activeCycle.committedClosingBalanceCents}
        cardLine={d.cardLine} potBand={d.potBand} runway={d.runway} items={d.items} budgets={d.budgets}
        showClose={!isForecast && missed.length === 0 && (status === 'overdue' || (status === 'now' && today() === activeCycle.endDate))}
        closePaused={missed.length > 0 && !canCatchUp ? missed.length : undefined}
        catchUp={canCatchUp ? { count: missed.length, from: missed[0].startDate, to: missed[missed.length - 1].endDate, onOpen: () => setRwCatchOpen(true) } : undefined}
        ended={status === 'overdue'}
        onClose={() => setRwCloseOpen(true)}
        onForecast={() => onForecast?.()}
        onNext={!isForecast && currentIdx + 1 < cycles.length ? () => goCycle(currentIdx + 1) : undefined}
        onPast={hasClosed && !isForecast ? () => setShowPast(true) : undefined}
        forecastNav={isForecast ? {
          onPrev: activeIdx > currentIdx ? () => setActiveIdx(activeIdx - 1) : undefined,
          onNext: activeIdx < cycles.length - 1 ? () => setActiveIdx(activeIdx + 1) : undefined,
          onBack: () => { setFcOpen(false); setActiveIdx(currentIdx) },
        } : activeIdx > currentIdx ? {
          onPrev: () => goCycle(activeIdx - 1),
          onNext: activeIdx < cycles.length - 1 ? () => goCycle(activeIdx + 1) : undefined,
          onBack: () => goCycle(currentIdx),
          backLabel: 'Back to this cycle',
        } : undefined}
        onAddToCycle={openAddToCycle}
        byType={d.inRows && forecastRows ? (
          <ByType rows={forecastRows} accountId={accountId} cycleStart={activeCycle.startDate} floorCents={floorCents} money={money}
            committed={d.committed} estimates={d.estimates} budgets={d.budgets} pace={d.pace} spare={d.spare} />
        ) : cycleBody}
        money={money}
      />
      {rwCatchOpen && canCatchUp && (
        <CatchUpSheet
          missed={missed.map((c: any) => ({ start: c.startDate, end: c.endDate, forecastCents: c.committedClosingBalanceCents }))}
          current={{ start: activeCycle.startDate, end: activeCycle.endDate,
            openingCents: activeCycle.openingBalanceCents, closingCents: activeCycle.committedClosingBalanceCents }}
          today={t}
          payName={primaryIncome?.name ?? cycleIncome?.name ?? 'Pay'}
          ins={d.events.filter(e => e.date <= t && e.cents > 0).map(e => ({ name: e.name ?? '', date: e.date, cents: e.cents }))}
          outs={d.events.filter(e => e.date <= t && e.cents < 0).map(e => ({ name: e.name ?? '', date: e.date, cents: -e.cents }))}
          spentCents={d.budgets.reduce((sum, b) => sum + b.spentCents, 0)}
          floorCents={floorCents}
          currencySymbol={sym}
          money={money}
          onCancel={() => { setRwCatchOpen(false); reload() }}
          onSubmit={({ lastCloseCents, enteredCents, payIn }) => submitCatchUp(missed, lastCloseCents, enteredCents, payIn)}
        />
      )}
      {rwCard && rawCredit && forecastRows && (<SheetGuard onClose={() => setRwCard(null)}>
        <CardSheet mode={rwCard} rows={forecastRows} cycleStart={activeCycle.startDate} card={creditPlanCard} accountId={accountId}
          floorCents={floorCents} today={t} dueDate={creditDueDate} paidCents={creditState === 'paid' ? creditPaidCents : null}
          predictedTodayCents={isCurrentCycle ? predictedCardToday() : null} sym={sym} money={money}
          onPlan={onCredit} onClose={() => setRwCard(null)} /></SheetGuard>
      )}
      {openDay && forecastRows && (
        <PaydaySheet day={openDay} rows={forecastRows} accountId={accountId} floorCents={floorCents} money={money}
          short={(x: string) => parseDate(x).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' })} onClose={() => setRwDay(null)} />
      )}
      {rwSav && (<SheetGuard onClose={() => setRwSav(null)}>
        <SavingsSheet accountId={accountId} goalId={rwSav} rows={forecastRows} cycleStart={activeCycle.startDate} onClose={() => setRwSav(null)} /></SheetGuard>
      )}
      {rwEst && forecastRows && (() => {
        const row = rawExpenses.find((x: any) => x.id === rwEst)
        const k = forecastRows.cycles.findIndex((x: any) => x.startDate === activeCycle.startDate)
        if (!row || k < 0) return null
        return <SheetGuard onClose={() => setRwEst(null)}><EstimateSheet row={row} rows={forecastRows} cycleIdx={k} floorCents={floorCents}
          accountId={accountId} today={t} money={money} onClose={() => setRwEst(null)} /></SheetGuard>
      })()}
      {rwOne && forecastRows && (() => {
        const row = (rwOne.isIncome ? rawIncome : rawExpenses).find((x: any) => x.id === rwOne.id)
        const k = forecastRows.cycles.findIndex((x: any) => x.startDate === activeCycle.startDate)
        if (!row || k < 0) return null
        return <SheetGuard onClose={() => setRwOne(null)}><OneOffSheet row={row} isIncome={rwOne.isIncome} rows={forecastRows} cycleIdx={k}
          floorCents={floorCents} accountId={accountId} today={t} money={money}
          payDates={forecastRows.cycles.slice(k, k + 3).map((x: any) => addOneDay(x.endDate))} onClose={() => setRwOne(null)} /></SheetGuard>
      })()}
      {rwItem && forecastRows && (() => {
        const row = (rwItem.isIncome ? rawIncome : rawExpenses).find((x: any) => x.id === rwItem.id)
        const k = forecastRows.cycles.findIndex((x: any) => x.startDate === activeCycle.startDate)
        if (!row || k < 0) return null
        return <SheetGuard onClose={() => setRwItem(null)}><ItemSheet item={itemFor(forecastRows, row, rwItem.isIncome)} rows={forecastRows} cycleIdx={k} fromCycle
          floorCents={floorCents} accountId={accountId}
          onClose={() => setRwItem(null)} onSaved={() => { setRwItem(null); notifyDataChanged() }} /></SheetGuard>
      })()}
    </>)
  })() : null

  const rwClose = rwCloseOpen && cycleView ? (
    <CloseSheet
      start={activeCycle.startDate} end={activeCycle.endDate}
      payName={primaryIncome?.name ?? 'Pay'} payDate={nextCycleStartDate} scheduledPayCents={scheduledPayCents}
      forecastCents={activeCycle.committedClosingBalanceCents}
      estimates={varExpensesInCycle.map(e => ({ ...e, confirmed: !!overrideFor(e.id, activeCycle.startDate) }))}
      budgets={budgetCards.map(cd => ({ name: cd.name, plannedCents: cd.totalCents,
        spentCents: entriesForExpenseInCycle(cd.expenseId).reduce((t: number, e: any) => t + e.amount_cents, 0) }))}
      notSetAside={showSavings ? savingsLines.filter((l: any) => !isSetAside(l.goalId))
        .map((l: any) => ({ name: goalRow(l.goalId)?.name ?? 'Savings', amountCents: l.amountCents })) : []}
      currencySymbol={sym}
      money={money}
      onCancel={() => { setRwCloseOpen(false); reload() }}
      onSubmit={submitClose}
    />
  ) : null

  return (
    <>
      {rwClose}
      {cycleView ?? <div className="scrollarea">

        {variant === 'cycle' && !deskCycle && (
          <div className="cyc-carousel-wrap">
            <div className="cyc-carousel-label">This cycle · at a glance</div>
            <div className="cyc-carousel" ref={carouselRef} onScroll={handleCarouselScroll}>

              {nextPaymentsCard}
              {availableCard}

            </div>
            <div className="cyc-carousel-dots">
              <div className={`cyc-dot${activeCarouselDot === 0 ? ' active' : ''}`} />
              <div className={`cyc-dot${activeCarouselDot === 1 ? ' active' : ''}`} />
            </div>
          </div>
        )}

        {variant === 'forecast' && !deskForecast && forecastTop}

        {deskCycle ? (
          <div className="dcyc">
            <div className="dcyc-main">{cycleBody}</div>
            <aside className="dcyc-side">
              <div className="dcyc-side-lbl">This cycle · at a glance</div>
              {nextPaymentsCard}
              {availableCard}
              <div className="dcyc-close">{closeBlock}</div>
            </aside>
          </div>
        ) : deskForecast ? (
          <div className="dfc">
            <div className="dfc-left">{forecastTop}</div>
            <aside className="dfc-pane">
              {cycleBody}
              <div className="dcyc-close">{closeBlock}</div>
            </aside>
          </div>
        ) : cycleBody}

        {!deskCycle && !deskForecast && closeBlock}

      </div>}

      {/* ═══ OVERLAY 1 — Edit scope ═══ */}
      {editCard && (
        <div className="ov" onClick={() => setEditCard(null)}>
          <div className="sheet" onClick={e => e.stopPropagation()}>
            <button className="xbtn" onClick={() => setEditCard(null)}>×</button>
            <div className="grab" />
            {editStep === 0 && <>
              <h3>Change {editCard.name.toLowerCase()}</h3>
              <p className="sd">When should the new amount apply?</p>
              <div className={`opt${editScope==='occurrence'?' sel':''}`} onClick={() => setEditScope('occurrence')}>
                <div className="ot">Just this cycle</div>
                <div className="os">Only this cycle changes. Every other cycle keeps its amount.</div>
              </div>
              <div className={`opt${editScope==='forward'?' sel':''}`} onClick={() => setEditScope('forward')}>
                <div className="ot">From this date onward</div>
                <div className="os">The new usual amount, from this cycle on. Cycles you've changed on their own keep their change.</div>
              </div>
              <div className="navrow">
                <button className="pri" style={{ opacity: editScope ? 1 : 0.4, cursor: editScope ? 'pointer' : 'default' }}
                  onClick={() => { if (editScope) setEditStep(1) }}>Next →</button>
              </div>
            </>}
            {editStep === 1 && <>
              <h3>New amount</h3>
              <p className="sd">{editScope === 'occurrence' ? 'This cycle only.' : `The usual amount from ${fmtDate(activeCycle.startDate)} onward.`}</p>
              <div className="field">
                <label>
                  {editCard.name}{editCard.occCount > 1 ? ', each payment' : ''} — usually {editCard.unitCents ? fmt(editCard.unitCents, false) : '—'}
                  {editCard.isOverride && ` · this cycle ${fmt(Math.round(editCard.totalCents / Math.max(1, editCard.occCount)), false)}`}
                </label>
                <div className="inrow"><span className="pre">{sym}</span>
                  <input type="number" inputMode="decimal" value={editAmount} onChange={e => setEditAmount(e.target.value)} />
                </div>
              </div>
              {editScope === 'occurrence' && editCard.occCount > 1 && editAmountCents > 0 && (
                <p className="hint">It falls {editCard.occCount} times this cycle, so this cycle comes to {fmt(editAmountCents * editCard.occCount, false)}.</p>
              )}
              {editScope === 'occurrence' && editCard.isOverride && editAmountCents !== editCard.unitCents && (
                <button className="budg-reset" onClick={() => setEditAmount(String(editCard.unitCents / 100))}>
                  back to the usual {fmt(editCard.unitCents, false)}
                </button>
              )}
              {editError && <p style={{ color:'var(--floor)', fontSize:13, marginBottom:8 }}>{editError}</p>}
              <div className="navrow">
                <button onClick={() => setEditStep(0)}>Back</button>
                <button className="pri" style={{ opacity: editAmountCents > 0 && !editSaving ? 1 : 0.4 }} onClick={applyEdit}>
                  {editSaving ? 'Saving…' : `Apply ${editAmountCents > 0 ? fmt(editAmountCents, false) : ''}`}
                </button>
              </div>
            </>}
          </div>
        </div>
      )}

      {/* ═══ OVERLAY 2 — Confirm variable ═══ */}
      {varCard && (
        <div className="ov" onClick={() => setVarCard(null)}>
          <div className="sheet" onClick={e => e.stopPropagation()}>
            <button className="xbtn" onClick={() => setVarCard(null)}>×</button>
            <div className="grab" />
            <h3>Confirm {varCard.name.toLowerCase()}</h3>
            <p className="sd">Lock in the real figure for this cycle. Other cycles keep the estimate.</p>
            <div className="field">
              <label>Actual amount for this cycle</label>
              <div className="inrow"><span className="pre">{sym}</span>
                <input type="number" inputMode="decimal" value={varAmount} onChange={e => setVarAmount(e.target.value)} />
              </div>
              {varCard.baseTotalCents > 0 && <p className="hint">Estimated at {fmt(varCard.baseTotalCents, false)}.</p>}
            </div>
            {varAmountCents > 0 && varAmountCents !== varCard.baseTotalCents && (
              <div className={`opt${varAlsoUsual ? ' sel' : ''}`} onClick={() => setVarAlsoUsual(v => !v)}
                role="checkbox" aria-checked={varAlsoUsual}>
                <div className="ot">{varAlsoUsual ? '✓ ' : ''}Also use {fmt(varAmountCents, false)} as the estimate from now on</div>
                <div className="os">
                  Currently estimated at {fmt(varCard.baseTotalCents, false)}
                  {varCard.occCount > 1 ? ` (${fmt(varCard.unitCents, false)} × ${varCard.occCount})` : ''}.
                  {' '}Leave this off if this bill was unusual. Cycles you've changed on their own keep their change.
                </div>
              </div>
            )}
            {varError && <p style={{ color:'var(--floor)', fontSize:13, marginBottom:8 }}>{varError}</p>}
            <div className="navrow">
              <button onClick={() => setVarCard(null)}>Cancel</button>
              <button className="pri" style={{ opacity: varAmountCents > 0 && !varSaving ? 1 : 0.4 }} onClick={applyConfirm}>
                {varSaving ? 'Saving…' : `Confirm ${varAmountCents > 0 ? fmt(varAmountCents, false) : ''}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ═══ OVERLAY 2b — Edit income (salary / job change) ═══ */}
      {incomeEditItem && (
        <div className="ov" onClick={() => setIncomeEditItem(null)}>
          <div className="sheet" onClick={e => e.stopPropagation()}>
            <button className="xbtn" onClick={() => setIncomeEditItem(null)}>×</button>
            <div className="grab" />
            {incomeEditStep === 0 && <>
              <h3>Change {incomeEditItem.name.toLowerCase()}</h3>
              <p className="sd">Only matters if you're changing the amount — skip this if you're just updating frequency or payday.</p>
              <div className={`opt${incomeEditScope==='occurrence'?' sel':''}`} onClick={() => setIncomeEditScope('occurrence')}>
                <div className="ot">Just this cycle</div>
                <div className="os">Only this cycle changes. Every other cycle keeps its amount.</div>
              </div>
              <div className={`opt${incomeEditScope==='forward'?' sel':''}`} onClick={() => setIncomeEditScope('forward')}>
                <div className="ot">From this date onward</div>
                <div className="os">The new usual amount, from this cycle on — a raise or a new job. Cycles you've changed on their own keep their change.</div>
              </div>
              <div className="navrow">
                <button className="pri" onClick={() => setIncomeEditStep(1)}>Next →</button>
              </div>
            </>}
            {incomeEditStep === 1 && <>
              <h3>Amount, frequency &amp; payday</h3>
              <p className="sd">
                {incomeEditScope === 'occurrence' ? 'This cycle only.' : incomeEditScope === 'forward' ? `The usual amount from ${fmtDate(activeCycle.startDate)} onward.` : 'Amount unchanged.'}
                {' '}Frequency and payday always apply from your next cycle onward.
              </p>
              <div className="field">
                <label>
                  Amount{incomeEditItem.occCount > 1 ? ', each pay' : ''} — usually {fmt(incomeEditItem.unitCents, false)}
                  {incomeEditItem.isOverride && ` · this cycle ${fmt(Math.round(incomeEditItem.totalCents / Math.max(1, incomeEditItem.occCount)), false)}`}
                </label>
                <div className="inrow"><span className="pre">{sym}</span>
                  <input type="number" inputMode="decimal" value={incomeEditAmount} onChange={e => setIncomeEditAmount(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label>Frequency</label>
                <div className="freq-picker">
                  {(['weekly','fortnightly','monthly','annually'] as const).map(f => (
                    <button key={f} className={`freq-opt${incomeEditFrequency === f ? ' sel' : ''}`} onClick={() => setIncomeEditFrequency(f)}>
                      {f === 'weekly' ? 'Weekly' : f === 'fortnightly' ? 'Fortnightly' : f === 'monthly' ? 'Monthly' : 'Annually'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <label>Payday (anchor date)</label>
                <div className="inrow">
                  <input type="date" value={incomeEditAnchor} onChange={e => setIncomeEditAnchor(e.target.value)}
                    style={{ border:'none', background:'transparent', color:'var(--ink)', fontFamily:"'Space Grotesk',sans-serif", fontSize:15, fontWeight:600, width:'100%', outline:'none' }} />
                </div>
              </div>
              {incomeEditError && <p style={{ color:'var(--floor)', fontSize:13, marginBottom:8 }}>{incomeEditError}</p>}
              <div className="navrow">
                <button onClick={() => setIncomeEditStep(0)}>Back</button>
                <button className="pri" style={{ opacity: incomeEditSaving ? 0.6 : 1 }} onClick={applyIncomeEdit}>
                  {incomeEditSaving ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </>}
          </div>
        </div>
      )}

      {/* ═══ OVERLAY 3 — Close ritual ═══ */}
      {closeOpen && (
        <div className="ov" onClick={() => setCloseOpen(false)}>
          <div className="sheet" onClick={e => e.stopPropagation()}>
            <button className="xbtn" onClick={() => setCloseOpen(false)}>×</button>
            <div className="grab" />
            <div className="steps">{[0,1,2,3].map(i => <div key={i} className={`s${i <= closeStep ? ' done' : ''}`} />)}</div>
            {closeStep === 0 && <>
              <h3>Confirm what varied</h3>
              <p className="sd">Only the items estimated in advance — enter what actually arrived.</p>
              {varExpensesInCycle.length === 0
                ? <div className="skipnote">No variable expenses this cycle.</div>
                : varExpensesInCycle.map(e => (
                    <div key={e.id} className="field">
                      <label>{e.name} — estimated {fmt(e.estimatedCents, false)}</label>
                      <div className="inrow"><span className="pre">{sym}</span>
                        <input type="number" inputMode="decimal" value={closeVarActuals[e.id] || ''}
                          onChange={ev => setCloseVarActuals(p => ({ ...p, [e.id]: ev.target.value }))} />
                      </div>
                    </div>
                  ))
              }
              <div className="skipnote"><b>Budget items skipped on purpose.</b> The real balance is the check.</div>
            </>}
            {closeStep === 1 && <>
              <h3>Your real balance</h3>
              <p className="sd">Whatever your bank says right now. The next step sorts out whether your pay is already in it.</p>
              <div className="field">
                <label>Actual balance right now</label>
                <div className="inrow"><span className="pre">{sym}</span>
                  <input type="number" inputMode="decimal" value={closeRealBalance} onChange={e => setCloseRealBalance(e.target.value)} placeholder="0.00" autoFocus />
                </div>
                <p className="hint">We projected {fmt(activeCycle.committedClosingBalanceCents, false)} before pay.</p>
              </div>
            </>}
            {closeStep === 2 && <>
              <h3>Is your pay already in this balance?</h3>
              <p className="sd">
                {scheduledPayCents > 0
                  ? <>Your {primaryIncome?.name ?? 'pay'} of <b>{fmt(scheduledPayCents, false)}</b> is due <b>{payDueLabel}</b>. We need to know so it isn't counted twice.</>
                  : <>Your next pay is due <b>{payDueLabel}</b>. We need to know so it isn't counted twice.</>}
              </p>
              <div className={`opt${closePayLanded === false ? ' sel' : ''}`} onClick={() => setClosePayLanded(false)}>
                <div className="ot">No, not yet</div>
                <div className="os">We'll add it on {fmtDate(nextCycleStartDate)}.</div>
                <div className="os" style={{ display:'flex', justifyContent:'space-between', marginTop:8, paddingTop:8, borderTop:'1px solid var(--line)' }}>
                  <span>Next cycle opens at</span>
                  <b style={{ fontFamily:"'Space Grotesk',sans-serif", fontSize:15, color: closeRealCents < 0 ? 'var(--floor)' : 'var(--ink)' }}>{fmt(closeRealCents, false)}</b>
                </div>
              </div>
              <div className={`opt${closePayLanded === true ? ' sel' : ''}`} onClick={() => setClosePayLanded(true)}>
                <div className="ot">Yes, it's in</div>
                <div className="os">We'll set it aside and add it back on {fmtDate(nextCycleStartDate)}.</div>
                <div className="os" style={{ display:'flex', justifyContent:'space-between', marginTop:8, paddingTop:8, borderTop:'1px solid var(--line)' }}>
                  <span>Next cycle opens at</span>
                  <span>
                    <b style={{ fontFamily:"'Space Grotesk',sans-serif", fontSize:15, color: yesOpenCents < 0 ? 'var(--floor)' : 'var(--ink)' }}>{fmt(yesOpenCents, false)}</b>
                    {yesPayCents > 0 && <> · +{fmt(yesPayCents, false)} on {fmtDate(nextCycleStartDate)}</>}
                  </span>
                </div>
              </div>
              {closePayLanded === true && (
                <div className="field">
                  <label>Amount that landed{primaryIncome ? ` — ${primaryIncome.name}` : ''}</label>
                  <div className="inrow"><span className="pre">{sym}</span>
                    <input type="number" inputMode="decimal" value={closePayAmount} onChange={e => setClosePayAmount(e.target.value)} />
                  </div>
                  <p className="hint">Defaults to your scheduled pay. Change it if the deposit differed.</p>
                </div>
              )}
              {closePayLanded === true && yesOpenCents < 0 && (
                <div className="nudge" style={{ marginTop:4 }}>
                  That opens the next cycle at <b>{fmt(yesOpenCents, false)}</b>. If your pay hasn't actually landed, choose <b>No</b>.
                </div>
              )}
            </>}
            {closeStep === 3 && <>
              <h3>Reconcile & close</h3>
              <p className="sd">The gap between forecast and reality.</p>
              <div className="recline"><span>Projected close</span><b>{fmt(activeCycle.committedClosingBalanceCents, false)}</b></div>
              {confirmedVarTotalCents > 0 && <div className="recline"><span>Confirmed variables</span><b>−{fmt(confirmedVarTotalCents, false)}</b></div>}
              <div className="recline"><span>Your real balance</span><b>{closeBalanceEntered ? fmt(closeRealCents, false) : '—'}</b></div>
              {payLandedCents > 0 && <div className="recline"><span>Pay held for {fmtDate(nextCycleStartDate)}</span><b>−{fmt(payLandedCents, false)}</b></div>}
              <div className="recline"><span>Next cycle opens at</span><b>{fmt(adjustedRealCents, false)}</b></div>
              <div className={`recline${unaccountedCents >= 0 ? ' res' : ''}`}>
                <span>Unaccounted</span>
                <b>{unaccountedCents >= 0 ? '+' : '−'}{fmt(Math.abs(unaccountedCents), false)}</b>
              </div>
              <div className="skipnote" style={{ marginTop:13 }}>
                {unaccountedCents >= 0 ? 'Closing above forecast — expected when baselines run conservative.' : 'Closing below forecast — spent a little more than projected.'}
              </div>
            </>}
            {closeFrozen
              ? <div style={{ textAlign:'center', padding:'24px 0', fontFamily:"'Space Grotesk',sans-serif", fontSize:18, fontWeight:600, color:'var(--pos)' }}>✓ Cycle frozen</div>
              : <div className="navrow">
                  {closeStep > 0 && <button onClick={() => setCloseStep(s => s - 1)}>Back</button>}
                  {closeStep < 3
                    ? (() => {
                        // Step 1 needs a balance; step 2 needs an answer. The
                        // balance comes first now so each answer can show
                        // what it would open the next cycle at.
                        const blocked = (closeStep === 1 && !closeBalanceEntered) || (closeStep === 2 && closePayLanded === null)
                        return <button className="pri"
                          style={{ opacity: blocked ? 0.4 : 1 }}
                          onClick={() => { if (!blocked) setCloseStep(s => s + 1) }}>Next</button>
                      })()
                    : <button className="pri" style={{ opacity: closeBalanceEntered && !closeSaving ? 1 : 0.4 }} onClick={applyFreeze}>
                        {closeSaving ? 'Freezing…' : 'Freeze & start next cycle'}
                      </button>
                  }
                </div>
            }
          </div>
        </div>
      )}

      {/* ═══ OVERLAY 4 — Add to this cycle ═══ */}
      {addOpen && (
        <div className="ov" onClick={closeAddSheet}>
          <div className="sheet" onClick={e => e.stopPropagation()}>
            <button className="xbtn" onClick={closeAddSheet}>×</button>
            <div className="grab" />
            {addStep === 0 && <>
              <h3>Add to this cycle</h3>
              <p className="sd">{fmtDate(activeCycle.startDate)} – {fmtDate(activeCycle.endDate)}. Pick the kind of thing — the form adapts.</p>
              <div className="typeopt" onClick={() => selectAddType('oneoff')}>
                <div className="ti ic fix">−</div>
                <div className="tx2"><div className="tt2">One-off expense</div><div className="ts2">A single cost on a date.</div></div>
              </div>
              <div className="typeopt" onClick={() => selectAddType('income')}>
                <div className="ti ic inc">+</div>
                <div className="tx2"><div className="tt2">Money coming in</div><div className="ts2">A bonus, refund, tax return.</div></div>
              </div>
              <div className="typeopt" onClick={() => selectAddType('layby')}>
                <div className="ti ic evt">◫</div>
                <div className="tx2"><div className="tt2">Buy Now Pay Later</div><div className="ts2">Yours now, paid in instalments. Stops once paid off.</div></div>
              </div>
            </>}
            {addStep === 1 && addType === 'oneoff' && <>
              <h3>One-off expense</h3>
              <p className="sd">A single cost on a date — doesn't repeat.</p>
              <div className="field"><label>What's it for?</label>
                <div className="inrow"><input type="text" value={oneoffName} onChange={e => setOneoffName(e.target.value)} placeholder="e.g. Car registration" /></div>
              </div>
              <div className="field"><label>Amount</label>
                <div className="inrow"><span className="pre">{sym}</span>
                  <input type="number" inputMode="decimal" value={oneoffAmount} onChange={e => setOneoffAmount(e.target.value)} placeholder="0" />
                </div>
              </div>
              <div className="field"><label>Date</label>
                <div className="inrow">
                  <input type="date" value={oneoffDate} onChange={e => setOneoffDate(e.target.value)}
                    style={{ border:'none', background:'transparent', color:'var(--ink)', fontFamily:"'Space Grotesk',sans-serif", fontSize:15, fontWeight:600, width:'100%', outline:'none' }} />
                </div>
                <p className="hint">Defaults to the start of this cycle.</p>
              </div>
              {addError && <p style={{ color:'var(--floor)', fontSize:13, marginBottom:10 }}>{addError}</p>}
              <div className="navrow">
                <button onClick={() => setAddStep(0)}>Back</button>
                <button className="pri" onClick={saveOneOff} style={{ opacity: addSaving ? 0.6 : 1 }}>{addSaving ? 'Saving…' : 'Add expense'}</button>
              </div>
            </>}
            {addStep === 1 && addType === 'income' && <>
              <h3>Money coming in</h3>
              <p className="sd">A one-off amount landing in this cycle.</p>
              <div className="field"><label>What is it?</label>
                <div className="inrow"><input type="text" value={incomeName} onChange={e => setIncomeName(e.target.value)} placeholder="e.g. Tax return" /></div>
              </div>
              <div className="field"><label>Amount</label>
                <div className="inrow"><span className="pre">{sym}</span>
                  <input type="number" inputMode="decimal" value={incomeAmount} onChange={e => setIncomeAmount(e.target.value)} placeholder="0" />
                </div>
              </div>
              <div className="field"><label>Date</label>
                <div className="inrow">
                  <input type="date" value={incomeDate} onChange={e => setIncomeDate(e.target.value)}
                    style={{ border:'none', background:'transparent', color:'var(--ink)', fontFamily:"'Space Grotesk',sans-serif", fontSize:15, fontWeight:600, width:'100%', outline:'none' }} />
                </div>
              </div>
              <div className="field" style={{ marginBottom: 4 }}><label>How sure is it?</label></div>
              <div className={`opt${!incomeCertain ? ' sel' : ''}`} onClick={() => setIncomeCertain(false)} style={{ display:'flex', gap:11, alignItems:'flex-start' }}>
                <div style={{ ...certIconBase, border: '1.5px dashed var(--pos)' }}>?</div>
                <div><div className="ot">Not certain yet</div><div className="os">Shown on the cycle, but kept out of your forecast until it lands.</div></div>
              </div>
              <div className={`opt${incomeCertain ? ' sel' : ''}`} onClick={() => setIncomeCertain(true)} style={{ display:'flex', gap:11, alignItems:'flex-start' }}>
                <div style={certIconBase}>✓</div>
                <div><div className="ot">Confirmed</div><div className="os">Counts toward your projected balance, same as your pay.</div></div>
              </div>
              {addError && <p style={{ color:'var(--floor)', fontSize:13, marginBottom:10 }}>{addError}</p>}
              <div className="navrow">
                <button onClick={() => setAddStep(0)}>Back</button>
                <button className="pri" onClick={saveIncome} style={{ opacity: addSaving ? 0.6 : 1 }}>{addSaving ? 'Saving…' : 'Add income'}</button>
              </div>
            </>}
            {addStep === 1 && addType === 'layby' && <>
              <h3>Buy Now Pay Later</h3>
              <p className="sd">A fixed total, split into equal payments. Stops itself once paid off. BNPL is credit: missed payments can incur late fees.</p>
              <div className="field"><label>What's it for?</label>
                <div className="inrow"><input type="text" value={laybyName} onChange={e => setLaybyName(e.target.value)} placeholder="e.g. Winter coat" /></div>
              </div>
              <div className="field"><label>Total</label>
                <div className="inrow"><span className="pre">{sym}</span>
                  <input type="number" inputMode="decimal" value={laybyTotal} onChange={e => setLaybyTotal(e.target.value)} placeholder="0" />
                </div>
              </div>
              <div className="field"><label>Pay every</label>
                <div className="freq-picker">
                  {(['weekly','fortnightly','monthly','annually'] as const).map(f => (
                    <button key={f} className={`freq-opt${laybyFrequency === f ? ' sel' : ''}`} onClick={() => setLaybyFrequency(f)}>
                      {f === 'weekly' ? 'Weekly' : f === 'fortnightly' ? 'Fortnightly' : f === 'monthly' ? 'Monthly' : 'Annually'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="field"><label>Payments</label>
                <div className="inrow"><input type="number" inputMode="numeric" value={laybyPayments} onChange={e => setLaybyPayments(e.target.value)} placeholder="4" /></div>
              </div>
              <div className="field"><label>First payment</label>
                <div className="inrow">
                  <input type="date" value={laybyFirstDate} onChange={e => setLaybyFirstDate(e.target.value)}
                    style={{ border:'none', background:'transparent', color:'var(--ink)', fontFamily:"'Space Grotesk',sans-serif", fontSize:15, fontWeight:600, width:'100%', outline:'none' }} />
                </div>
              </div>
              {laybyCountNum > 0 && laybyTotalCents > 0 && laybyFirstDate && (
                <div className="skipnote">
                  <b>{fmt(laybyPerPaymentCents, false)}</b> per payment × {laybyCountNum}
                  {laybyRemainderCents !== 0 && <> (last payment {fmt(laybyPerPaymentCents + laybyRemainderCents, false)}, absorbs rounding)</>}
                  <br />First {fmtDate(laybyDates[0])} · last {fmtDate(laybyEndDate)}
                </div>
              )}
              {addError && <p style={{ color:'var(--floor)', fontSize:13, marginBottom:10 }}>{addError}</p>}
              <div className="navrow">
                <button onClick={() => setAddStep(0)}>Back</button>
                <button className="pri" onClick={saveLayby} style={{ opacity: laybySaving ? 0.6 : 1 }}>{laybySaving ? 'Saving…' : 'Add BNPL plan'}</button>
              </div>
            </>}
            {addStep === 2 && addType === 'layby' && laybyResult && <>
              <h3>BNPL plan added</h3>
              <p className="sd">{laybyResult.name} is now tracked across {laybyResult.count} cycles.</p>
              <div className="recline"><span>Total</span><b>{fmt(laybyResult.totalCents)}</b></div>
              <div className="recline"><span>Per payment</span><b>{fmt(laybyResult.perPaymentCents)}</b></div>
              <div className="recline res"><span>Paid off by</span><b>{fmtDate(laybyResult.endDate)}</b></div>
              <div className="navrow"><button className="pri" onClick={() => { closeAddSheet(); reload() }}>Done</button></div>
            </>}
          </div>
        </div>
      )}

      {undoEntry && (
        <div className="undo-toast" role="status">
          <span>{undoEntry.text}</span>
          <button onClick={undoLastEntry}>Undo</button>
        </div>
      )}

      {/* ═══ OVERLAY 5 — Budget spend log ═══ */}
      {logItem && (
        <div className="ov" onClick={closeLog}>
          <div className="sheet" onClick={e => e.stopPropagation()}>
            <button className="xbtn" onClick={closeLog}>×</button>
            <div className="grab" />
            <h3>{logItem.name}</h3>
            <p className="sd">This cycle · {fmtDate(activeCycle.startDate)} – {fmtDate(activeCycle.endDate)}</p>
            <datalist id="log-places">
              {rawPayees.map((p: any) => <option key={p.id} value={p.name} />)}
            </datalist>
            {entriesForExpenseInCycle(logItem.expenseId).length === 0
              ? <div className="skipnote">No spend logged yet this cycle.</div>
              : entriesForExpenseInCycle(logItem.expenseId).map((entry: any) =>
                  editingEntryId === entry.id ? (
                    <div key={entry.id} className="entry-row entry-editing">
                      <div className="entry-edit-col">
                        <input className="entry-edit-label" list="log-places" placeholder="Where? (optional)"
                          value={editEntryPlace} onChange={e => setEditEntryPlace(e.target.value)} />
                        <input className="entry-edit-label entry-edit-note" placeholder="Note (optional)"
                          value={editEntryNote} onChange={e => setEditEntryNote(e.target.value)} />
                      </div>
                      <input className="entry-edit-amount" type="number" inputMode="decimal" value={editEntryAmount} onChange={e => setEditEntryAmount(e.target.value)} />
                      <span className="entry-save" onClick={() => saveEditEntry(entry)}>save</span>
                    </div>
                  ) : (
                    <div key={entry.id} className="entry-row">
                      <div className="entry-date">{fmtDate(entry.spent_date)}</div>
                      <div className="entry-label" onClick={() => startEditEntry(entry)}>
                        {entryTitle(entry)}
                        {entrySub(entry) && <small className="entry-sub">{entrySub(entry)}</small>}
                      </div>
                      <div className="entry-amount" onClick={() => startEditEntry(entry)}>{fmt(entry.amount_cents, false)}</div>
                      <span className="entry-del" onClick={() => deleteEntry(entry)}>✕</span>
                    </div>
                  )
                )
            }
            <div className="recline" style={{ marginTop: 4 }}>
              <span>Total logged</span>
              <b>{fmt(entriesForExpenseInCycle(logItem.expenseId).reduce((s: number, e: any) => s + e.amount_cents, 0), false)}</b>
            </div>
          </div>
        </div>
      )}

      {/* ═══ OVERLAY 6 — One-off management ═══ */}
      {oneOffItem && (
        <div className="ov" onClick={() => setOneOffItem(null)}>
          <div className="sheet" onClick={e => e.stopPropagation()}>
            <button className="xbtn" onClick={() => setOneOffItem(null)}>×</button>
            <div className="grab" />
            <h3>{oneOffItem.oneOffKind === 'income' ? 'Money coming in' : 'One-off expense'}</h3>
            <p className="sd">{oneOffItem.oneOffDateStr} · one-off</p>
            <div className="field"><label>What is it?</label>
              <div className="inrow"><input type="text" value={oneOffName} onChange={e => setOneOffName(e.target.value)} /></div>
            </div>
            <div className="field"><label>Amount</label>
              <div className="inrow"><span className="pre">{sym}</span>
                <input type="number" inputMode="decimal" value={oneOffAmt} onChange={e => setOneOffAmt(e.target.value)} />
              </div>
            </div>
            {oneOffItem.oneOffKind === 'income' && <>
              <div className="field" style={{ marginBottom: 4 }}><label>How sure is it?</label></div>
              <div className={`opt${!oneOffCertain ? ' sel' : ''}`} onClick={() => setOneOffCertain(false)} style={{ display:'flex', gap:11, alignItems:'flex-start' }}>
                <div style={{ ...certIconBase, border: '1.5px dashed var(--pos)' }}>?</div>
                <div><div className="ot">Not certain yet</div><div className="os">Kept out of your forecast until it lands.</div></div>
              </div>
              <div className={`opt${oneOffCertain ? ' sel' : ''}`} onClick={() => setOneOffCertain(true)} style={{ display:'flex', gap:11, alignItems:'flex-start' }}>
                <div style={certIconBase}>✓</div>
                <div><div className="ot">Confirmed</div><div className="os">Counts toward your projected balance.</div></div>
              </div>
            </>}
            {oneOffError && <p style={{ color:'var(--floor)', fontSize:13, marginTop:8, marginBottom:0 }}>{oneOffError}</p>}
            <div className="navrow">
              <button onClick={() => setOneOffItem(null)}>Cancel</button>
              <button className="pri" onClick={saveOneOffEdits} style={{ opacity: oneOffSaving ? 0.6 : 1 }}>
                {oneOffSaving ? 'Saving…' : 'Save changes'}
              </button>
            </div>
            <button onClick={deleteOneOff} style={{
              display:'block', width:'100%', marginTop:12, padding:'10px',
              background:'none', border:'none', cursor:'pointer',
              color:'var(--floor)', fontSize:13, fontWeight:600,
              fontFamily:"'Space Grotesk',sans-serif",
              opacity: oneOffDeleting ? 0.6 : 1,
            }}>
              {oneOffDeleting ? 'Removing…' : oneOffItem.oneOffKind === 'income' ? 'Delete this income' : 'Delete this expense'}
            </button>
          </div>
        </div>
      )}

      {/* ── confirm what went out ── */}
      {payConfOpen && rawCredit && (() => {
        const cents = Math.round(parseFloat(payConfStr || '0') * 100)
        const diff = cents - creditPaymentCents
        return (
          <div className="ov" onClick={e => { if (e.target === e.currentTarget) setPayConfOpen(false) }}>
            <div className="sheet">
              <button className="xbtn" onClick={() => setPayConfOpen(false)}>×</button>
              <div className="grab" />
              <h3>Did it go out?</h3>
              <p className="sd">
                Enter what actually left your account for {rawCredit.name}. The forecast uses this
                amount for this cycle, and the card balance moves by it.
              </p>
              <div className="field">
                <label>Amount paid</label>
                <div className="inrow"><span className="pre">{sym}</span>
                  <input type="number" inputMode="decimal" value={payConfStr} autoFocus
                    onChange={e => setPayConfStr(e.target.value)} />
                </div>
                <p className="hint">
                  {Math.abs(diff) < 100
                    ? <>Matches the plan.</>
                    : <>Planned {fmt(creditPaymentCents, false)} — you paid {fmt(Math.abs(diff), false)} {diff > 0 ? 'more' : 'less'}.</>}
                  {creditMinimumCents > 0 && cents < creditMinimumCents && (
                    <> <b style={{ color: 'var(--floor)' }}>That is under the {fmt(creditMinimumCents, false)} minimum.</b></>
                  )}
                </p>
              </div>
              <div className="navrow">
                <button onClick={() => setPayConfOpen(false)}>Cancel</button>
                <button className="pri" style={{ background: 'var(--credit)' }}
                  onClick={markCreditPaid} disabled={cardSaving}>
                  {cardSaving ? 'Saving…' : 'Confirm'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ── update the card balance ── */}
      {cardBalOpen && rawCredit && (() => {
        const cents = Math.round(parseFloat(cardBalStr || '0') * 100)
        const predicted = predictedCardToday()
        const diff = cents - predicted
        return (
          <div className="ov" onClick={e => { if (e.target === e.currentTarget) setCardBalOpen(false) }}>
            <div className="sheet">
              <button className="xbtn" onClick={() => setCardBalOpen(false)}>×</button>
              <div className="grab" />
              <h3>Update card balance</h3>
              <p className="sd">
                Whatever your banking app shows for {rawCredit.name} right now. The plan re-runs from
                today each time — update it as often as you like.
              </p>
              <div className="field">
                <label>Balance today</label>
                <div className="inrow"><span className="pre">{sym}</span>
                  <input type="number" inputMode="decimal" value={cardBalStr} autoFocus
                    onChange={e => setCardBalStr(e.target.value)} />
                </div>
                <p className="hint">
                  The forecast expects <b>{fmt(predicted, false)}</b> today.{' '}
                  {Math.abs(diff) < 100
                    ? <>That matches.</>
                    : diff > 0
                      ? <>{fmt(diff, false)} more owing — likely card spending since your last update.</>
                      : <>{fmt(-diff, false)} less owing than expected.</>}
                </p>
              </div>
              <div className="navrow">
                <button onClick={() => setCardBalOpen(false)}>Cancel</button>
                <button className="pri" style={{ background: 'var(--credit)' }}
                  onClick={saveCardBalance} disabled={cardSaving}>
                  {cardSaving ? 'Saving…' : 'Save balance'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ── this cycle's card payment: one sheet for all of it ── */}
      {adjOpen && rawCredit && (
        <div className="ov" onClick={e => { if (e.target === e.currentTarget) setAdjOpen(false) }}>
          <div className="sheet">
            <button className="xbtn" onClick={() => setAdjOpen(false)}>×</button>
            <div className="grab" />
            <h3>{rawCredit.name}</h3>
            <p className="sd">
              {status === 'now' ? 'This cycle' : 'Cycle'} · {fmtDate(activeCycle.startDate)} – {fmtDate(activeCycle.endDate)}
              {creditDueDate && <> · due {fmtDate(creditDueDate)}</>}
            </p>

            {creditState === 'paid' ? (
              <div className="crs-pays">
                <div className="k">Paid this cycle</div>
                <div className="v">{fmt(creditPaidCents, false)}</div>
                <div className="d">Confirmed. The forecast uses this amount, and the card balance moves by it.</div>
              </div>
            ) : (
              <div className="crs-pays">
                <div className="k">Pay this cycle</div>
                <label className="crs-amt">
                  <span>{sym}</span>
                  <input type="number" inputMode="decimal" value={adjPayStr}
                    aria-label="Amount to pay this cycle"
                    onChange={e => setAdjPayStr(e.target.value)} />
                </label>
                <div className="crs-tag">
                  {adjIsPlan ? 'Your plan. Later cycles follow it too.'
                    : adjTooLow ? <><span className="bad">Under the {fmt(creditMinimumCents, false)} minimum.</span> If less goes out, confirm the real amount once it has.</>
                    : adjOverMax ? <><span className="bad">{fmt(adjPayCents - creditSpareCents, false)} more than fits.</span> See the red cycles below.</>
                    : 'This cycle only, then back to your plan.'}
                </div>

                {/* Minimum on the left, the most that fits on the right, the plan
                    marked. The input is the track itself, filled up to the thumb, the
                    same way as the Credit page's slider. */}
                <div className="crs-track">
                  <button type="button" className={`flag${adjIsPlan ? ' on' : ''}`}
                    style={{ left: `calc(11px + (100% - 22px) * ${planPct / 100})`,
                      transform: planPct > 75 ? 'translateX(calc(-100% + 8px))' : planPct < 25 ? 'translateX(-8px)' : 'translateX(-50%)' }}
                    onClick={() => setAdjPayStr(payStr(planHereCents))}>
                    your plan {fmt(planHereCents, false)} ▾
                  </button>
                  <div className="mark" style={{ left: `calc(11px + (100% - 22px) * ${planPct / 100})` }} />
                  <input type="range" min={sliderFloor} max={sliderMax} step={100}
                    aria-label="Amount to pay this cycle"
                    style={{ background: `linear-gradient(to right, var(--credit) ${sliderPct(adjPayCents)}%, var(--line) ${sliderPct(adjPayCents)}%)` }}
                    value={Math.min(Math.max(adjPayCents, sliderFloor), sliderMax)}
                    onChange={e => setAdjPayStr(payStr(Math.max(creditMinimumCents, parseInt(e.target.value, 10))))} />
                </div>
                <div className="crs-ends">
                  <button type="button" className={adjPayCents === sliderMin && !adjIsPlan ? 'on' : ''}
                    onClick={() => setAdjPayStr(payStr(sliderMin))}>
                    <b>{fmt(sliderMin, false)}</b>{sliderMin > 0 ? 'minimum' : 'none due'}
                  </button>
                  <button type="button" className={`r${Math.abs(adjPayCents - creditSpareCents) < 100 ? ' on' : ''}`}
                    onClick={() => setAdjPayStr(payStr(creditSpareCents))}>
                    <b>{fmt(creditSpareCents, false)}</b>most that fits
                  </button>
                </div>
              </div>
            )}

            {creditState !== 'paid' && <>
              {/* account balance, cycle by cycle */}
              <div className="cr-chart-k" style={{ marginTop: 14 }}>
                <span>Your account, each cycle</span>
                <span>lowest {fmt(creditWorstBank, false)}</span>
              </div>
              <div className="cr-bars">
                {(() => {
                  const top = Math.max(...creditBankSeries, floorCents * 1.4, 1)
                  return <>
                    {creditBankSeries.map((v, i) => {
                      const cls = v < 0 ? 'breach' : v < floorCents ? 'low' : ''
                      // Every label would collide at this width, so date every third.
                      const showLabel = i % 3 === 0 || i === creditBankSeries.length - 1
                      return (
                        <div key={i} className={`cr-bar ${cls}`}
                          style={{ height: Math.max((Math.max(v, 0) / top) * 44, 3) + 'px' }}>
                          {showLabel && (
                            <span className="cr-bx">{cycleTickLabel(adjShown[i].startDate, creditBaseYear)}</span>
                          )}
                        </div>
                      )
                    })}
                    {floorCents > 0 && (
                      <div className="cr-floor" style={{ bottom: (16 + (floorCents / top) * 44) + 'px' }}>
                        <span>floor {fmt(floorCents, false)}</span>
                      </div>
                    )}
                  </>
                })()}
              </div>

              {/* The bars carry the good news; only a problem gets words. */}
              {creditWorstBank < floorCents && (
                <div className="cr-warn">
                  <b>The cycle starting {adjShown[creditWorstIdx] ? cycleDateLabel(adjShown[creditWorstIdx].startDate, creditBaseYear) : '—'} drops to {fmt(creditWorstBank, false)}</b>
                  {creditWorstBank < 0
                    ? <> — that would overdraw the account.</>
                    : <>, under your {fmt(floorCents, false)} floor.</>}
                </div>
              )}
              {/* When the card clears and what the choice does to interest, in one line. */}
              <div className="crs-foot">
                {adjCleared
                  ? <>Card cleared in the cycle starting <b>{cycleDateLabel(adjCleared.startDate, creditBaseYear)}</b></>
                  : <>Card not cleared within the {adjAhead.length} cycles forecast</>}
                {!adjIsPlan && clearedShift !== null && (
                  <>{' · '}{clearedShift === 0 ? 'same as your plan'
                    : <span className={clearedShift > 0 ? 'worse' : 'better'}>
                        {Math.abs(clearedShift)} cycle{Math.abs(clearedShift) === 1 ? '' : 's'} {clearedShift > 0 ? 'later' : 'sooner'} than your plan
                      </span>}</>
                )}
                {!adjIsPlan && (
                  <>{' · '}{Math.abs(adjInterestDiff) < 100
                    ? 'same interest'
                    : <span className={adjInterestDiff > 0 ? 'worse' : 'better'}>
                        {(adjInterestDiff > 0 ? '+' : '−') + fmt(Math.abs(adjInterestDiff), false)} interest
                      </span>}</>
                )}
              </div>
            </>}

            {/* The two other things you do with the card this cycle. */}
            {(status === 'now' || status === 'overdue' || creditState === 'paid') && (
              <div className="crs-links">
                <button type="button" className="crs-link" onClick={sheetToConfirm}>
                  <span className="lt">
                    <span className="n">
                      {creditState === 'paid' ? 'Change the amount paid'
                        : creditState === 'due' ? 'Confirm what went out' : "I've paid it"}
                    </span>
                    <span className="s">
                      {creditState === 'paid' ? 'Correct it if the real amount was different. Undo is on the card.'
                        : creditState === 'due' ? 'The due date has passed. Enter the real amount.'
                        : 'Record what actually went out. Paying early counts.'}
                    </span>
                  </span>
                  <span className="go">→</span>
                </button>
                {(status === 'now' || status === 'overdue') && (
                  <button type="button" className="crs-link" onClick={sheetToBalance}>
                    <span className="lt">
                      <span className="n">Update card balance</span>
                      <span className="s">
                        {rawCredit.balance_as_of
                          ? <>Last {fmt(rawCredit.current_balance_cents ?? 0, false)} on {fmtDate(rawCredit.balance_as_of)} · expected {fmt(predictedCardToday(), false)} today</>
                          : <>Expected {fmt(predictedCardToday(), false)} today</>}
                      </span>
                    </span>
                    <span className="go">→</span>
                  </button>
                )}
              </div>
            )}

            <div className="navrow">
              <button onClick={() => setAdjOpen(false)}>{creditState === 'paid' ? 'Close' : 'Cancel'}</button>
              {creditState !== 'paid' && (
                <button className="pri" style={{ background: 'var(--credit)' }}
                  onClick={saveCreditAdjust} disabled={adjSaving || adjTooLow}>
                  {adjSaving ? 'Saving…'
                    : adjIsPlan ? (cycleOverride ? 'Back to my plan' : 'Keep my plan')
                    : `Pay ${fmt(adjPayCents, false)} this cycle`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── goal detail ── */}
      {savTarget && (() => {
        const g = savTarget
        const saved  = savedSoFar(g.id)
        const target = g.target_cents
        const plan   = planSaysBy(g.id)
        const pct     = target > 0 ? Math.min(100, Math.round((saved / target) * 100)) : 0
        const planPct = target > 0 ? Math.min(100, Math.round((plan  / target) * 100)) : 0
        const remaining = Math.max(0, target - saved)
        const reached = remaining <= 0

        // One box per cycle: ticked, missed, this one, still to come. A plain
        // expense cannot tell you which cycles actually happened — this can.
        const steps: { start: string; state: 'ok' | 'miss' | 'now' | 'todo' }[] = []
        for (let i = 0; i < Math.min(g.cycles_total + 6, 14); i++) {
          const d = addDays(parseDate(g.start_cycle_start), i * 14)
          const iso = formatDate(d)
          const ticked = savingsDone.some((c: any) => c.savings_goal_id === g.id && c.cycle_start === iso)
          const isNow = iso === activeCycle.startDate
          const past  = iso < activeCycle.startDate
          steps.push({ start: iso, state: ticked ? 'ok' : isNow ? 'now' : past ? 'miss' : 'todo' })
        }
        const missed = steps.filter(x => x.state === 'miss').length
        const ticks  = steps.filter(x => x.state === 'ok').length

        return (
          <div className="ov" onClick={e => { if (e.target === e.currentTarget) setSavTarget(null) }}>
            <div className="sheet">
              <button className="xbtn" onClick={() => setSavTarget(null)}>×</button>
              <div className="grab" />
              <h3>{g.name}</h3>
              <p className="sd">
                Saving {fmt(target, false)} · {fmt(g.per_cycle_cents, false)} a cycle ·
                started {fmtDate(g.start_cycle_start)}
              </p>

              <div className="sav-hero">
                <div className="sh-top">
                  <div>
                    <div className="sh-k">Set aside</div>
                    <div className="sh-v" style={reached ? { color: 'var(--pos)' } : undefined}>
                      {fmt(saved, false)} <small>of {fmt(target, false)}</small>
                    </div>
                  </div>
                  <div className="sh-r">
                    {reached
                      ? <span className="chip sav-ready">ready to buy</span>
                      : <>
                          <div className="v">{fmt(remaining, false)}</div>
                          <div className="l">still to go</div>
                        </>}
                  </div>
                </div>
                <div className="sav-bar">
                  <div className="fill" style={{ width: pct + '%' }} />
                  {planPct > 0 && planPct < 100 && (
                    <div className="plan-tick" style={{ left: planPct + '%' }} />
                  )}
                </div>
                {!reached && plan > saved && (
                  <div className="sav-legend">
                    the plan says {fmt(plan, false)} by now — you are {fmt(plan - saved, false)} behind
                  </div>
                )}
              </div>

              <div className="sav-tl-k">
                <span>Each cycle</span>
                <span>{ticks} set aside{missed > 0 && <> · {missed} missed</>}</span>
              </div>
              <div className="sav-tl">
                {steps.map(step => (
                  <div key={step.start} className="sav-step">
                    <div className={`sav-dot ${step.state}`}>
                      {step.state === 'ok' ? '✓' : step.state === 'miss' ? '–' : step.state === 'now' ? '·' : ''}
                    </div>
                    <div className="sav-when">{cycleTickLabel(step.start, baseYearOf(cycles))}</div>
                  </div>
                ))}
              </div>

              {reached ? (
                <>
                  <button className="addbtn" style={{ background: 'var(--pos)', color: '#fff', borderStyle: 'solid', marginTop: 16 }}
                    disabled={savBusy} onClick={() => completeGoal(g)}>
                    Mark as bought
                  </button>
                  <p className="hint" style={{ marginTop: 8 }}>
                    The money already left your spendable balance as you saved it, so buying this
                    changes nothing in the forecast — that is what the savings were for.
                  </p>
                </>
              ) : (
                <div className="sav-acts">
                  <div className="sav-act" onClick={() => { setSavTarget(null); openSavAdjust(g) }}>
                    <div className="sa-ic">±</div>
                    <div className="sa-tx">
                      <div className="n">Change the amount</div>
                      <div className="d">this cycle only, or from now on</div>
                    </div>
                    <div className="sa-go">→</div>
                  </div>
                  <div className="sav-act" onClick={() => { setSavTarget(null); openSavFix(g) }}>
                    <div className="sa-ic">=</div>
                    <div className="sa-tx">
                      <div className="n">Correct the total</div>
                      <div className="d">if you dipped into it, or put extra in</div>
                    </div>
                    <div className="sa-go">→</div>
                  </div>
                  <div className="sav-act danger" onClick={() => stopSaving(g)}>
                    <div className="sa-ic">×</div>
                    <div className="sa-tx">
                      <div className="n">Stop saving for this</div>
                      <div className="d">keeps what is set aside, removes future cycles</div>
                    </div>
                    <div className="sa-go">→</div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )
      })()}

      {/* ── change the amount ── */}
      {savAdjust && (() => {
        const cents = Math.max(0, Math.round(parseFloat(savAdjAmount || '0') * 100))
        const saved = savedSoFar(savAdjust.id)
        const left  = Math.max(0, savAdjust.target_cents - saved)
        const after = Math.max(0, left - cents)
        const restCycles = cents > 0 ? Math.ceil(after / Math.max(savAdjust.per_cycle_cents, 1)) : 0
        const allCycles  = cents > 0 ? Math.ceil(left / cents) : 0
        return (
          <div className="ov" onClick={e => { if (e.target === e.currentTarget) setSavAdjust(null) }}>
            <div className="sheet">
              <button className="xbtn" onClick={() => setSavAdjust(null)}>×</button>
              <div className="grab" />
              <h3>Change the amount</h3>
              <p className="sd">What you set aside for {savAdjust.name}.</p>

              <div className="field">
                <label>Each cycle</label>
                <div className="inrow">
                  <span className="pre">{sym}</span>
                  <input type="number" inputMode="decimal" value={savAdjAmount}
                    onChange={e => setSavAdjAmount(e.target.value)} />
                </div>
              </div>

              <div className="cr-scope">
                <button className={savAdjScope === 'once' ? 'on' : ''} onClick={() => setSavAdjScope('once')}>
                  Just this cycle<small>back to {fmt(savAdjust.per_cycle_cents, false)} after</small>
                </button>
                <button className={savAdjScope === 'always' ? 'on' : ''} onClick={() => setSavAdjScope('always')}>
                  From now on<small>changes the plan</small>
                </button>
              </div>

              <div className="sav-diff">
                {savAdjScope === 'once' ? (
                  <>
                    <div className="row"><span className="l">This cycle</span><span className="v">{fmt(cents, false)}</span></div>
                    <div className="row"><span className="l">Then back to</span><span className="v">{fmt(savAdjust.per_cycle_cents, false)}</span></div>
                    <div className="row"><span className="l">Cycles left after that</span><span className="v">{restCycles}</span></div>
                  </>
                ) : (
                  <>
                    <div className="row"><span className="l">Every cycle from now</span><span className="v">{fmt(cents, false)}</span></div>
                    <div className="row"><span className="l">Still to save</span><span className="v">{fmt(left, false)}</span></div>
                    <div className="row"><span className="l">Cycles left</span><span className="v">{cents > 0 ? allCycles : '—'}</span></div>
                  </>
                )}
              </div>

              <div className="navrow">
                <button onClick={() => setSavAdjust(null)}>Cancel</button>
                <button className="pri" style={{ background: 'var(--pos)' }}
                  onClick={saveSavAdjust} disabled={savBusy}>
                  {savBusy ? 'Saving…' : 'Apply'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ── correct the total ── */}
      {savFixTotal && (() => {
        const cents = Math.max(0, Math.round(parseFloat(savFixAmount || '0') * 100))
        const ticked = savingsDone.filter((c: any) => c.savings_goal_id === savFixTotal.id).length
        const byTicks = ticked * savFixTotal.per_cycle_cents
        const delta = cents - byTicks
        const left = Math.max(0, savFixTotal.target_cents - cents)
        const cyclesLeft = Math.ceil(left / Math.max(savFixTotal.per_cycle_cents, 1))
        return (
          <div className="ov" onClick={e => { if (e.target === e.currentTarget) setSavFixTotal(null) }}>
            <div className="sheet">
              <button className="xbtn" onClick={() => setSavFixTotal(null)}>×</button>
              <div className="grab" />
              <h3>Correct the total</h3>
              <p className="sd">
                For when what is actually set aside does not match what you ticked. This is about
                the past — changing what you save from here is a different thing.
              </p>

              <div className="field">
                <label>Actually set aside</label>
                <div className="inrow">
                  <span className="pre">{sym}</span>
                  <input type="number" inputMode="decimal" value={savFixAmount}
                    onChange={e => setSavFixAmount(e.target.value)} />
                </div>
                <p className="hint">
                  You ticked {ticked} {ticked === 1 ? 'cycle' : 'cycles'}, totalling {fmt(byTicks, false)}.
                  {delta < 0 && <> Setting {fmt(cents, false)} records that {fmt(-delta, false)} was used.</>}
                  {delta > 0 && <> Setting {fmt(cents, false)} records {fmt(delta, false)} extra put in.</>}
                  {delta === 0 && <> That matches.</>}
                </p>
              </div>

              <div className="sav-diff">
                <div className="row"><span className="l">Still to save</span><span className="v">{fmt(left, false)}</span></div>
                <div className="row">
                  <span className="l">At {fmt(savFixTotal.per_cycle_cents, false)} a cycle</span>
                  <span className="v">{cyclesLeft} more {cyclesLeft === 1 ? 'cycle' : 'cycles'}</span>
                </div>
              </div>

              <div className="navrow">
                <button onClick={() => setSavFixTotal(null)}>Cancel</button>
                <button className="pri" style={{ background: 'var(--pos)' }}
                  onClick={saveSavFix} disabled={savBusy}>
                  {savBusy ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}
    </>
  )
}
