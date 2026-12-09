/**
 * 1プロファイル分のシフト案を生成する（旧HTML版 generateOne の移植）。
 * docs/remaining-work-design.md §4 のパイプラインに準拠。
 */
import { parseTimeToHours } from '../../lib/dateUtils'
import { canWork } from './canWork'
import { checkMonth } from './check'
import { demandFor } from './demand'
import {
  akeRequiresOffNextDay,
  consecutiveOffStreakBefore,
  getCell,
  makeCanWorkContext,
  makeCheckInput,
  setCell,
  typeCountOf,
  workCountOf,
  isDayWorkPattern,
  shuffle,
} from './gridUtils'
import { randomInt, rngOf } from './random'
import { hillClimb } from './hillClimb'
import { resolveLimits } from './limits'
import { ruleAppliesToDate } from './ruleMatch'
import { repair } from './repair'
import { fulfillmentRate, scoreGrid } from './score'
import type { AssignmentGrid, Candidate, GenerateInput, PatternWithId, StaffWithId } from './types'
import type { GenerationProfile } from './defaults'

/** 生成に最低限必要な勤務パターン（公休。ake運用なら夜勤明けも）が揃っているか確認する */
export function assertGenerationPrerequisites(input: GenerateInput) {
  const offPattern = input.shiftPatterns.find((p) => p.category === 'off')
  if (!offPattern) {
    throw new Error('勤務パターンに「公休」カテゴリの登録がありません。先に「勤務パターン」で登録してください。')
  }
  // 公休が勤務扱いだと、空きを公休で埋めた時点で全員が必要出勤日数を満たした扱いになり、
  // 実際の勤務がほとんど入らないうえ「対応外の勤務（公休）」の違反が全セルに出る。
  // 黙って崩れた結果を出すより、原因を示して止める
  if (offPattern.isWork) {
    throw new Error(
      `勤務パターン「${offPattern.label}」（種別：公休）の「勤務」にチェックが入っています。` +
        '休みの日が勤務日として数えられてしまうため、「勤務パターン」画面でチェックを外してから生成してください。',
    )
  }
  if (input.settings.nightMode === 'ake') {
    const afterNight = input.shiftPatterns.find((p) => p.category === 'afterNight')
    if (!afterNight) {
      throw new Error(
        '夜勤明けの扱いが「明を使う」のため、「夜勤明け」カテゴリの勤務パターンが必要です。先に登録してください。',
      )
    }
  }
}

function nightPriority(staff: StaffWithId, nightCountSoFar: Record<string, number>): number {
  const target = staff.workConditions?.nightShiftTarget
  const count = nightCountSoFar[staff.id] ?? 0
  return target != null && count < target ? -1000 + (count - target) : count
}

function restPenaltyFor(
  grid: AssignmentGrid,
  staffId: string,
  day: number,
  patternId: string,
  patternById: Map<string, PatternWithId>,
  minRestHours: number | null,
  penalty: number,
): number {
  if (minRestHours == null || day <= 1) return 0
  const prevId = getCell(grid, staffId, day - 1)
  if (!prevId) return 0
  const prev = patternById.get(prevId)
  const next = patternById.get(patternId)
  if (!prev?.isWork || !next?.isWork || prev.isNight || next.isNight) return 0
  const end1 = parseTimeToHours(prev.endTime)
  const start2 = parseTimeToHours(next.startTime)
  if (end1 == null || start2 == null) return 0
  let gap = 24 - end1 + start2
  if (gap > 24) gap -= 24
  return gap < minRestHours ? penalty : 0
}

/** 必須の「必ず勤務させる」を、ほぼ確実に上位へ出すための値（夜勤の目標未達を優先する nightPriority と同じ考え方） */
const HARD_MUST_WORK = 1000

/**
 * 職員ごとのルール（「〜を優先」「必ず勤務させる」「勤務させない（推奨）」）を配置時の優先度へ反映する
 * （数値が小さいほど選ばれやすい）。
 *
 * 旧版・移植直後はこれらを配置時にまったく見ておらず、最後の採点にわずかに効くだけだった。
 * そのため「臼井はM5勤を優先」「金曜は臼井を必ず勤務させる」と書いても実際にはほとんど反映されなかった。
 * - 優先: 本人の優先勤務なら選ばれやすく、別の勤務を優先している人なら後回し
 * - 必ず勤務させる: その日はどの勤務でも選ばれやすく（必須はほぼ確実に）
 * - 勤務させない（推奨）: その日は後回し。必須は canWork で配置自体を止めているのでここでは扱わない
 */
function staffRuleAdjust(
  staffId: string,
  day: number,
  patternId: string,
  input: GenerateInput,
): number {
  const weight = input.config.engine.preferShiftWeight
  if (!weight) return 0
  let adjust = 0
  for (const rule of input.rules) {
    if (!rule.enabled) continue
    if (rule.target.type !== 'staff' || rule.target.value !== staffId) continue
    if (!ruleAppliesToDate(rule.days, input.yearMonth, day)) continue
    if (rule.cond.type === 'preferShift') adjust += rule.cond.value === patternId ? -weight : weight
    else if (rule.cond.type === 'work') adjust -= rule.kind === 'hard' ? HARD_MUST_WORK : weight
    else if (rule.cond.type === 'off' && rule.kind === 'soft') adjust += weight
  }
  return adjust
}

/** その日に「必ず勤務させる」ルールがあるか（必要出勤日数を埋める日の選び方で使う） */
function mustWorkOn(staffId: string, day: number, input: GenerateInput): boolean {
  return input.rules.some(
    (r) =>
      r.enabled &&
      r.target.type === 'staff' &&
      r.target.value === staffId &&
      r.cond.type === 'work' &&
      ruleAppliesToDate(r.days, input.yearMonth, day),
  )
}

function timeDistance(
  pattern: PatternWithId | undefined,
  prefStart: number | null,
  prefEnd: number | null,
): number {
  if (!pattern) return Infinity
  if (prefStart == null || prefEnd == null) return 0
  const s = parseTimeToHours(pattern.startTime)
  const e = parseTimeToHours(pattern.endTime)
  if (s == null || e == null) return Infinity
  return Math.abs(s - prefStart) + Math.abs(e - prefEnd)
}

/** dayを含む「休み（未配置扱いも含む）」の連続の長さ。最も長い休み連続を優先して埋めるために使う */
function offStreakSizeAt(
  grid: AssignmentGrid,
  staffId: string,
  day: number,
  daysInMonth: number,
  patternById: Map<string, PatternWithId>,
): number {
  let size = 1
  for (let d = day - 1; d >= 1; d--) {
    const pid = getCell(grid, staffId, d)
    if (pid && patternById.get(pid)?.isWork) break
    size++
  }
  for (let d = day + 1; d <= daysInMonth; d++) {
    const pid = getCell(grid, staffId, d)
    if (pid && patternById.get(pid)?.isWork) break
    size++
  }
  return size
}

/**
 * 必要勤務日数が無い職員（曜日で勤務日が決まっているパートなど）でも、必須の「必ず勤務させる」日は埋める。
 * 以前は必要勤務日数のある職員しか補充しておらず、その人だけができる勤務（C1・E6 など）に必要人数の条件が無いと、
 * 「月・水・木は必ず勤務」の職員に1日も勤務が入らなかった（第二男性棟の初期設定で判明）
 */
function fillMustWorkDays(
  grid: AssignmentGrid,
  input: GenerateInput,
  s: StaffWithId,
  patternById: Map<string, PatternWithId>,
  offPatternId: string,
) {
  const allowed = s.workConditions?.workablePatternIds
  const workPatternIds = (allowed && allowed.length > 0 ? allowed : input.shiftPatterns.map((p) => p.id)).filter((id) =>
    isDayWorkPattern(patternById.get(id)),
  )
  for (let d = 1; d <= input.daysInMonth; d++) {
    const hardWork = input.rules.some(
      (r) =>
        r.enabled &&
        r.kind === 'hard' &&
        r.target.type === 'staff' &&
        r.target.value === s.id &&
        r.cond.type === 'work' &&
        ruleAppliesToDate(r.days, input.yearMonth, d),
    )
    if (!hardWork || getCell(grid, s.id, d) !== offPatternId || input.lockedCells[s.id]?.[String(d)]) continue
    const sorted = [...workPatternIds].sort((a, b) => staffRuleAdjust(s.id, d, a, input) - staffRuleAdjust(s.id, d, b, input))
    setCell(grid, s.id, d, null)
    const pick = sorted.find((pid) => canWork(s, d, pid, makeCanWorkContext(grid, input)))
    setCell(grid, s.id, d, pick ?? offPatternId)
  }
}

/**
 * その職員の、d の前後 radius 日（d は除く）に入っている同じ勤務の数。勤務の種類が月の前半・後半に固まらないよう、
 * 近い日に同じ勤務が多い人・勤務を後回しにするために使う（2026-12-09。remaining-work-design.md §34）
 */
function nearbySameType(grid: AssignmentGrid, staffId: string, patternId: string, d: number, radius: number, daysInMonth: number): number {
  let n = 0
  for (let e = Math.max(1, d - radius); e <= Math.min(daysInMonth, d + radius); e++) {
    if (e !== d && getCell(grid, staffId, e) === patternId) n++
  }
  return n
}

function fillMinimumWorkdays(grid: AssignmentGrid, input: GenerateInput) {
  const { staff, employmentTypes, settings, daysInMonth, shiftPatterns, monthlyMaxDaysOverride, lockedCells } = input
  const rnd = rngOf(input)
  const employmentTypeById = new Map(employmentTypes.map((e) => [e.id, e]))
  const patternById = new Map(shiftPatterns.map((p) => [p.id, p]))
  const offPattern = shiftPatterns.find((p) => p.category === 'off')
  if (!offPattern) return
  const prefStart = parseTimeToHours(settings.preferredFillTimeRange.start)
  const prefEnd = parseTimeToHours(settings.preferredFillTimeRange.end)
  const chunkSize = 7
  const weekOf = (d: number) => Math.floor((d - 1) / chunkSize)
  const byWindow = input.config.engine.typeSpreadByWindow !== false

  for (const s of staff) {
    const limits = resolveLimits(
      s,
      employmentTypeById.get(s.employmentTypeId ?? ''),
      settings,
      monthlyMaxDaysOverride?.[s.id],
      daysInMonth,
    )
    if (limits.targetWorkdays == null) {
      fillMustWorkDays(grid, input, s, patternById, offPattern.id)
      continue
    }
    let current = workCountOf(grid, s.id, daysInMonth, patternById)
    if (current >= limits.targetWorkdays) continue

    const allowed = s.workConditions?.workablePatternIds
    const workPatternIds =
      allowed && allowed.length > 0
        ? allowed.filter((id) => {
            const p = patternById.get(id)
            return isDayWorkPattern(p)
          })
        : shiftPatterns.filter((p) => isDayWorkPattern(p)).map((p) => p.id)

    const weekTypeCount: Record<string, number> = {}
    for (let d = 1; d <= daysInMonth; d++) {
      const pid = getCell(grid, s.id, d)
      const p = pid ? patternById.get(pid) : undefined
      if (p?.isWork && pid) {
        const key = `${weekOf(d)}:${pid}`
        weekTypeCount[key] = (weekTypeCount[key] ?? 0) + 1
      }
    }

    // 休みの連続が最も長い日から優先して埋める（週の中に散らばるより、まず大きな休み連続を崩す）。
    // 1件埋めるたびに残りの連続日数が変わるため、毎回候補を洗い出し直す。
    while (current < limits.targetWorkdays) {
      const candidates = []
      for (let d = 1; d <= daysInMonth; d++) {
        if (getCell(grid, s.id, d) === offPattern.id && !lockedCells[s.id]?.[String(d)]) {
          candidates.push({
            d,
            mustWork: mustWorkOn(s.id, d, input),
            streak: offStreakSizeAt(grid, s.id, d, daysInMonth, patternById),
          })
        }
      }
      if (!candidates.length) break
      // 「必ず勤務させる」日を最優先で埋め、その次に休みが長く続いている日を崩す
      shuffle(candidates, rnd).sort((a, b) => Number(b.mustWork) - Number(a.mustWork) || b.streak - a.streak)

      let filled = false
      for (const { d } of candidates) {
        const wk = weekOf(d)
        const sortedTypes = [...workPatternIds].sort((a, b) => {
          // 「生成では後回し」の勤務は、ほかの勤務をすべて試してから使う
          const lowA = patternById.get(a)?.lowFillPriority ? 1 : 0
          const lowB = patternById.get(b)?.lowFillPriority ? 1 : 0
          if (lowA !== lowB) return lowA - lowB
          // 同じ勤務の重なりは、旧: 1〜7日・8〜14日…の決まった週の中だけ。新: その日の前後3日（週の境目でも固まらない）
          const sameA = byWindow ? nearbySameType(grid, s.id, a, d, 3, daysInMonth) : (weekTypeCount[`${wk}:${a}`] ?? 0)
          const sameB = byWindow ? nearbySameType(grid, s.id, b, d, 3, daysInMonth) : (weekTypeCount[`${wk}:${b}`] ?? 0)
          const scoreA = timeDistance(patternById.get(a), prefStart, prefEnd) + sameA * 1.5 + staffRuleAdjust(s.id, d, a, input)
          const scoreB = timeDistance(patternById.get(b), prefStart, prefEnd) + sameB * 1.5 + staffRuleAdjust(s.id, d, b, input)
          return scoreA - scoreB
        })
        for (const patternId of sortedTypes) {
          setCell(grid, s.id, d, null)
          if (canWork(s, d, patternId, makeCanWorkContext(grid, input))) {
            setCell(grid, s.id, d, patternId)
            current++
            weekTypeCount[`${wk}:${patternId}`] = (weekTypeCount[`${wk}:${patternId}`] ?? 0) + 1
            filled = true
            break
          }
          setCell(grid, s.id, d, offPattern.id)
        }
        if (filled) break
      }
      if (!filled) break
    }
  }
}

export function generateOne(input: GenerateInput, profile: GenerationProfile): Candidate {
  assertGenerationPrerequisites(input)

  const { staff, daysInMonth, yearMonth, shiftPatterns, rules, wishes, lockedCells, baseAssignments, settings, config } =
    input
  const rnd = rngOf(input)
  const patternById = new Map(shiftPatterns.map((p) => [p.id, p]))
  const offPattern = shiftPatterns.find((p) => p.category === 'off')!
  const afterNightPattern = shiftPatterns.find((p) => p.category === 'afterNight')

  const grid: AssignmentGrid = {}
  for (const s of staff) grid[s.id] = {}

  // 1. seed: ロック済みセルを引き継ぎ、希望休を仮置き
  for (const staffId of Object.keys(lockedCells)) {
    for (const day of Object.keys(lockedCells[staffId])) {
      const v = baseAssignments[staffId]?.[day]
      if (v) setCell(grid, staffId, Number(day), v)
    }
  }
  for (const w of wishes) {
    if (!getCell(grid, w.staffId, w.day)) setCell(grid, w.staffId, w.day, offPattern.id)
  }
  // 前月末の夜勤の続きを置く（月をまたぐ夜勤明け）。前月の最終日が夜勤なら1日は明（公休に直行なら休み）、
  // 「翌日を必ず公休」なら2日は休み。前月の最終日が明で、その前日が夜勤なら1日は休み
  if (input.prevTail) {
    const prevPattern = (staffId: string, day: number) => patternById.get(input.prevTail?.[staffId]?.[String(day)] ?? '')
    for (const s of staff) {
      const p0 = prevPattern(s.id, 0)
      const pm1 = prevPattern(s.id, -1)
      if (settings.nightMode === 'ake' && afterNightPattern) {
        if (p0?.isNight) {
          if (!getCell(grid, s.id, 1)) setCell(grid, s.id, 1, afterNightPattern.id)
          if (akeRequiresOffNextDay(settings) && daysInMonth >= 2 && !getCell(grid, s.id, 2)) setCell(grid, s.id, 2, offPattern.id)
        } else if (pm1?.isNight && p0?.category === 'afterNight' && akeRequiresOffNextDay(settings)) {
          if (!getCell(grid, s.id, 1)) setCell(grid, s.id, 1, offPattern.id)
        }
      } else if (settings.nightMode === 'direct' && p0?.isNight) {
        if (!getCell(grid, s.id, 1)) setCell(grid, s.id, 1, offPattern.id)
      }
    }
  }
  // 手入力・ロックした夜勤の前日に、夜勤の前日の決まった勤務（M3 など）を置く（夜勤の連続中は除く）
  if (settings.nightPrecedingPatternId) {
    for (const s of staff) {
      for (let d = 2; d <= daysInMonth; d++) {
        if (!patternById.get(getCell(grid, s.id, d) ?? '')?.isNight) continue
        if (getCell(grid, s.id, d - 1)) continue
        setCell(grid, s.id, d - 1, settings.nightPrecedingPatternId)
      }
    }
  }
  // 「明」を使う運用で、手入力・ロックした夜勤（連続を含む）の最後の翌日に明を置く。
  // 生成で置いた夜勤には夜勤配置のときに明を付けるが、ロック済みの夜勤には付ける処理が無く、
  // 翌日に別の勤務が入って「夜勤翌日は明が必要」の違反になっていた
  if (settings.nightMode === 'ake' && afterNightPattern) {
    for (const s of staff) {
      for (let d = 1; d <= daysInMonth; d++) {
        if (!patternById.get(getCell(grid, s.id, d) ?? '')?.isNight) continue
        if (d + 1 > daysInMonth || patternById.get(getCell(grid, s.id, d + 1) ?? '')?.isNight) continue
        if (!getCell(grid, s.id, d + 1)) setCell(grid, s.id, d + 1, afterNightPattern.id)
        if (akeRequiresOffNextDay(settings) && d + 2 <= daysInMonth && !getCell(grid, s.id, d + 2)) {
          setCell(grid, s.id, d + 2, offPattern.id)
        }
      }
    }
  }

  // 2. 夜勤割当
  const nightPatternIds = shiftPatterns.filter((p) => p.isWork && p.isNight).map((p) => p.id)
  const nightCountSoFar: Record<string, number> = {}
  staff.forEach((s) => {
    nightCountSoFar[s.id] = 0
  })

  for (let d = 1; d <= daysInMonth; d++) {
    for (const patternId of nightPatternIds) {
      const need = demandFor(rules, yearMonth, d)[patternId] ?? 0
      let cur = staff.filter((s) => getCell(grid, s.id, d) === patternId).length
      while (cur < need) {
        const candidates = shuffle(
          staff.filter((s) => canWork(s, d, patternId, makeCanWorkContext(grid, input))),
          rnd,
        ).sort((a, b) => nightPriority(a, nightCountSoFar) - nightPriority(b, nightCountSoFar))
        if (!candidates.length) break
        const pick = candidates[randomInt(rnd, Math.min(config.engine.nightPickTopN, candidates.length))]
        setCell(grid, pick.id, d, patternId)
        // 夜勤の前日の決まった勤務（M3 など）。置けることは canWork で確かめてある
        if (settings.nightPrecedingPatternId && d > 1 && !getCell(grid, pick.id, d - 1)) {
          setCell(grid, pick.id, d - 1, settings.nightPrecedingPatternId)
        }
        if (settings.nightMode === 'ake' && afterNightPattern) {
          if (d + 1 <= daysInMonth && !getCell(grid, pick.id, d + 1)) setCell(grid, pick.id, d + 1, afterNightPattern.id)
          if (akeRequiresOffNextDay(settings) && d + 2 <= daysInMonth && !getCell(grid, pick.id, d + 2)) {
            setCell(grid, pick.id, d + 2, offPattern.id)
          }
        } else if (settings.nightMode === 'direct') {
          if (d + 1 <= daysInMonth && !getCell(grid, pick.id, d + 1)) setCell(grid, pick.id, d + 1, offPattern.id)
        }
        nightCountSoFar[pick.id]++
        cur++
      }
    }
  }

  // 3. 日中割当
  const dayPatternIds = shiftPatterns.filter((p) => isDayWorkPattern(p)).map((p) => p.id)
  const typeByWindow = config.engine.typeSpreadByWindow !== false
  for (let d = 1; d <= daysInMonth; d++) {
    const dem = demandFor(rules, yearMonth, d)
    for (const patternId of dayPatternIds) {
      const need = dem[patternId] ?? 0
      let cur = staff.filter((s) => getCell(grid, s.id, d) === patternId).length
      while (cur < need) {
        const candidates = shuffle(
          staff
            .filter((s) => canWork(s, d, patternId, makeCanWorkContext(grid, input)))
            .map((s) => {
              const prefer = staffRuleAdjust(s.id, d, patternId, input)
              return {
                s,
                prefer,
                priority:
                  workCountOf(grid, s.id, daysInMonth, patternById) +
                  typeCountOf(grid, s.id, patternId, daysInMonth) * config.engine.typeCountWeight +
                  // 前後5日に同じ勤務が入っている人は後回し（勤務の種類が前半・後半に固まらないように。§34）
                  (typeByWindow ? nearbySameType(grid, s.id, patternId, d, 5, daysInMonth) * config.engine.typeNearbyWeight : 0) +
                  restPenaltyFor(grid, s.id, d, patternId, patternById, settings.minRestHours, config.engine.restPenalty) -
                  consecutiveOffStreakBefore(grid, s.id, d, patternById) * config.engine.offStreakBonusWeight +
                  prefer,
              }
            }),
          rnd,
        ).sort((a, b) => a.priority - b.priority)
        if (!candidates.length) break
        // 上位から均等に抽選するため、優先度を上げ下げするだけでは抽選で打ち消されてしまう
        // （抽選で3番手を引く状況では、優先している職員が30日中0日しか選ばれず、
        //  「勤務させない（推奨）」はどの条件でもまったく効いていなかった）。
        // 上位の中で、職員ルールで後押しされている人（この勤務を優先・この日は必ず勤務）がいればその人たちから、
        // いなければ押し下げられていない人（別の勤務を優先・この日は勤務させない、に当たらない人）から選ぶ。
        // 全員が押し下げ対象のときは誰かが入る必要があるので全員から選ぶ。
        // 上位に入るかどうかは従来どおり勤務日数などで決まるので、公平性の歯止めは残る
        const top = candidates.slice(0, Math.min(config.engine.dayPickTopN, candidates.length))
        const boosted = top.filter((c) => c.prefer < 0)
        const neutral = top.filter((c) => c.prefer === 0)
        const pool = boosted.length > 0 ? boosted : neutral.length > 0 ? neutral : top
        const pick = pool[randomInt(rnd, pool.length)].s
        setCell(grid, pick.id, d, patternId)
        cur++
      }
    }
  }

  // 4. 空セルは公休で埋める
  for (const s of staff) {
    for (let d = 1; d <= daysInMonth; d++) {
      if (!getCell(grid, s.id, d)) setCell(grid, s.id, d, offPattern.id)
    }
  }

  // 5. 必要出勤日数の補充
  fillMinimumWorkdays(grid, input)

  // 6. 修復
  repair(grid, input)

  // 7. 局所改善
  hillClimb(grid, input, profile, config.engine.hillClimbMs)

  // 8. 再修復 → 採点
  repair(grid, input)

  const check = checkMonth(makeCheckInput(grid, input))
  const scores = scoreGrid(input, grid, profile)

  return {
    profileKey: profile.key,
    label: profile.label,
    weights: profile.weights,
    assignments: grid,
    scores,
    hardCount: check.hardCount,
    softCount: check.softCount,
    hardViolations: check.hard,
    softViolations: check.soft,
    fulfillmentRate: fulfillmentRate(input, grid),
  }
}
