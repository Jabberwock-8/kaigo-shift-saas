import { parseTimeToHours } from '../../lib/dateUtils'
import { PREV_TAIL_DAYS } from './gridUtils'
import type { AssignmentGrid, GenerateInput } from './types'

type Clock = { start: number; end: number }
type PartialNeighborLimit = { day: number; earliestStart?: number; latestEnd?: number }

function minutes(time: string | undefined): number | null {
  const hours = parseTimeToHours(time)
  return hours != null && Number.isFinite(hours) ? Math.round(hours * 60) : null
}

/** 日勤交換の前後で、同じ職員・同じ2勤務日の休息不足が新しく生じたり深くなったりしないか。 */
export function makeDaySwapRestGuard(input: GenerateInput, original: AssignmentGrid) {
  if (input.settings.minRestHours == null) {
    return (_staffId: string, _changedRow: AssignmentGrid[string]) => true
  }
  const minimum = input.settings.minRestHours * 60
  const clocks = new Map<string, Clock>()
  const partialStarts = new Map<string, number | null>()
  for (const p of input.shiftPatterns) {
    if (!p.isWork) continue
    const start = minutes(p.startTime)
    const end = minutes(p.endTime)
    if (start == null || end == null) {
      // 時刻のない明けは独立した出退勤時刻を仮定しない。通常勤務・夜勤は時刻不明でも実勤務として残す。
      if (p.category !== 'afterNight' || start != null || end != null) partialStarts.set(p.id, start)
      continue
    }
    // HH:MMを分にして端数誤差を避ける。shiftDurationHours と同じく同時刻の終了は翌日。
    clocks.set(p.id, { start, end: end + (end <= start ? 1440 : 0) })
  }

  // 時刻のある勤務を順に比較する。休日や時刻のない明け・勤務には時刻を仮定しない。
  // 当月1日より前は既知の前月末のみ。翌月の勤務はこの入力には含まれない。
  function* shortIntervals(staffId: string, row: AssignmentGrid[string]): Generator<[string, number]> {
    let previousDay: number | undefined
    let previousEnd = 0
    const tail = input.prevTail?.[staffId]
    for (let day = tail ? 1 - PREV_TAIL_DAYS : 1; day <= input.daysInMonth; day++) {
      const id = day < 1 ? tail?.[day] : row[day]
      const clock = id ? clocks.get(id) : undefined
      if (!clock) continue
      if (previousDay !== undefined && day >= 1) {
        const gap = day * 1440 + clock.start - previousEnd
        if (gap < minimum) yield [`${previousDay}/${day}`, gap]
      }
      previousDay = day
      previousEnd = day * 1440 + clock.end
    }
  }

  // 交換するのは時刻のそろった日勤同士。隣の実勤務が不完全なときは、元の勤務日と時刻から許せる範囲を先に控える。
  function limitsBesidePartialShifts(staffId: string, row: AssignmentGrid[string]) {
    const limits: PartialNeighborLimit[] = []
    if (!partialStarts.size) return limits
    const tail = input.prevTail?.[staffId]
    let previousDay: number | undefined
    let previousClock: Clock | undefined
    for (let day = tail ? 1 - PREV_TAIL_DAYS : 1; day <= input.daysInMonth; day++) {
      const id = day < 1 ? tail?.[day] : row[day]
      if (!id) continue
      const clock = clocks.get(id)
      if (!clock && !partialStarts.has(id)) continue
      if (previousDay !== undefined && day >= 1) {
        if (!previousClock && clock) {
          // 前の実勤務の終了日・時刻が確定しない。次の始業を早めなければ不足は悪化しない。
          limits.push({ day, earliestStart: clock.start })
        } else if (previousClock && previousDay >= 1 && !clock) {
          const start = partialStarts.get(id)
          // 次の始業が既知なら必要休息を満たす範囲まで延長可。既存不足の場合や始業不明なら元の終業が上限。
          const latestEnd = start == null ? previousClock.end : Math.max(previousClock.end, (day - previousDay) * 1440 + start - minimum)
          limits.push({ day: previousDay, latestEnd })
        }
      }
      previousDay = day
      previousClock = clock
    }
    return limits
  }

  const originalGaps = new Map<string, Map<string, number>>()
  const partialLimits = new Map<string, PartialNeighborLimit[]>()
  for (const [staffId, row] of Object.entries(original)) {
    originalGaps.set(staffId, new Map(shortIntervals(staffId, row)))
    const limits = limitsBesidePartialShifts(staffId, row)
    if (limits.length) partialLimits.set(staffId, limits)
  }
  return (staffId: string, changedRow: AssignmentGrid[string]) => {
    for (const limit of partialLimits.get(staffId) ?? []) {
      const clock = clocks.get(changedRow[limit.day])
      if (!clock || (limit.earliestStart != null && clock.start < limit.earliestStart) ||
        (limit.latestEnd != null && clock.end > limit.latestEnd)) return false
    }
    const before = originalGaps.get(staffId)
    for (const [days, gap] of shortIntervals(staffId, changedRow)) {
      if (gap < (before?.get(days) ?? minimum)) return false
    }
    return true
  }
}
