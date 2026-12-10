import { parseTimeToHours } from '../../lib/dateUtils'
import { canWork } from './canWork'
import { checkMonth } from './check'
import { makeDaySwapRestGuard } from './daySwapRest'
import type { GenerationProfile } from './defaults'
import { makeGridView, type GridView } from './gridRows'
import { isDayWorkPattern, isPreNightCell, makeCanWorkContext, makeCheckInput } from './gridUtils'
import { fulfillmentRate, scoreGrid, scoreTotalExact } from './score'
import type { Candidate, CandidateScores, CanWorkContext, GenerateInput, StaffWithId } from './types'

const FIRST_HALF_END = 15
const MAX_FINAL_SWAPS = 128

interface DaySwap {
  a: StaffWithId
  b: StaffWithId
  first: number
  second: number
  gain: number
}

/** 必須・推奨の別、職員、日、文言、同じ違反の重複回数を保持する。 */
function checkForSwap(input: GenerateInput, gridView: GridView) {
  const counts = new Map<string, number>()
  const add = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)
  const check = checkMonth({ ...makeCheckInput(gridView.assignments, input), gridView }, (rule, day, violation) => {
    // 同じ文言の別ルール、日単位で表示される推奨ルールの該当者も区別する。
    add(JSON.stringify(['rule', rule.id, rule.kind, day, violation.message]))
    for (const cell of violation.cells ?? []) {
      add(JSON.stringify(['ruleCell', rule.id, rule.kind, cell.staffId, cell.day, violation.message]))
    }
  })
  for (const item of check.items ?? []) {
    add(JSON.stringify([item.kind, item.staffId, item.day, item.text]))
  }
  // 複数人に紐付く必須違反では、items の先頭の職員に加え、各セルの該当者も守る。
  for (const [staffId, days] of Object.entries(check.cellMessages)) {
    for (const [day, messages] of Object.entries(days)) {
      for (const message of messages) add(JSON.stringify(['cell', staffId, day, message]))
    }
  }
  return { check, counts }
}

function sameScores(before: CandidateScores, after: CandidateScores) {
  return (Object.keys(before) as (keyof CandidateScores)[]).every((key) => before[key] === after[key])
}

function noNewCounts(before: Map<string, number>, after: Map<string, number>) {
  for (const [key, count] of after) {
    if (count > (before.get(key) ?? 0)) return false
  }
  return true
}

/** 前半回数を1回動かしたときの二乗偏差の減少量（月の日数の二乗を掛けた整数）。 */
function squaredGain(deviation: number, step: number) {
  return deviation ** 2 - (deviation + step) ** 2
}

/** 生成時の配置可否を、他の3マスを交換後の状態にして調べる。既知の前月末の勤務も canWork が参照する。 */
function canPlaceSwappedCell(context: CanWorkContext, person: StaffWithId, day: number) {
  const row = { ...context.grid[person.id] }
  const pattern = row[day]
  delete row[day]
  return canWork(person, day, pattern, { ...context, grid: { ...context.grid, [person.id]: row } })
}

/** 作り直しから残った1案に対し、既存の品質を保てる日勤の交換を最大1回だけ行う。 */
export function finalizeDayTypeSwap(input: GenerateInput, profile: GenerationProfile, candidate: Candidate): Candidate {
  const { daysInMonth, staff, settings } = input
  if (input.config.engine.typeSpreadByWindow === false || daysInMonth <= FIRST_HALF_END || staff.length < 2) return candidate
  const grid = candidate.assignments
  const patterns = new Map(input.shiftPatterns.map((p) => [p.id, p]))
  const movablePatterns = new Set(input.shiftPatterns.filter((p) => {
    if (!isDayWorkPattern(p) || p.category === 'off' || p.category === 'paidLeave' || p.category === 'night') return false
    if (settings.minRestHours == null) return true
    return Number.isFinite(parseTimeToHours(p.startTime)) && Number.isFinite(parseTimeToHours(p.endTime))
  }).map((p) => p.id))
  if (movablePatterns.size < 2) return candidate
  const rows = staff.filter((s) => s.active !== false && !s.excludeFromGeneration).map((person) => {
    const id = person.id
    const movable: (string | undefined)[] = []
    const deviations = new Map<string, number>()
    for (let day = 1; day <= daysInMonth; day++) {
      const pattern = grid[id]?.[day]
      if (!pattern || !movablePatterns.has(pattern)) continue
      // daysInMonth × (前半回数 − 月回数 × 15 / daysInMonth)。ロックされた勤務も月回数に含める。
      const increment = (day <= FIRST_HALF_END ? daysInMonth : 0) - FIRST_HALF_END
      deviations.set(pattern, (deviations.get(pattern) ?? 0) + increment)
      if (!input.lockedCells[id]?.[day] && !isPreNightCell(grid, settings, patterns, id, day)) movable[day] = pattern
    }
    return { person, movable, deviations }
  })

  function measureOriginal() {
    const gridView = makeGridView(grid, daysInMonth, staff)
    return {
      exact: scoreTotalExact(input, grid, profile, gridView),
      scores: scoreGrid(input, grid, profile, gridView),
      fill: fulfillmentRate(input, grid),
      violations: checkForSwap(input, gridView).counts,
    }
  }
  let original: ReturnType<typeof measureOriginal> | undefined

  function checkSwap({ a, b, first, second }: DaySwap): Candidate | undefined {
    // X/Y と Y/X の4マスだけを反転。両日の人数、各人の月回数、勤務日・希望休の状態を維持する。
    const rowA = { ...grid[a.id], [first]: grid[b.id][first], [second]: grid[b.id][second] }
    const rowB = { ...grid[b.id], [first]: grid[a.id][first], [second]: grid[a.id][second] }
    if (!keepsRest(a.id, rowA) || !keepsRest(b.id, rowB)) return
    const trial = { ...grid, [a.id]: rowA, [b.id]: rowB }
    const gridView = makeGridView(trial, daysInMonth, staff)
    original ??= measureOriginal()
    if (scoreTotalExact(input, trial, profile, gridView) !== original.exact) return
    const scores = scoreGrid(input, trial, profile, gridView)
    if (!sameScores(original.scores, scores)) return
    const fill = fulfillmentRate(input, trial)
    if (fill !== original.fill) return
    const { check, counts } = checkForSwap(input, gridView)
    if (!noNewCounts(original.violations, counts)) return
    const context = makeCanWorkContext(trial, input)
    for (const person of [a, b]) {
      if (!canPlaceSwappedCell(context, person, first) || !canPlaceSwappedCell(context, person, second)) return
    }
    return {
      ...candidate, assignments: trial, scores, fulfillmentRate: fill,
      hardCount: check.hardCount, softCount: check.softCount, hardViolations: check.hard, softViolations: check.soft,
    }
  }

  // 安価な形の判定で上位128手に絞り、月全体の再評価の回数を抑える。
  // 同じ改善量なら職員の入力順、前半の日付、後半の日付の順で先の手を残す。
  const ranked: DaySwap[] = []
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i]
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j]
      for (let first = 1; first <= FIRST_HALF_END; first++) {
        const x = a.movable[first]
        const y = b.movable[first]
        if (!x || !y || x === y) continue
        const gains = [
          squaredGain(a.deviations.get(x)!, -daysInMonth),
          squaredGain(a.deviations.get(y) ?? 0, daysInMonth),
          squaredGain(b.deviations.get(y)!, -daysInMonth),
          squaredGain(b.deviations.get(x) ?? 0, daysInMonth),
        ]
        if (gains.some((g) => g < 0)) continue
        const gain = gains.reduce((sum, g) => sum + g, 0)
        if (gain <= 0) continue
        for (let second = FIRST_HALF_END + 1; second <= daysInMonth; second++) {
          if (ranked.length === MAX_FINAL_SWAPS && gain <= ranked[MAX_FINAL_SWAPS - 1].gain) break
          if (a.movable[second] !== y || b.movable[second] !== x) continue
          const move = { a: a.person, b: b.person, first, second, gain }
          const lower = ranked.findIndex((other) => other.gain < gain)
          if (ranked.length === MAX_FINAL_SWAPS) ranked.pop()
          if (lower < 0) ranked.push(move)
          else ranked.splice(lower, 0, move)
        }
      }
    }
  }
  if (ranked.length === 0) return candidate
  const keepsRest = makeDaySwapRestGuard(input, grid)
  for (const move of ranked) {
    const checked = checkSwap(move)
    if (checked) return checked
  }
  return candidate
}
