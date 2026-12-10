import { expect } from 'vitest'
import { hillClimb } from '../../hillClimb'
import type { AssignmentGrid, GenerateInput } from '../../types'
import { B, M, OFF, input as makeInput, staff } from '../fixtures'

export function swapFixture(b1 = 'B1', m1 = 'M1') {
  const input = makeInput({
    staff: [staff('a', { name: '職員あお' }), staff('b', { name: '職員みどり' })],
    shiftPatterns: [OFF, { ...B, id: b1, code: 'B1' }, { ...M, id: m1, code: 'M1' }],
  })
  const biased: AssignmentGrid = { a: {}, b: {} }
  const b1Days = [2, 7, 11, 13, 22, 27]
  const m1Days = [3, 8, 16, 18, 23, 28]
  for (let d = 1; d <= input.daysInMonth; d++) {
    biased.a[d] = b1Days.includes(d) ? b1 : m1Days.includes(d) ? m1 : OFF.id
    biased.b[d] = b1Days.includes(d) ? m1 : m1Days.includes(d) ? b1 : OFF.id
  }
  // 各旬はどちらも2回ずつ。13日と18日を交換すると、両職員・両種類が前後半3回ずつになる。
  const balanced: AssignmentGrid = {
    a: { ...biased.a, 13: m1, 18: b1 },
    b: { ...biased.b, 13: b1, 18: m1 },
  }
  return { input, profile: input.config.profiles[0], biased, balanced }
}

export function trySwap(grid: AssignmentGrid, input: GenerateInput, day1 = 13, day2 = 18) {
  // 2日と種類交換、職員aと唯一の相手bを選び、この1手だけを評価する。
  const draws = [(day1 - 0.5) / input.daysInMonth, 0.7, 0, (day2 - 0.5) / input.daysInMonth, 0]
  let draw = 0
  let tick = 0
  hillClimb(grid, { ...input, random: () => draws[draw++], now: () => tick++ }, input.config.profiles[0], 2)
  expect(draw).toBe(draws.length)
}
