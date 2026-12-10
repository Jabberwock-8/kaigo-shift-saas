import { describe, expect, it } from 'vitest'
import { checkMonth } from '../check'
import type { GenerationProfile } from '../defaults'
import { finalizeDayTypeSwap } from '../finalDayTypeSwap'
import { makeCheckInput } from '../gridUtils'
import { fulfillmentRate, scoreGrid, scoreTotalExact } from '../score'
import type { AssignmentGrid, Candidate, GenerateInput } from '../types'
import { OFF, rule, staff } from './fixtures'
import { swapFixture } from './fixtures/typeSwap'

function candidate(input: GenerateInput, grid: AssignmentGrid, profile: GenerationProfile): Candidate {
  const checked = checkMonth(makeCheckInput(grid, input))
  return {
    profileKey: profile.key, label: profile.label, weights: profile.weights,
    assignments: grid, scores: scoreGrid(input, grid, profile),
    hardCount: checked.hardCount, softCount: checked.softCount,
    hardViolations: checked.hard, softViolations: checked.soft,
    fulfillmentRate: fulfillmentRate(input, grid),
  }
}

function lockOtherDays(input: GenerateInput, grid: AssignmentGrid, open = [13, 18]) {
  input.baseAssignments = structuredClone(grid)
  input.lockedCells = {}
  for (const [id, row] of Object.entries(grid)) {
    input.lockedCells[id] = {}
    for (const day of Object.keys(row)) {
      if (!open.includes(Number(day))) input.lockedCells[id][day] = true
    }
  }
}

function exchange(grid: AssignmentGrid, first = 13, second = 18, left = 'a', right = 'b') {
  const changed = structuredClone(grid)
  for (const day of [first, second]) {
    changed[left][day] = grid[right][day]
    changed[right][day] = grid[left][day]
  }
  return changed
}

function halfDeviations(grid: AssignmentGrid) {
  return ['a', 'b'].flatMap((id) => ['B1', 'M1'].map((pattern) => {
    const shifts = Object.entries(grid[id]).filter(([, value]) => value === pattern)
    const first = shifts.filter(([day]) => Number(day) <= 15).length
    return Math.abs(first - shifts.length / 2) // 30日月
  }))
}

function expectKept(input: GenerateInput, profile: GenerationProfile, grid: AssignmentGrid) {
  const original = candidate(input, grid, profile)
  const snapshot = structuredClone(original)
  expect(finalizeDayTypeSwap(input, profile, original)).toEqual(snapshot)
  expect(original).toEqual(snapshot)
}

describe('最終候補の日勤種類交換', () => {
  it('13日と18日の完全同点の交換で両職員のB1・M1が3回ずつになり、元の候補と入力を保持する', () => {
    const { input, profile, biased, balanced } = swapFixture()
    input.wishes = [{ staffId: 'a', day: 1 }]
    lockOtherDays(input, biased)
    const original = candidate(input, biased, profile)
    original.baseRevision = 4
    const snapshot = structuredClone({ original, input })
    const changed = finalizeDayTypeSwap(input, profile, original)
    expect(scoreTotalExact(input, balanced, profile)).toBe(scoreTotalExact(input, biased, profile))
    expect(halfDeviations(biased)).toEqual([1, 1, 1, 1])
    expect(halfDeviations(changed.assignments)).toEqual([0, 0, 0, 0])
    expect(changed).toEqual({ ...candidate(input, balanced, profile), baseRevision: 4 })
    expect({ original, input }).toEqual(snapshot)
  })

  it('4組の偏差二乗和が下がっても、既に均等な別職員のB1を悪化させる手は採らない', () => {
    const { input, profile, biased } = swapFixture()
    biased.b[1] = biased.b[4] = 'B1'
    lockOtherDays(input, biased)
    const exchanged = exchange(biased)
    expect(halfDeviations(biased)).toEqual([1, 1, 0, 1])
    expect(halfDeviations(exchanged)).toEqual([0, 0, 1, 0])
    expect(scoreTotalExact(input, biased, profile)).toBe(scoreTotalExact(input, exchanged, profile))
    expectKept(input, profile, biased)
  })

  it('各種類5回で前半・後半の2対3が逆になるだけなら、同点でも元のままにする', () => {
    const { input, profile, biased } = swapFixture()
    for (const id of ['a', 'b']) biased[id][2] = biased[id][23] = OFF.id
    lockOtherDays(input, biased)
    const swapped = exchange(biased)
    expect(halfDeviations(biased)).toEqual([0.5, 0.5, 0.5, 0.5])
    expect(halfDeviations(swapped)).toEqual(halfDeviations(biased))
    expect(scoreTotalExact(input, biased, profile)).toBe(scoreTotalExact(input, swapped, profile))
    expectKept(input, profile, biased)
  })

  it.each(['hard', 'soft'] as const)('違反件数も精密点も同じでも、%sの違反日が18日から13日に移る交換を拒む', (kind) => {
    const { input, profile, biased, balanced } = swapFixture()
    lockOtherDays(input, biased)
    input.rules = [rule({
      kind, days: { type: 'dates', values: ['2026-09-13', '2026-09-18'] },
      target: { type: 'staff', value: 'a' }, cond: { type: 'preferShift', value: 'B1' },
    })]
    const before = checkMonth(makeCheckInput(biased, input))
    const after = checkMonth(makeCheckInput(balanced, input))
    expect(before[kind]).toHaveLength(1)
    expect(after[kind]).toHaveLength(1)
    expect(after[kind]).not.toEqual(before[kind])
    expect(scoreTotalExact(input, biased, profile)).toBe(scoreTotalExact(input, balanced, profile))
    expectKept(input, profile, biased)
  })

  it('同じ13日の同じ推奨違反でも、対象職員がaとcからbとcに入れ替わる交換は拒む', () => {
    const { input, profile, biased } = swapFixture()
    input.staff.push(staff('c'))
    input.shiftPatterns.push({ ...input.shiftPatterns.find(p => p.id === 'B1')!, id: 'C1', code: 'C1', label: 'C1勤' })
    biased.c = { 13: 'C1' }
    lockOtherDays(input, biased)
    const exchanged = exchange(biased)
    const avoidTogether = rule({
      kind: 'soft', days: { type: 'dates', values: ['2026-09-13'] },
      target: { type: 'shiftGroup', value: ['B1', 'C1'] }, cond: { type: 'notTogetherGroup' },
    })
    input.rules = [avoidTogether]
    const [before, after] = [biased, exchanged].map(grid => {
      const people: string[] = []
      const check = checkMonth(makeCheckInput(grid, input), (r, day, violation) => {
        expect(r.id).toBe(avoidTogether.id)
        expect(day).toBe(13)
        people.push(...(violation.cells ?? []).map(cell => cell.staffId))
      })
      return { messages: check.soft, people: people.sort() }
    })
    expect(before.messages).toHaveLength(1)
    expect(after.messages).toEqual(before.messages)
    expect(before.people).toEqual(['a', 'c'])
    expect(after.people).toEqual(['b', 'c'])
    expect(scoreGrid(input, biased, profile)).toEqual(scoreGrid(input, exchanged, profile))
    expect(scoreTotalExact(input, biased, profile)).toBe(scoreTotalExact(input, exchanged, profile))
    expectKept(input, profile, biased)
  })

  it.each(['hard', 'soft'] as const)('職員指定ルールの%s違反を1件新しく作る交換を拒む', (kind) => {
    const { input, profile, biased, balanced } = swapFixture()
    lockOtherDays(input, biased)
    input.rules = [rule({
      kind, days: { type: 'dates', values: ['2026-09-13'] },
      target: { type: 'staff', value: 'a' }, cond: { type: 'preferShift', value: 'B1' },
    })]
    expect(checkMonth(makeCheckInput(biased, input))[kind]).toHaveLength(0)
    expect(checkMonth(makeCheckInput(balanced, input))[kind]).toHaveLength(1)
    expectKept(input, profile, biased)
  })

  it('総合点の重みが0の項目でも、表示される内訳が変わる交換は採らない', () => {
    const { input, profile, biased, balanced } = swapFixture()
    lockOtherDays(input, biased)
    const zeroSoftWeight = { ...profile, weights: { ...profile.weights, soft: 0 } }
    input.rules = [rule({
      kind: 'soft', days: { type: 'dates', values: ['2026-09-13'] },
      target: { type: 'staff', value: 'a' }, cond: { type: 'preferShift', value: 'M1' },
    })]
    expect(scoreTotalExact(input, biased, zeroSoftWeight)).toBe(scoreTotalExact(input, balanced, zeroSoftWeight))
    expect(scoreGrid(input, balanced, zeroSoftWeight).soft).toBeGreaterThan(scoreGrid(input, biased, zeroSoftWeight).soft)
    expectKept(input, zeroSoftWeight, biased)
  })

  it('許された交換で既存の必須違反も解消したら、返す候補の違反件数と本文を更新する', () => {
    const { input, profile, biased, balanced } = swapFixture()
    lockOtherDays(input, biased)
    input.rules = [rule({
      kind: 'hard', days: { type: 'dates', values: ['2026-09-13'] },
      target: { type: 'staff', value: 'a' }, cond: { type: 'preferShift', value: 'M1' },
    })]
    const original = candidate(input, biased, profile)
    expect(original.hardCount).toBe(1)
    expect(original.hardViolations).toHaveLength(1)
    const improved = finalizeDayTypeSwap(input, profile, original)
    expect(improved).toEqual(candidate(input, balanced, profile))
    expect(improved.hardCount).toBe(0)
    expect(improved.hardViolations).toEqual([])
  })

  it.each(['高い', '低い'] as const)('全表示点が同じでも、精密点が元より僅かに%s交換は採らない', (direction) => {
    const { input, profile, biased } = swapFixture()
    // 種類の旬内偏りの係数を小さくして、丸めに隠れる精密点の差を作る。
    input.config = { ...input.config, score: { ...input.config.score, spread: { ...input.config.score.spread, typeK: 0.1 } } }
    if (direction === '高い') {
      for (const [day, a, b] of [[3, 'B1', 'M1'], [22, 'M1', 'B1']] as const) {
        biased.a[day] = a
        biased.b[day] = b
      }
    }
    lockOtherDays(input, biased, [7, 23])
    const exchanged = exchange(biased, 7, 23)
    const difference = scoreTotalExact(input, exchanged, profile) - scoreTotalExact(input, biased, profile)
    if (direction === '高い') expect(difference).toBeGreaterThan(0)
    else expect(difference).toBeLessThan(0)
    expect(scoreGrid(input, exchanged, profile)).toEqual(scoreGrid(input, biased, profile))
    expect(halfDeviations(exchanged).every((value, i) => value < halfDeviations(biased)[i])).toBe(true)
    expectKept(input, profile, biased)
  })

  it('夜勤の実退勤から日勤まで11時間を切る交換を、同点・同じ違反内容でも拒む', () => {
    const { input, profile, biased } = swapFixture()
    input.shiftPatterns.push({ id: 'N', code: 'N', label: '夜勤', isWork: true, isNight: true,
      category: 'night', startTime: '18:00', endTime: '02:00' })
    input.settings.minRestHours = 11
    biased.b[12] = 'N'
    lockOtherDays(input, biased)
    // 12日夜勤は13日02:00退勤。13日M1は13:00開始（11h）、入替後B1は08:30開始（6.5h）。
    const exchanged = exchange(biased)
    expect(checkMonth(makeCheckInput(exchanged, input)).items).toEqual(checkMonth(makeCheckInput(biased, input)).items)
    expect(scoreTotalExact(input, biased, profile)).toBe(scoreTotalExact(input, exchanged, profile))
    expectKept(input, profile, biased)
  })

  it.each([
    ['B1', 'startTime'], ['B1', 'endTime'], ['M1', 'startTime'], ['M1', 'endTime'],
  ] as const)('最低休息11時間を設定中に%sの%sが欠けたら、13日・18日の交換を見送る', (id, key) => {
    const { input, profile, biased, balanced } = swapFixture()
    input.settings.minRestHours = 11
    lockOtherDays(input, biased)
    expect(finalizeDayTypeSwap(input, profile, candidate(input, biased, profile)).assignments).toEqual(balanced)
    delete input.shiftPatterns.find(p => p.id === id)![key]
    expectKept(input, profile, biased)
    input.settings.minRestHours = null
    expect(finalizeDayTypeSwap(input, profile, candidate(input, biased, profile)).assignments).toEqual(balanced)
  })

  it('4マスのうち1マスがロック済みなら動かさない', () => {
    const { input, profile, biased } = swapFixture()
    lockOtherDays(input, biased)
    input.lockedCells.b[18] = true
    expectKept(input, profile, biased)
  })

  it.each([
    { status: '休職中', id: 'a', flags: { active: false } },
    { status: '自動生成対象外', id: 'b', flags: { excludeFromGeneration: true } },
  ])('交換対象の職員が$statusなら、既存の割当を維持する', ({ id, flags }) => {
    const { input, profile, biased, balanced } = swapFixture()
    lockOtherDays(input, biased)
    const original = candidate(input, biased, profile)
    expect(finalizeDayTypeSwap(input, profile, original).assignments).toEqual(balanced)
    input.staff = input.staff.map(person => person.id === id ? { ...person, ...flags } : person)
    expectKept(input, profile, biased)
  })

  it('夜勤前日として指定済みのB1を動かさない', () => {
    const { input, profile, biased } = swapFixture()
    input.shiftPatterns.push({ id: 'N', code: 'N', label: '夜勤', isWork: true, isNight: true, category: 'night' })
    input.settings.nightPrecedingPatternId = 'B1'
    biased.a[14] = 'N'
    lockOtherDays(input, biased)
    expectKept(input, profile, biased)
  })

  it('前月末が直行夜勤だった職員に、当月2日に夜勤2日後の禁止勤務を入れない', () => {
    const { input, profile, biased } = swapFixture()
    input.shiftPatterns.push({ id: 'N', code: 'N', label: '夜勤', isWork: true, isNight: true, category: 'night' })
    input.settings.nightMode = 'direct'
    input.settings.nightAvoidPatternIdsAfter2 = ['M1']
    // 2日と18日は異なる旬。同点で検査すべき手を作るため、種類の旬偏差の係数だけを0にする。
    input.config = { ...input.config, score: { ...input.config.score, spread: { ...input.config.score.spread, typeK: 0 } } }
    lockOtherDays(input, biased, [2, 18])
    const exchanged = exchange(biased, 2, 18)
    expect(exchanged.a[2]).toBe('M1')
    expect(scoreTotalExact(input, exchanged, profile)).toBe(scoreTotalExact(input, biased, profile))
    expect(finalizeDayTypeSwap(input, profile, candidate(input, biased, profile)).assignments).toEqual(exchanged)
    input.prevTail = { a: { 0: 'N' } }
    expectKept(input, profile, biased)
  })

  it('typeSpreadByWindow=falseなら13日・18日の改善を実行しない', () => {
    const { input, profile, biased, balanced } = swapFixture()
    input.config.engine.typeSpreadByWindow = false
    // 週別採点に切り替えてもこの交換が完全同点となる条件で、フラグ自体を試す。
    input.config = { ...input.config, score: { ...input.config.score, spread: { ...input.config.score.spread, typeK: 0 } } }
    lockOtherDays(input, biased)
    expect(scoreGrid(input, balanced, profile)).toEqual(scoreGrid(input, biased, profile))
    expect(scoreTotalExact(input, balanced, profile)).toBe(scoreTotalExact(input, biased, profile))
    expectKept(input, profile, biased)
  })

  it('複数の候補日の改善量が同じなら先の日付を選ぶ', () => {
    const { input, profile, biased } = swapFixture()
    lockOtherDays(input, biased, [11, 13, 16, 18])
    const first = exchange(biased, 11, 16)
    const later = exchange(biased, 13, 18)
    expect(halfDeviations(first)).toEqual(halfDeviations(later))
    expect(scoreTotalExact(input, first, profile)).toBe(scoreTotalExact(input, later, profile))
    expect(finalizeDayTypeSwap(input, profile, candidate(input, biased, profile)).assignments).toEqual(first)
  })

  it.each([
    { last: 23, rank: 128, accepted: true },
    { last: 24, rank: 129, accepted: false },
  ])('同じ改善量の225手で、唯一適格な9日・$last日の交換が$rank番目なら採用=$accepted', ({ last, accepted }) => {
    const { input, profile, biased } = swapFixture()
    const days = Array.from({ length: input.daysInMonth }, (_, i) => i + 1)
    for (const day of days) {
      biased.a[day] = day <= 15 ? 'B1' : 'M1'
      biased.b[day] = day <= 15 ? 'M1' : 'B1'
    }
    // 全15×15通りの交換が同じ偏差改善量・同じ精密点。日付指定の必須ルールだけで1手に絞る。
    input.config = { ...input.config, score: { ...input.config.score, spread: { ...input.config.score.spread, typeK: 0 } } }
    for (const [pattern, requiredDays] of [
      ['B1', days.filter(d => d <= 15 && d !== 9)],
      ['M1', days.filter(d => d >= 16 && d !== last)],
    ] as const) {
      input.rules.push(rule({
        kind: 'hard', days: { type: 'dates', values: requiredDays.map(d => `${input.yearMonth}-${String(d).padStart(2, '0')}`) },
        target: { type: 'staff', value: 'a' }, cond: { type: 'preferShift', value: pattern },
      }))
    }
    const unique = exchange(biased, 9, last)
    expect(checkMonth(makeCheckInput(unique, input)).hardCount).toBe(0)
    expect(checkMonth(makeCheckInput(exchange(biased, 9, 22), input)).hardCount).toBeGreaterThan(0)
    expect(scoreTotalExact(input, unique, profile)).toBe(scoreTotalExact(input, biased, profile))
    const original = candidate(input, biased, profile)
    expect(finalizeDayTypeSwap(input, profile, original).assignments).toEqual(accepted ? unique : biased)
    if (!accepted) {
      // 1日をロックすると先頭の15手が消え、同じ適格手が114番目となって採用される。
      lockOtherDays(input, biased, days.slice(1))
      expect(finalizeDayTypeSwap(input, profile, original).assignments).toEqual(unique)
    }
  })

  it('改善量の小さい先行210手があっても、日別人数と個人の月種類数を保ち、後続の最良の1手を選ぶ', () => {
    const { input, profile, biased } = swapFixture()
    const other = swapFixture('B2', 'M2')
    input.staff.push(staff('c'), staff('d'))
    input.shiftPatterns.push(...other.input.shiftPatterns.filter(p => p.isWork))
    biased.c = other.biased.a
    biased.d = other.biased.b
    input.config = { ...input.config, score: { ...input.config.score, spread: { ...input.config.score.spread, typeK: 0 } } }
    for (let day = 1; day <= input.daysInMonth; day++) {
      biased.a[day] = day <= 15 ? 'B1' : 'M1'
      biased.b[day] = day <= 15 ? 'M1' : 'B1'
      biased.c[day] = day <= 15 ? 'B2' : 'M2'
      biased.d[day] = day <= 15 ? 'M2' : 'B2'
    }
    // a/b は15×14手、c/d は15×15手。c/d の方が前後半に強く集中している。
    biased.a[30] = biased.b[30] = OFF.id
    const smaller = exchange(biased, 1, 16)
    const best = exchange(biased, 1, 16, 'c', 'd')
    const exact = scoreTotalExact(input, biased, profile)
    expect(scoreTotalExact(input, smaller, profile)).toBe(exact)
    expect(scoreTotalExact(input, best, profile)).toBe(exact)
    const result = finalizeDayTypeSwap(input, profile, candidate(input, biased, profile)).assignments
    expect(result).toEqual(best)
    for (const s of input.staff) expect(Object.values(result[s.id]).sort()).toEqual(Object.values(biased[s.id]).sort())
    for (let day = 1; day <= input.daysInMonth; day++) {
      expect(input.staff.map(s => result[s.id][day]).sort()).toEqual(input.staff.map(s => biased[s.id][day]).sort())
    }
  })
})
