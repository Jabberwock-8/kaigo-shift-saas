/**
 * シフト表の違反チェック（旧HTML版 checkMonth 相当）。
 * UI・Firestoreに依存しない純粋なロジック。docs/firestore-design.md §9 の方針どおり、
 * 生成エンジン（Phase 4d）からもこのまま呼び出す想定。
 */
import type { Rule, RuleCond } from '../../types/models'
import { parseTimeToHours, weekdayOf } from '../../lib/dateUtils'
import { ruleText, type RuleTextContext } from './ruleText'
import { akeAllowsConsecutiveNights, akeRequiresOffNextDay, PREV_TAIL_DAYS } from './gridUtils'
import { resolveLimits } from './limits'
import { gridViewFor } from './gridRows'
import { ruleAppliesToDate } from './ruleMatch'
import type { CheckInput, CheckResult, PatternWithId, ViolationItem, RuleWithId, StaffWithId } from './types'

/**
 * ルール1件・1日分を評価するための文脈。
 * score.ts（Phase 4d-1）が「推奨ルール充足率」を計算する際にも再利用する
 * （評価ロジックを二重実装しないため）。
 */
export interface EvalCtx {
  staff: StaffWithId[]
  patternById: Map<string, PatternWithId>
  assignedOf: (staffId: string, day: number) => string | undefined
  /** 生活相談員などの兼務行（secondaryShift ターゲットの評価にだけ使う）。未対応の呼び出し元ではundefinedのままでよい */
  assignedOfSecondary?: (staffId: string, day: number) => string | undefined
  isWorkPattern: (patternId: string | undefined) => boolean
  ruleTextCtx: RuleTextContext
  /**
   * その日にその勤務の人の数（staff のうち）。渡すと、勤務の人数を数えるルールでこれを使う（B2。数え方は同じ）。
   * 未指定なら従来どおり assignedOf で1人ずつ数える
   */
  countAssigned?: (day: number, patternId: string) => number
}

export interface RuleViolation {
  message: string
  cells?: { staffId: string; day: number }[]
}

export function evalRuleDay(rule: Rule, day: number, ctx: EvalCtx): RuleViolation | null {
  const { target, cond } = rule
  // 説明文は違反があったときだけ作る（探索で1手ごとに全ルール×全日を調べるため。B2）
  const label = () => ruleText(rule, ctx.ruleTextCtx)

  if (target.type === 'shift') {
    const patternId = target.value as string
    const n = ctx.countAssigned
      ? ctx.countAssigned(day, patternId)
      : ctx.staff.filter((s) => ctx.assignedOf(s.id, day) === patternId).length
    return countViolation(cond, n, label)
  }

  if (target.type === 'secondaryShift') {
    const patternId = target.value as string
    const n = ctx.staff.filter((s) => ctx.assignedOfSecondary?.(s.id, day) === patternId).length
    return countViolation(cond, n, label)
  }

  if (target.type === 'qualification' || target.type === 'trait') {
    const value = target.value as string
    const working = ctx.staff.filter((s) => ctx.isWorkPattern(ctx.assignedOf(s.id, day)))
    const has = (s: StaffWithId) =>
      target.type === 'qualification'
        ? (s.qualifications ?? []).includes(value)
        : (s.traits ?? []).includes(value)
    const n = working.filter(has).length
    return countViolation(cond, n, label)
  }

  if (target.type === 'staff') {
    const staffId = target.value as string
    const pid = ctx.assignedOf(staffId, day)
    const isW = ctx.isWorkPattern(pid)
    if (cond.type === 'work' && !isW) return { message: label(), cells: [{ staffId, day }] }
    if (cond.type === 'off' && isW) return { message: label(), cells: [{ staffId, day }] }
    if (cond.type === 'preferShift' && isW && pid !== cond.value) {
      const cur = ctx.patternById.get(pid ?? '')?.label ?? pid
      return { message: `${label()}（現在${cur}）`, cells: [{ staffId, day }] }
    }
    return null
  }

  if (target.type === 'shiftGroup') {
    const ids = (target.value as string[] | undefined) ?? []
    const counts = ids.map((id) =>
      ctx.countAssigned ? ctx.countAssigned(day, id) : ctx.staff.filter((s) => ctx.assignedOf(s.id, day) === id).length,
    )
    const total = counts.reduce((a, b) => a + b, 0)
    const activeTypes = counts.filter((c) => c > 0).length
    if (cond.type === 'atLeastGroup' && total < (cond.count ?? 0)) {
      return { message: `${label()}（現在${total}名）` }
    }
    if (cond.type === 'notTogetherGroup' && activeTypes > 1) {
      const cells: { staffId: string; day: number }[] = []
      ids.forEach((id) => {
        ctx.staff
          .filter((s) => ctx.assignedOf(s.id, day) === id)
          .forEach((s) => cells.push({ staffId: s.id, day }))
      })
      return { message: label(), cells }
    }
    return null
  }

  if (target.type === 'traitPair') {
    const working = ctx.staff.filter((s) => ctx.isWorkPattern(ctx.assignedOf(s.id, day)))
    const groupA = working.filter((s) => (s.traits ?? []).includes(target.value as string))
    const groupB = working.filter((s) => (s.traits ?? []).includes(target.value2 as string))
    if (cond.type === 'together') {
      const bad = groupA.filter(
        (a) => !groupB.some((b) => b.id !== a.id && ctx.assignedOf(b.id, day) === ctx.assignedOf(a.id, day)),
      )
      if (bad.length) {
        return {
          message: `${label()}（${bad.map((p) => p.name).join('、')}が単独）`,
          cells: bad.map((p) => ({ staffId: p.id, day })),
        }
      }
    }
    if (cond.type === 'notTogether') {
      const cells: { staffId: string; day: number }[] = []
      groupA.forEach((a) =>
        groupB.forEach((b) => {
          if (a.id !== b.id && ctx.assignedOf(a.id, day) === ctx.assignedOf(b.id, day)) {
            cells.push({ staffId: a.id, day })
            cells.push({ staffId: b.id, day })
          }
        }),
      )
      if (cells.length) return { message: label(), cells }
    }
    return null
  }

  return null
}

function countViolation(cond: RuleCond, n: number, label: () => string): RuleViolation | null {
  if (cond.type === 'exact' && n !== cond.count) return { message: `${label()}（現在${n}名）` }
  if (cond.type === 'atLeast' && n < (cond.count ?? 0)) return { message: `${label()}（現在${n}名）` }
  if (cond.type === 'atMost' && n > (cond.count ?? 0)) return { message: `${label()}（現在${n}名）` }
  if (cond.type === 'none' && n > 0) return { message: label() }
  return null
}

export function checkMonth(
  input: CheckInput,
  onRuleViolation?: (rule: RuleWithId, day: number, violation: RuleViolation) => void,
): CheckResult {
  const {
    yearMonth,
    daysInMonth,
    staff,
    employmentTypes,
    shiftPatterns,
    assignments,
    secondaryAssignments,
    rules,
    compatibilities,
    settings,
    monthlyMaxDaysOverride,
    prevTail,
    gridView,
  } = input
  const patternById = new Map(shiftPatterns.map((p) => [p.id, p]))
  // 違反の文言は施設の夜勤明けの記号で出す（準夜勤の施設は「明休」、ロング夜勤の施設は「明出」など）
  const akeCode = shiftPatterns.find((p) => p.category === 'afterNight')?.code ?? '明'
  const staffById = new Map(staff.map((s) => [s.id, s]))
  const employmentTypeById = new Map(employmentTypes.map((e) => [e.id, e]))

  const cellMessages: Record<string, Record<number, string[]>> = {}
  const staffMessages: Record<string, string[]> = {}
  const hard: string[] = []
  const soft: string[] = []

  const addCell = (staffId: string, day: number, msg: string) => {
    if (!cellMessages[staffId]) cellMessages[staffId] = {}
    if (!cellMessages[staffId][day]) cellMessages[staffId][day] = []
    cellMessages[staffId][day].push(msg)
  }
  // 違反ごとの職員・日（一覧からそのマスへ飛ぶため。§33）。hard / soft の文字列の一覧は従来どおり
  const items: ViolationItem[] = []
  const addHard = (text: string, staffId?: string, day?: number) => {
    hard.push(text)
    items.push({ kind: 'hard', text, staffId, day })
  }
  const addSoft = (text: string, staffId?: string, day?: number) => {
    soft.push(text)
    items.push({ kind: 'soft', text, staffId, day })
  }
  const addStaffMsg = (staffId: string, msg: string) => {
    if (!staffMessages[staffId]) staffMessages[staffId] = []
    staffMessages[staffId].push(msg)
  }

  // 1日より前は前月末の勤務（前月の勤務表が無ければ undefined）。当月は行の並びで引く（B2。結果は同じ）
  const view = gridViewFor(gridView, assignments, daysInMonth, staff)
  const readRow = view.read
  const assignedOf = (staffId: string, day: number) => (day < 1 ? prevTail?.[staffId]?.[String(day)] : readRow(staffId, day))
  const assignedOfSecondary = (staffId: string, day: number) => secondaryAssignments?.[staffId]?.[String(day)]
  const patternOf = (staffId: string, day: number) => {
    const id = assignedOf(staffId, day)
    return id ? patternById.get(id) : undefined
  }
  const isWorkPattern = (patternId: string | undefined) => !!patternId && !!patternById.get(patternId)?.isWork
  // 勤務ごとの連続日数の上限がある勤務（日ごとに作り直さない。B2）
  const capPatternIds = Object.keys(settings.shiftConsecutiveCaps)

  // ---- 職員ごとのチェック ----
  for (const s of staff) {
    // シフト作成の対象外（施設長・看護師など）は勤務を手で入れるため、個人の日数・連続・夜勤などの決まりは見ない
    if (s.excludeFromGeneration) continue
    // この人の当月の勤務（ID と勤務パターン）を先に並べておき、番号で引く（B2。月の外の日は従来どおり）
    const ids = readRow.row(s.id)
    const pats = ids.map((id) => (id ? patternById.get(id) : undefined))
    const idAt = (day: number) => (day >= 1 && day <= daysInMonth ? ids[day] : assignedOf(s.id, day))
    const patAt = (day: number) => (day >= 1 && day <= daysInMonth ? pats[day] : patternOf(s.id, day))
    const wc = s.workConditions ?? {}
    const limits = resolveLimits(
      s,
      employmentTypeById.get(s.employmentTypeId ?? ''),
      settings,
      monthlyMaxDaysOverride?.[s.id],
      daysInMonth,
    )

    let workCount = 0
    let nightCount = 0
    // 前月末から続いている連続勤務を引き継ぐ（月の初めの連続勤務の上限を、月をまたいで数える）
    const tailKnown = !!prevTail?.[s.id]
    let consecutive = 0
    for (let d = 0; d >= 1 - PREV_TAIL_DAYS && patAt(d)?.isWork; d--) consecutive++
    const consecutiveByPattern: Record<string, number> = {}
    const lastPrevId = idAt(0)
    if (lastPrevId && settings.shiftConsecutiveCaps[lastPrevId] != null) {
      let n = 0
      for (let d = 0; d >= 1 - PREV_TAIL_DAYS && idAt(d) === lastPrevId; d--) n++
      consecutiveByPattern[lastPrevId] = n
    }

    // 前月末の夜勤の続き（前月の最終日・その前日の夜勤に対する、当月1・2日の明・休み）
    if (tailKnown) {
      const p0 = patAt(0)
      const pm1 = patAt(-1)
      const p1 = patAt(1)
      const p2 = patAt(2)
      if (settings.nightMode === 'ake') {
        if (p0?.isNight && !(p1?.isNight && akeAllowsConsecutiveNights(settings))) {
          if (p1?.category !== 'afterNight') {
            addHard(`${s.name}: 1日 夜勤翌日は「${akeCode}」が必要（前月末の夜勤）`, s.id, 1)
            addCell(s.id, 1, `夜勤翌日は${akeCode}が必要（前月末の夜勤）`)
          } else if (akeRequiresOffNextDay(settings) && daysInMonth >= 2 && p2?.category !== 'off') {
            addHard(`${s.name}: 2日 ${akeCode}の翌日は「休」が必要`, s.id, 2)
            addCell(s.id, 2, `${akeCode}の翌日は休が必要`)
          }
        }
        if (pm1?.isNight && p0?.category === 'afterNight' && akeRequiresOffNextDay(settings) && p1?.category !== 'off') {
          addHard(`${s.name}: 1日 ${akeCode}の翌日は「休」が必要（前月末の夜勤）`, s.id, 1)
          addCell(s.id, 1, `${akeCode}の翌日は休が必要（前月末の夜勤）`)
        }
      } else if (settings.nightMode === 'direct' && p0?.isNight) {
        // 前月末から続く夜勤の終わりを探し、その翌日が勤務なら違反
        let e = 0
        while (e + 1 <= daysInMonth && patAt(e + 1)?.isNight) e++
        if (e + 1 <= daysInMonth && patAt(e + 1)?.isWork) {
          addHard(`${s.name}: ${e + 1}日 夜勤翌日は休みが必要（前月末の夜勤）`, s.id, e + 1)
          addCell(s.id, e + 1, '夜勤翌日は休みが必要（前月末の夜勤）')
        }
      }
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const patternId = idAt(d)
      const pattern = patternId ? patternById.get(patternId) : undefined

      if (pattern?.isWork) {
        workCount++
        if (pattern.isNight) nightCount++
        consecutive++

        if (limits.maxConsecutive != null && consecutive > limits.maxConsecutive) {
          addHard(`${s.name}: 連続勤務が上限${limits.maxConsecutive}日を超過（${d}日時点）`, s.id, d)
          addCell(s.id, d, `連続勤務が上限${limits.maxConsecutive}日を超過`)
        }

        const allowed = wc.workablePatternIds
        // 夜勤とセットで入る勤務（夜勤明け、夜勤の前日の決まった勤務）は、本人の「可能な勤務」に無くても対応外としない。
        // 夜勤練習（R1）だけを可能な勤務にした新人に、前日の M3・翌日の明出まで対応外と出ていたため
        const nextIsNight = !!patAt(d + 1)?.isNight
        const comesWithNight =
          (pattern.category === 'afterNight' && !!patAt(d - 1)?.isNight) ||
          (!!settings.nightPrecedingPatternId && pattern.id === settings.nightPrecedingPatternId && nextIsNight)
        if (allowed && allowed.length > 0 && !allowed.includes(pattern.id) && !comesWithNight) {
          addHard(`${s.name}: ${d}日 対応外の勤務（${pattern.label}）`, s.id, d)
          addCell(s.id, d, '対応外の勤務')
        }

        const weekday = weekdayOf(yearMonth, d)
        if ((wc.fixedOffWeekdays ?? []).includes(weekday)) {
          addHard(`${s.name}: ${d}日 固定休みの曜日に勤務`, s.id, d)
          addCell(s.id, d, '固定休みの曜日に勤務')
        }

        // パターン別の連続日数上限
        for (const pid of capPatternIds) {
          if (patternId === pid) {
            consecutiveByPattern[pid] = (consecutiveByPattern[pid] ?? 0) + 1
            const cap = settings.shiftConsecutiveCaps[pid]
            if (consecutiveByPattern[pid] > cap) {
              const capLabel = patternById.get(pid)?.label ?? pid
              addHard(`${s.name}: ${capLabel}の連続が上限${cap}日を超過（${d}日時点）`, s.id, d)
              addCell(s.id, d, `${capLabel}の連続が上限${cap}日を超過`)
            }
          } else {
            consecutiveByPattern[pid] = 0
          }
        }
      } else {
        consecutive = 0
        for (const pid in consecutiveByPattern) consecutiveByPattern[pid] = 0
      }

      // ---- 夜勤の前日の決まった勤務（M3→夜勤 など。夜勤の連続中と月の1日は除く） ----
      if (settings.nightPrecedingPatternId && pattern?.isNight && d > 1) {
        const prevPattern = patAt(d - 1)
        if (!prevPattern?.isNight && prevPattern?.id !== settings.nightPrecedingPatternId) {
          const preCode = patternById.get(settings.nightPrecedingPatternId)?.code ?? '決まった勤務'
          addHard(`${s.name}: ${d - 1}日 夜勤の前日は「${preCode}」が必要`, s.id, d - 1)
          addCell(s.id, d - 1, `夜勤の前日は${preCode}が必要`)
        }
      }

      // ---- 夜勤ブロックの整合性（settings.nightMode 設定時のみ） ----
      if (settings.nightMode === 'ake') {
        // 1日の明は、前月の勤務表があるときだけ前月末の夜勤と照らす（無いと前月の夜勤が分からないため）
        if (pattern?.category === 'afterNight' && (d > 1 || tailKnown)) {
          const prevPattern = patAt(d - 1)
          if (!prevPattern?.isNight) {
            addHard(`${s.name}: ${d}日 夜勤なしの「${akeCode}」`, s.id, d)
            addCell(s.id, d, `夜勤なしの${akeCode}`)
          }
        }
        if (pattern?.isNight) {
          const nextPattern = d + 1 <= daysInMonth ? patAt(d + 1) : undefined
          if (nextPattern?.isNight && akeAllowsConsecutiveNights(settings)) {
            // 夜勤の連続中。明は連続の最後の夜勤の翌日で確かめる
          } else if (d + 1 <= daysInMonth && nextPattern?.category !== 'afterNight') {
            addHard(`${s.name}: ${d + 1}日 夜勤翌日は「${akeCode}」が必要`, s.id, d + 1)
            addCell(s.id, d + 1, `夜勤翌日は${akeCode}が必要`)
          } else if (akeRequiresOffNextDay(settings) && d + 2 <= daysInMonth) {
            const next2Pattern = patAt(d + 2)
            if (next2Pattern?.category !== 'off') {
              addHard(`${s.name}: ${d + 2}日 ${akeCode}の翌日は「休」が必要`, s.id, d + 2)
              addCell(s.id, d + 2, `${akeCode}の翌日は休が必要`)
            }
          } else if (d + 2 <= daysInMonth) {
            const next2Id = idAt(d + 2)
            if (next2Id && settings.nightAvoidPatternIdsAfter2.includes(next2Id)) {
              const avoidLabel = patternById.get(next2Id)?.label ?? next2Id
              addHard(`${s.name}: ${d + 2}日 夜勤の2日後に${avoidLabel}は避ける`, s.id, d + 2)
              addCell(s.id, d + 2, `夜勤の2日後に${avoidLabel}は避ける`)
            }
          }
        }
      } else if (settings.nightMode === 'direct') {
        const prevPattern = patAt(d - 1)
        const prevWasNight = !!prevPattern?.isNight
        if (pattern?.isNight && !prevWasNight) {
          // 夜勤ブロックの開始日。終端 e を探す
          let e = d
          while (e + 1 <= daysInMonth && patAt(e + 1)?.isNight) e++
          if (e + 1 <= daysInMonth) {
            const nextPattern = patAt(e + 1)
            if (nextPattern?.isWork) {
              addHard(`${s.name}: ${e + 1}日 夜勤翌日は休みが必要`, s.id, e + 1)
              addCell(s.id, e + 1, '夜勤翌日は休みが必要')
            } else if (e + 2 <= daysInMonth) {
              const next2Id = idAt(e + 2)
              if (next2Id && settings.nightAvoidPatternIdsAfter2.includes(next2Id)) {
                const avoidLabel = patternById.get(next2Id)?.label ?? next2Id
                addHard(`${s.name}: ${e + 2}日 夜勤の2日後に${avoidLabel}は避ける`, s.id, e + 2)
                addCell(s.id, e + 2, `夜勤の2日後に${avoidLabel}は避ける`)
              }
            }
          }
        }
      }

      // ---- 休息時間（既定は推奨(soft)。treatRestHoursAsHard=true なら必須(hard)扱い） ----
      if (settings.minRestHours != null && d < daysInMonth) {
        const p1 = patAt(d)
        const p2 = patAt(d + 1)
        if (p1?.isWork && p2?.isWork && !p1.isNight && !p2.isNight) {
          const end1 = parseTimeToHours(p1.endTime)
          const start2 = parseTimeToHours(p2.startTime)
          if (end1 != null && start2 != null) {
            let gap = 24 - end1 + start2
            if (gap > 24) gap -= 24
            if (gap < settings.minRestHours) {
              const msg = `${s.name}: ${d}〜${d + 1}日 休息時間が${gap.toFixed(1)}時間しかありません（${p1.label} ${p1.endTime}終業→${p2.label} ${p2.startTime}出勤）`
              if (settings.treatRestHoursAsHard !== false) {
                addHard(msg, s.id, d)
                addCell(s.id, d, '休息時間不足')
                addCell(s.id, d + 1, '休息時間不足')
              } else {
                addSoft(msg, s.id, d)
              }
            }
          }
        }
      }
    }

    if (limits.targetWorkdays != null && workCount < limits.targetWorkdays) {
      const msg = `必要出勤日数(${limits.targetWorkdays}日)に届いていません（現在${workCount}日）`
      addHard(`${s.name}: ${msg}`, s.id)
      addStaffMsg(s.id, msg)
    }
    if (limits.maxWorkdays != null && workCount > limits.maxWorkdays) {
      const msg = `最大勤務日数(${limits.maxWorkdays}日)を超過（現在${workCount}日）`
      addHard(`${s.name}: ${msg}`, s.id)
      addStaffMsg(s.id, msg)
    }
    if (limits.maxNights != null && nightCount > limits.maxNights) {
      const msg = `夜勤上限(${limits.maxNights}回)を超過（現在${nightCount}回）`
      addHard(`${s.name}: ${msg}`, s.id)
      addStaffMsg(s.id, msg)
    }
  }

  // ---- 相性×（同一シフトへの同席を禁止。settings.treatCompatibilityXAsHard===false なら判定しない） ----
  if (settings.treatCompatibilityXAsHard !== false) {
    for (const c of compatibilities) {
      if (c.level !== 'x') continue
      for (let d = 1; d <= daysInMonth; d++) {
        const pa = assignedOf(c.staffIdA, d)
        const pb = assignedOf(c.staffIdB, d)
        if (pa && pa === pb && isWorkPattern(pa)) {
          const nameA = staffById.get(c.staffIdA)?.name ?? '?'
          const nameB = staffById.get(c.staffIdB)?.name ?? '?'
          addHard(`${d}日: 相性×の${nameA}と${nameB}が同一シフト`, c.staffIdA, d)
          addCell(c.staffIdA, d, '相性×ペアと同一シフト')
          addCell(c.staffIdB, d, '相性×ペアと同一シフト')
        }
      }
    }
  }

  // ---- 条件（ルールビルダー） ----
  const ruleTextCtx: RuleTextContext = {
    shiftLabel: (id) => patternById.get(id)?.label ?? '?',
    staffName: (id) => staffById.get(id)?.name ?? '?',
  }
  const countAssigned = (day: number, patternId: string) => view.dayCounts(day).get(patternId) ?? 0
  const evalCtx: EvalCtx = { staff, patternById, assignedOf, assignedOfSecondary, isWorkPattern, ruleTextCtx, countAssigned }

  const enabledRules: RuleWithId[] = rules.filter((r) => r.enabled)
  for (const r of enabledRules) {
    for (let d = 1; d <= daysInMonth; d++) {
      if (!ruleAppliesToDate(r.days, yearMonth, d)) continue
      const violation = evalRuleDay(r, d, evalCtx)
      if (!violation) continue
      // 仕上げの交換では、一覧では日単位にまとめる推奨ルールを含め、実際の該当者を比較する。
      onRuleViolation?.(r, d, violation)
      const msg = `${d}日: ${violation.message}`
      if (r.kind === 'hard') {
        // 職員が決まる条件（その人の勤務など）は最初の職員、人数の条件は日だけ
        addHard(msg, violation.cells?.[0]?.staffId, d)
        violation.cells?.forEach((c) => addCell(c.staffId, c.day, violation.message))
      } else {
        addSoft(msg, undefined, d)
      }
    }
  }

  return {
    cellMessages,
    staffMessages,
    hard,
    soft,
    items,
    hardCount: hard.length,
    softCount: soft.length,
  }
}
