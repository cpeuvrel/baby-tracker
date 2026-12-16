import { formatDuration } from './duration'
import type { DateRange } from './timeline'
import type { BathEntry, DiaperEntry, DiaperType, FeedingEntry, MedicationEntry, SleepEntry } from '../types/models'

export type SummaryRowId = 'bottle' | 'solid' | 'sleep' | 'diaper' | 'bath' | 'medication'

export interface SummaryRow {
  id: SummaryRowId
  title: string
  count: number
  lines: string[]
}

export interface SummaryEntries {
  feeding: FeedingEntry[]
  sleep: SleepEntry[]
  diaper: DiaperEntry[]
  medication: MedicationEntry[]
  bath: BathEntry[]
}

const DIAPER_ORDER: { type: DiaperType; label: string }[] = [
  { type: 'wet', label: 'wet' },
  { type: 'dirty', label: 'dirty' },
  { type: 'both', label: 'wet + dirty' },
  { type: 'dry', label: 'dry' },
]

function isInRange(iso: string, range: DateRange): boolean {
  const time = new Date(iso).getTime()
  return time >= range.start.getTime() && time < range.end.getTime()
}

/**
 * Longest awake gap between two sleeps that still makes them one stretch: a brief waking in the
 * night (or a sleep logged in two parts, 20:00–22:00 then 22:00–06:00) is one night.
 */
export const SLEEP_CHAIN_GAP_MS = 15 * 60 * 1000

function sleepEndMs(entry: SleepEntry, now: Date): number {
  return entry.endedAt ? new Date(entry.endedAt).getTime() : now.getTime()
}

/**
 * When the baby really woke up after each sleep: the end of the stretch of back-to-back sleeps
 * it belongs to (a running one: `now`), keyed by sleep id.
 */
function stretchEnds(entries: SleepEntry[], now: Date): Map<string, { end: number; running: boolean }> {
  const sorted = [...entries].sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime())
  const result = new Map<string, { end: number; running: boolean }>()
  let stretch: SleepEntry[] = []
  let stretchEnd = -Infinity
  let running = false
  const close = () => {
    for (const entry of stretch) result.set(entry.id, { end: stretchEnd, running })
  }
  for (const entry of sorted) {
    const start = new Date(entry.startedAt).getTime()
    if (stretch.length > 0 && start - stretchEnd > SLEEP_CHAIN_GAP_MS) {
      close()
      stretch = []
      stretchEnd = -Infinity
      running = false
    }
    stretch.push(entry)
    const end = sleepEndMs(entry, now)
    if (end >= stretchEnd) {
      stretchEnd = end
      running = !entry.endedAt
    }
  }
  close()
  return result
}

/**
 * Each sleep's full length if the baby woke up within `range` (a running sleep: if `now` is in
 * it, counted up to `now`), else no entry: sleeps are never split, they count on the day they
 * end. Back-to-back sleeps (see `SLEEP_CHAIN_GAP_MS`) count together, on the day the last one
 * ends: 20:00–22:00 then 22:00–06:00 is ten hours on the morning. The app's one rule for a
 * day's total sleep (Today recap, Summary, History).
 */
export function countedSleepSeconds(entries: SleepEntry[], range: DateRange, now: Date): number[] {
  const ends = stretchEnds(entries, now)
  const counted: number[] = []
  for (const entry of entries) {
    const stretch = ends.get(entry.id)
    if (!stretch) continue
    const inRange = stretch.running
      ? stretch.end >= range.start.getTime() && stretch.end <= range.end.getTime()
      : stretch.end >= range.start.getTime() && stretch.end < range.end.getTime()
    if (!inRange) continue
    const seconds = Math.max(0, Math.round((sleepEndMs(entry, now) - new Date(entry.startedAt).getTime()) / 1000))
    if (seconds > 0) counted.push(seconds)
  }
  return counted
}

function uniqueValues(values: string[]): string[] {
  return [...new Set(values)]
}

/**
 * Per-category totals for the Summary sheet. Categories with nothing in the
 * range are left out; sleeps count whole, in the range the baby woke up in.
 */
export function buildActivitySummary(entries: SummaryEntries, range: DateRange, now: Date): SummaryRow[] {
  const rows: SummaryRow[] = []

  const bottles = entries.feeding.filter((entry) => entry.type === 'bottle' && isInRange(entry.occurredAt, range))
  if (bottles.length > 0) {
    const totalMl = bottles.reduce((sum, entry) => sum + (entry.volumeMl ?? 0), 0)
    rows.push({ id: 'bottle', title: 'Bottle Feed', count: bottles.length, lines: [`${totalMl} mL total`] })
  }

  const solids = entries.feeding.filter((entry) => entry.type === 'solid' && isInRange(entry.occurredAt, range))
  if (solids.length > 0) {
    const foods = uniqueValues(solids.map((entry) => entry.foodType).filter((food): food is string => !!food))
    rows.push({ id: 'solid', title: 'Solids', count: solids.length, lines: foods.length > 0 ? [foods.join(', ')] : [] })
  }

  const sleeps = countedSleepSeconds(entries.sleep, range, now)
  if (sleeps.length > 0) {
    const totalSeconds = sleeps.reduce((sum, seconds) => sum + seconds, 0)
    rows.push({
      id: 'sleep',
      title: 'Sleep',
      count: sleeps.length,
      lines: [`${formatDuration(totalSeconds)} total sleep`],
    })
  }

  const diapers = entries.diaper.filter((entry) => isInRange(entry.occurredAt, range))
  if (diapers.length > 0) {
    const counts = DIAPER_ORDER.map(({ type, label }) => ({
      label,
      count: diapers.filter((entry) => entry.type === type).length,
    })).filter(({ count }) => count > 0)
    rows.push({
      id: 'diaper',
      title: 'Diaper',
      count: diapers.length,
      lines: [counts.map(({ label, count }) => `${count} ${label}`).join(', ')],
    })
  }

  const baths = entries.bath.filter((entry) => isInRange(entry.occurredAt, range))
  if (baths.length > 0) {
    rows.push({ id: 'bath', title: 'Bath', count: baths.length, lines: [] })
  }

  const doses = entries.medication.filter((entry) => isInRange(entry.givenAt, range))
  if (doses.length > 0) {
    rows.push({
      id: 'medication',
      title: 'Medication',
      count: doses.length,
      lines: [uniqueValues(doses.map((entry) => entry.name)).join(', ')],
    })
  }

  return rows
}

export interface TodayTotals {
  /** Bottle volume drunk over the range. */
  bottleMl: number
  sleepSeconds: number
  diapers: number
}

/** Headline totals for the recap above the activity cards. */
export function buildTodayTotals(entries: SummaryEntries, range: DateRange, now: Date): TodayTotals {
  return {
    bottleMl: entries.feeding
      .filter((entry) => entry.type === 'bottle' && isInRange(entry.occurredAt, range))
      .reduce((sum, entry) => sum + (entry.volumeMl ?? 0), 0),
    sleepSeconds: countedSleepSeconds(entries.sleep, range, now).reduce((sum, seconds) => sum + seconds, 0),
    diapers: entries.diaper.filter((entry) => isInRange(entry.occurredAt, range)).length,
  }
}
