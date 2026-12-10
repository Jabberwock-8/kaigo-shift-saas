/**
 * 時間制限つきの局所改善（旧HTML版 hillClimb の移植）。
 * docs/remaining-work-design.md §4-7 参照。
 */
import { canWork } from './canWork'
import { withinDayPatternCap } from './caps'
import { checkMonth } from './check'
import { demandFor } from './demand'
import {
  cachedDayPatternCaps,
  getCell,
  isDayWorkPattern,
  isPreNightCell,
  makeCanWorkContext,
  makeCheckInput,
  setCell,
  workCountOf,
} from './gridUtils'
import { resolveLimits } from './limits'
import { scoreGrid, scoreTotalExact } from './score'
import type { AssignmentGrid, GenerateInput } from './types'
import type { GenerationProfile } from './defaults'
import { nowOf, randomInt, rngOf } from './random'
import { makeGridView } from './gridRows'

const FIRST_HALF_END = 15

/** 交換後の行から、前半で1回増えた種類と1回減った種類の偏差二乗和の変化を求める（§34）。 */
function halfBiasChange(row: AssignmentGrid[string], gained: string, lost: string, daysInMonth: number): number {
  let change = 0
  for (const patternId of [gained, lost]) {
    let first = 0
    let total = 0
    for (let day = 1; day <= daysInMonth; day++) {
      if (row[day] !== patternId) continue
      total++
      if (day <= FIRST_HALF_END) first++
    }
    const previousFirst = patternId === gained ? first - 1 : first + 1
    // 期待回数は total × 15 / 月日数。共通の分母を払って整数で同点を判定する。
    const after = first * daysInMonth - total * FIRST_HALF_END
    const before = previousFirst * daysInMonth - total * FIRST_HALF_END
    change += after ** 2 - before ** 2
  }
  return change
}

export function hillClimb(grid: AssignmentGrid, input: GenerateInput, profile: GenerationProfile, ms: number) {
  const { staff, daysInMonth, yearMonth, shiftPatterns, rules, lockedCells, wishes, employmentTypes, settings, monthlyMaxDaysOverride } =
    input
  const patternById = new Map(shiftPatterns.map((p) => [p.id, p]))
  const employmentTypeById = new Map(employmentTypes.map((e) => [e.id, e]))
  const offPattern = shiftPatterns.find((p) => p.category === 'off')
  if (!offPattern || staff.length === 0) return
  const dayPatternCaps = cachedDayPatternCaps(input)
  const rnd = rngOf(input)
  const now = nowOf(input)

  const isLocked = (staffId: string, day: number) => !!lockedCells[staffId]?.[String(day)]
  const isWish = (staffId: string, day: number) => wishes.some((w) => w.staffId === staffId && w.day === day)
  const enforceWishes = input.config.engine.enforceWishes !== false
  const isNightPattern = (id: string | undefined) => !!id && !!patternById.get(id)?.isNight
  const isAfterNight = (id: string | undefined) => !!id && patternById.get(id)?.category === 'afterNight'
  const workableOf = (staffId: string) => staff.find((s) => s.id === staffId)?.workConditions?.workablePatternIds
  const targetWorkdaysOf = (staffId: string) => {
    const s = staff.find((x) => x.id === staffId)
    if (!s) return null
    return resolveLimits(
      s,
      employmentTypeById.get(s.employmentTypeId ?? ''),
      settings,
      monthlyMaxDaysOverride?.[staffId],
      daysInMonth,
    ).targetWorkdays
  }
  /**
   * 必要出勤日数をすでに満たしている職員から勤務日を1日取り上げる交換は許可しない。
   * hillClimbは必須違反の「件数」しか見ないため、無策だと「出勤日数の未達」が
   * 別の必須違反（連続勤務上限など）と入れ替わってしまうことがある。
   * パート等で「決まった日数を必ず入れてほしい」職員がいるため、この違反は
   * 一度満たしたら手放さない（達成前の職員がさらに減る移動は従来通り許可する）。
   */
  const wouldDropBelowTarget = (staffId: string, losingWorkday: boolean) => {
    if (!losingWorkday) return false
    const target = targetWorkdaysOf(staffId)
    if (target == null) return false
    const current = workCountOf(grid, staffId, daysInMonth, patternById)
    return current - 1 < target
  }

  // 比べる点数。新: 丸めない総合点（小さな改善も採る。§34）、旧: 整数に丸めた総合点
  const exact = input.config.engine.typeSpreadByWindow !== false
  const totalOf = (view?: ReturnType<typeof makeGridView>) =>
    exact ? scoreTotalExact(input, grid, profile, view) : scoreGrid(input, grid, profile, view).total
  const evaluate = () => {
    if (input.stats) input.stats.hillClimbEvaluations++
    const chk = checkMonth(makeCheckInput(grid, input))
    const sc = totalOf()
    return { hardCount: chk.hardCount, total: sc }
  }

  const typeSwap = input.config.engine.typeSpreadByWindow !== false
  /** 種類の入れ替えで動かせる勤務（日中の勤務で、ロック・夜勤の前日の決まった勤務でない） */
  const movableDayWork = (staffId: string, day: number): string | undefined => {
    const pid = getCell(grid, staffId, day)
    if (!pid || !isDayWorkPattern(patternById.get(pid))) return undefined
    if (isLocked(staffId, day) || isPreNightCell(grid, settings, patternById, staffId, day)) return undefined
    return pid
  }

  if (input.stats) input.stats.hillClimbRuns++
  let current = evaluate()
  const end = now() + ms

  const evalMove = (revert: () => void, improvesOnTie?: () => boolean) => {
    if (input.stats) input.stats.hillClimbEvaluations++
    // 必須違反が増えた手は、採点を待たずに戻す（採点しても採らないので判定は従来と同じ。B2）
    // 勤務の読み取りと日ごとの人数の表を、違反チェックと採点で共有する（B2）
    const view = makeGridView(grid, daysInMonth, staff)
    const hardCount = checkMonth({ ...makeCheckInput(grid, input), gridView: view }).hardCount
    if (hardCount > current.hardCount) {
      revert()
      return
    }
    const total = totalOf(view)
    if (hardCount < current.hardCount || total > current.total || (total === current.total && improvesOnTie?.())) {
      current = { hardCount, total }
      return
    }
    revert()
  }

  while (now() < end) {
    const d = 1 + randomInt(rnd, daysInMonth)
    const roll = rnd()

    if (roll < 0.35) {
      // 休みの日を別の日の勤務と入れ替える
      const p = staff[randomInt(rnd, staff.length)]
      const d2 = 1 + randomInt(rnd, daysInMonth)
      if (d === d2) continue
      const s1 = getCell(grid, p.id, d)
      const s2 = getCell(grid, p.id, d2)
      if (s1 !== offPattern.id || !s2) continue
      const p2 = patternById.get(s2)
      if (!isDayWorkPattern(p2)) continue
      if (isLocked(p.id, d) || isLocked(p.id, d2)) continue
      if (isWish(p.id, d)) continue
      // 夜勤の前日の決まった勤務は動かさず、夜勤の前日に別の勤務も置かない
      if (isPreNightCell(grid, settings, patternById, p.id, d2) || isNightPattern(getCell(grid, p.id, d + 1))) continue
      const prev = d > 1 ? getCell(grid, p.id, d - 1) : undefined
      if (isAfterNight(prev) || isNightPattern(prev)) continue
      // この移動だけ canWork を通らないため、人数上限は自前で見る（移動Bは同日内の交換で
      // パターン別人数が変わらないため不要、移動Cは canWork 経由で効く）
      if (
        !withinDayPatternCap(dayPatternCaps, d, s2, () =>
          staff.reduce((n, q) => (getCell(grid, q.id, d) === s2 ? n + 1 : n), 0),
        )
      ) {
        continue
      }

      setCell(grid, p.id, d, s2)
      setCell(grid, p.id, d2, offPattern.id)
      evalMove(() => {
        setCell(grid, p.id, d, offPattern.id)
        setCell(grid, p.id, d2, s2)
      })
      continue
    }

    if (typeSwap && roll >= 0.65 && roll < 0.77) {
      // 2人・2日で勤務の種類を入れ替える（2026-12-09。remaining-work-design.md §34）。
      // Aさん: d1 が X・d2 が Y、Bさん: d1 が Y・d2 が X のとき、AさんとBさんの d1・d2 を入れ替える。
      // どの日も勤務の種類ごとの人数は変わらず、各自の勤務の種類ごとの回数も変わらない。変わるのは「いつ入るか」だけで、
      // 「前半は B1、後半は M1」のような固まりをならす（ほかの手では、回数の公平さを一度崩さないと動かせなかった）
      const a = staff[randomInt(rnd, staff.length)]
      const d2 = 1 + randomInt(rnd, daysInMonth)
      if (!a || d === d2) continue
      const x = movableDayWork(a.id, d)
      const y = movableDayWork(a.id, d2)
      if (!x || !y || x === y) continue
      const partners = staff.filter((b) => b.id !== a.id && movableDayWork(b.id, d) === y && movableDayWork(b.id, d2) === x)
      if (!partners.length) continue
      const b = partners[randomInt(rnd, partners.length)]
      setCell(grid, a.id, d, y)
      setCell(grid, a.id, d2, x)
      setCell(grid, b.id, d, x)
      setCell(grid, b.id, d2, y)
      evalMove(
        () => {
          setCell(grid, a.id, d, x)
          setCell(grid, a.id, d2, y)
          setCell(grid, b.id, d, y)
          setCell(grid, b.id, d2, x)
        },
        () => {
          if ((d <= FIRST_HALF_END) === (d2 <= FIRST_HALF_END)) return false
          const [gained, lost] = d <= FIRST_HALF_END ? [y, x] : [x, y]
          return halfBiasChange(grid[a.id], gained, lost, daysInMonth) + halfBiasChange(grid[b.id], lost, gained, daysInMonth) < 0
        },
      )
      continue
    }

    if (roll < 0.65) {
      // 同日の2人のシフトを交換
      const a = staff[randomInt(rnd, staff.length)]
      const b = staff[randomInt(rnd, staff.length)]
      if (!a || !b || a.id === b.id) continue
      if (isLocked(a.id, d) || isLocked(b.id, d)) continue
      if (settings.nightPrecedingPatternId && (isNightPattern(getCell(grid, a.id, d + 1)) || isNightPattern(getCell(grid, b.id, d + 1)))) continue
      const sa = getCell(grid, a.id, d)
      const sb = getCell(grid, b.id, d)
      if (sa === sb) continue

      const patA = workableOf(a.id)
      const patB = workableOf(b.id)
      if (sb && patternById.get(sb)?.isWork && patA && patA.length > 0 && !patA.includes(sb)) continue
      if (sa && patternById.get(sa)?.isWork && patB && patB.length > 0 && !patB.includes(sa)) continue
      if (isAfterNight(sa) || isAfterNight(sb)) continue
      if (isNightPattern(sa) || isNightPattern(sb)) continue

      const pa = d > 1 ? getCell(grid, a.id, d - 1) : undefined
      const pb = d > 1 ? getCell(grid, b.id, d - 1) : undefined
      if (isAfterNight(pa) || isAfterNight(pb)) continue
      if (isNightPattern(pa) || isNightPattern(pb)) continue

      const workA = !!sa && !!patternById.get(sa)?.isWork
      const workB = !!sb && !!patternById.get(sb)?.isWork
      // 交換は canWork を通らないため、希望休の日に勤務が移らないよう自前で見る
      if (enforceWishes && ((workB && isWish(a.id, d)) || (workA && isWish(b.id, d)))) continue
      if (workA !== workB) {
        if (wouldDropBelowTarget(a.id, workA) || wouldDropBelowTarget(b.id, workB)) continue
      }

      setCell(grid, a.id, d, sb ?? null)
      setCell(grid, b.id, d, sa ?? null)
      evalMove(() => {
        setCell(grid, a.id, d, sa ?? null)
        setCell(grid, b.id, d, sb ?? null)
      })
    } else {
      // 不足シフトに休みの職員を充てる
      const dem = demandFor(rules, yearMonth, d)
      const shorts = Object.keys(dem).filter(
        (patternId) => staff.filter((s) => getCell(grid, s.id, d) === patternId).length < dem[patternId],
      )
      if (!shorts.length) continue
      const patternId = shorts[randomInt(rnd, shorts.length)]
      if (patternById.get(patternId)?.isNight) continue

      let offs = staff.filter((s) => getCell(grid, s.id, d) === offPattern.id && !isLocked(s.id, d))
      if (!offs.length) continue
      const nonWish = offs.filter((s) => !isWish(s.id, d))
      if (nonWish.length) offs = nonWish

      const p = offs[randomInt(rnd, offs.length)]
      setCell(grid, p.id, d, null)
      if (!canWork(p, d, patternId, makeCanWorkContext(grid, input))) {
        setCell(grid, p.id, d, offPattern.id)
        continue
      }
      setCell(grid, p.id, d, patternId)
      evalMove(() => {
        setCell(grid, p.id, d, offPattern.id)
      })
    }
  }
}
