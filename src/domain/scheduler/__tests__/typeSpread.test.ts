import { describe, expect, it } from 'vitest'
import { scoreGrid, scoreTotalExact } from '../score'
import { isDayWorkPattern } from '../gridUtils'
import { createSeededRandom } from '../random'
import type { AssignmentGrid, GenerateInput } from '../types'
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
