import { isDayWorkPattern } from '../../domain/scheduler/gridUtils'
import type { AssignmentGrid, PatternWithId, StaffWithId } from '../../domain/scheduler/types'

export interface CandidateHalfCount {
  staffId: string
  staffName: string
  patternId: string
  patternCode: string
  patternLabel: string
  group: 'day' | 'night' | 'unknown'
  first: number
  second: number
}

function groupOf(pattern: PatternWithId | undefined): CandidateHalfCount['group'] | null {
  if (!pattern) return 'unknown'
  if (!pattern.isWork || pattern.category === 'afterNight' || pattern.category === 'off' || pattern.category === 'paidLeave') return null
  if (isDayWorkPattern(pattern)) return 'day'
  return pattern.isNight ? 'night' : null
}

/** 候補の主勤務だけを数える。マスター順を保ち、未登録の職員・勤務記号は末尾に残す。 */
export function buildCandidateHalfCounts(
  assignments: AssignmentGrid,
  staff: Pick<StaffWithId, 'id' | 'name'>[],
  patterns: PatternWithId[],
  daysInMonth: number,
): CandidateHalfCount[] {
  const staffNames = new Map(staff.map((s) => [s.id, s.name]))
  for (const id of Object.keys(assignments)) {
    if (!staffNames.has(id)) staffNames.set(id, `未登録の職員（${id}）`)
  }
  const patternById = new Map(patterns.map((p) => [p.id, p]))
  const patternOrder = new Map(patterns.map((p, i) => [p.id, i]))
  const rows: CandidateHalfCount[] = []
  for (const [staffId, staffName] of staffNames) {
    if (!Object.hasOwn(assignments, staffId)) continue
    const byDay = assignments[staffId]
    const counts = new Map<string, CandidateHalfCount>()
    for (let day = 1; day <= daysInMonth; day++) {
      const id = byDay[String(day)]
      if (!id) continue
      let row = counts.get(id)
      if (!row) {
        const pattern = patternById.get(id)
        const group = groupOf(pattern)
        if (!group) continue
        row = {
          staffId, staffName, patternId: id, patternCode: pattern?.code || id,
          patternLabel: pattern?.label ?? 'マスター未登録',
          group, first: 0, second: 0,
        }
        counts.set(id, row)
      }
      if (day <= 15) row.first++
      else row.second++
    }
    rows.push(...[...counts.values()].sort((a, b) =>
      (patternOrder.get(a.patternId) ?? patterns.length) - (patternOrder.get(b.patternId) ?? patterns.length),
    ))
  }
  return rows
}
