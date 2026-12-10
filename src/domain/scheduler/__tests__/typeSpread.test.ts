import { describe, expect, it } from 'vitest'
import { scoreGrid, scoreTotalExact } from '../score'
import { checkMonth } from '../check'
import { isDayWorkPattern, makeCheckInput } from '../gridUtils'
import { hillClimb } from '../hillClimb'
import { createSeededRandom } from '../random'
import type { AssignmentGrid, GenerateInput } from '../types'
import { B, M, OFF, input as makeInput, rule, staff } from './fixtures'
import { BENCH_FACILITIES } from './fixtures/facilities'

// §34 勤務の種類の偏り（2026-12-09）

function withFlag(input: GenerateInput, on: boolean): GenerateInput {
  return { ...input, config: { ...input.config, engine: { ...input.config.engine, typeSpreadByWindow: on } } }
}

describe('scoreTotalExact（探索で比べる、丸めない総合点）', () => {
  it('表示用の総合点（整数に丸めたもの）と1点未満の差', () => {
    const input = BENCH_FACILITIES[0].build()
    const profile = input.config.profiles[0]
    const pids = input.shiftPatterns.map((p) => p.id)
    for (let seed = 1; seed <= 5; seed++) {
      const rnd = createSeededRandom(seed)
      const grid: AssignmentGrid = {}
      for (const s of input.staff) {
        grid[s.id] = {}
        for (let d = 1; d <= input.daysInMonth; d++) grid[s.id][String(d)] = pids[Math.floor(rnd() * pids.length)]
      }
      expect(Math.abs(scoreTotalExact(input, grid, profile) - scoreGrid(input, grid, profile).total)).toBeLessThan(1)
    }
  })
})

describe('採点のばらつき（種類を月の3つの時期で見る）', () => {
  it('同じ回数でも、前半と後半に固まった並びは、散らばった並びより点が低い', () => {
    const base = withFlag(BENCH_FACILITIES[0].build(), true)
    const [x, y] = base.shiftPatterns.filter((p) => isDayWorkPattern(p)).map((p) => p.id)
    const s = base.staff[0]
    const input = { ...base, staff: [s] }
    const profile = input.config.profiles[0]
    const days = [1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31]
    const clustered: AssignmentGrid = { [s.id]: {} }
    const spread: AssignmentGrid = { [s.id]: {} }
    days.forEach((d, i) => {
      clustered[s.id][String(d)] = i < 8 ? x : y
      spread[s.id][String(d)] = i % 2 === 0 ? x : y
    })
    expect(scoreGrid(input, spread, profile).spread).toBeGreaterThan(scoreGrid(input, clustered, profile).spread)
  })
})

describe('2人・2日の交換で勤務の種類の前後半差を比べる', () => {
  function swapFixture() {
    const input = makeInput({
      staff: [staff('a'), staff('b')],
      shiftPatterns: [OFF, { ...B, id: 'B1' }, { ...M, id: 'M1' }],
    })
    const biased: AssignmentGrid = { a: {}, b: {} }
    const b1Days = [2, 7, 11, 13, 22, 27]
    const m1Days = [3, 8, 16, 18, 23, 28]
    for (let d = 1; d <= input.daysInMonth; d++) {
      biased.a[d] = b1Days.includes(d) ? 'B1' : m1Days.includes(d) ? 'M1' : OFF.id
      biased.b[d] = b1Days.includes(d) ? 'M1' : m1Days.includes(d) ? 'B1' : OFF.id
    }
    // どちらも旬別は 2/2/2。13日と18日を交換した後だけ、2人とも両方の種類が前後半 3/3 になる。
    const balanced: AssignmentGrid = {
      a: { ...biased.a, 13: 'M1', 18: 'B1' },
      b: { ...biased.b, 13: 'B1', 18: 'M1' },
    }
    return { input, profile: input.config.profiles[0], biased, balanced }
  }

  function trySwap(grid: AssignmentGrid, input: GenerateInput, day1 = 13, day2 = 18) {
    // 2日と種類交換、職員aと唯一の相手bを選び、この1手だけを評価する。
    const draws = [(day1 - 0.5) / input.daysInMonth, 0.7, 0, (day2 - 0.5) / input.daysInMonth, 0]
    let draw = 0
    let tick = 0
    hillClimb(grid, { ...input, random: () => draws[draw++], now: () => tick++ }, input.config.profiles[0], 2)
    expect(draw).toBe(draws.length)
  }

  it.each([[13, 18], [18, 13]])('必須違反0・精密総合点が同じなら、4/2から3/3に改善する交換を採る（%i日、%i日）', (day1, day2) => {
    const { input, profile, biased, balanced } = swapFixture()
    const firstHalfCounts = (grid: AssignmentGrid) => ['a', 'b'].map((id) =>
      ['B1', 'M1'].map((pattern) => Object.entries(grid[id]).filter(([day, value]) => Number(day) <= 15 && value === pattern).length),
    )
    expect(firstHalfCounts(biased)).toEqual([[4, 2], [2, 4]])
    expect(firstHalfCounts(balanced)).toEqual([[3, 3], [3, 3]])
    expect(checkMonth(makeCheckInput(biased, input)).hardCount).toBe(0)
    expect(checkMonth(makeCheckInput(balanced, input)).hardCount).toBe(0)
    expect(scoreTotalExact(input, biased, profile)).toBe(scoreTotalExact(input, balanced, profile))
    trySwap(biased, input, day1, day2)
    expect(biased).toEqual(balanced)
  })

  it('同点で3/3から4/2に悪化する逆方向の交換は戻す', () => {
    const { input, balanced } = swapFixture()
    const grid = structuredClone(balanced)
    trySwap(grid, input)
    expect(grid).toEqual(balanced)
  })

  it.each([
    { days: 30, month: '2026-09', accept: false },
    { days: 31, month: '2026-10', accept: true },
  ])('$days日月で、2人の偏差二乗和が厳密に減る場合だけ同点の交換を採る', ({ days, month, accept }) => {
    const { input, profile, biased: before, balanced: after } = swapFixture()
    input.yearMonth = month
    input.daysInMonth = days
    for (const grid of [before, after]) {
      grid.a[1] = grid.a[30] = 'B1'
      grid.b[11] = 'B1'
      grid.b[16] = 'M1'
      if (days === 31) {
        grid.a[31] = grid.b[31] = OFF.id
      }
    }
    // 前半回数（月回数）は、a: B1 5→4 (8), M1 2→3 (6)、b: B1 3→4 (6), M1 3→2 (6)。
    // 30日月はaの改善とbの悪化が相殺（2→2）。31日月は期待回数が月回数×15/31となり、合計は2/31小さくなる。
    expect(scoreTotalExact(input, before, profile)).toBe(scoreTotalExact(input, after, profile))
    const grid = structuredClone(before)
    trySwap(grid, input)
    expect(grid).toEqual(accept ? after : before)
  })

  it('同じ前半内で種類を入れ替えても、同点なら元の表を保つ', () => {
    const { input, biased } = swapFixture()
    const grid = structuredClone(biased)
    trySwap(grid, input, 2, 3)
    expect(grid).toEqual(biased)
  })

  it.each(['soft', 'hard'] as const)('前後半差が改善しても13日の職員指定ルール（%s）を悪化させる交換は戻す', (kind) => {
    const { input, profile, biased, balanced } = swapFixture()
    input.rules = [rule({
      kind, days: { type: 'dates', values: [input.yearMonth + '-13'] },
      target: { type: 'staff', value: 'a' }, cond: { type: 'preferShift', value: 'B1' },
    })]
    if (kind === 'soft') {
      expect(scoreTotalExact(input, balanced, profile)).toBeLessThan(scoreTotalExact(input, biased, profile))
    } else {
      expect(checkMonth(makeCheckInput(balanced, input)).hardCount).toBeGreaterThan(checkMonth(makeCheckInput(biased, input)).hardCount)
    }
    const grid = structuredClone(biased)
    trySwap(grid, input)
    expect(grid).toEqual(biased)
  })
})
