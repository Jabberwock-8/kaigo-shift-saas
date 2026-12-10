import { describe, expect, it } from 'vitest'
import { makeDaySwapRestGuard } from '../daySwapRest'
import type { AssignmentGrid, GenerateInput, PatternWithId } from '../types'
import { A, B, M, OFF, input, settings } from './fixtures'

const night: PatternWithId = { ...A, id: 'N', isNight: true, category: 'night', startTime: '16:00', endTime: '06:00' }
const later: PatternWithId = { ...M, id: 'later', startTime: '17:00', endTime: '22:00' }
const unknown: PatternWithId = { ...A, id: '明', category: 'afterNight', startTime: undefined, endTime: undefined }
const missing: PatternWithId = { ...A, id: '不明', startTime: undefined, endTime: undefined }
const partialNight: PatternWithId = { ...night, id: '終業のみ', startTime: undefined }
const startOnly: PatternWithId = { ...A, id: '始業のみ', startTime: '08:00', endTime: undefined }

function guard(row: AssignmentGrid[string], patch: Partial<GenerateInput> = {}) {
  return makeDaySwapRestGuard(input({
    shiftPatterns: [A, B, M, OFF, night, later, unknown, missing, partialNight, startOnly],
    settings: settings({ minRestHours: 11 }),
    ...patch,
  }), { s: row })
}

describe('日勤交換後の時刻が分かる勤務間の休息', () => {
  it('夜勤翌朝の終了を使い、ちょうど11時間は許可し、1時間に短くなれば拒否する', () => {
    const row = { 8: 'N', 9: 'later', 21: 'A' }
    const allows = guard(row)
    expect(allows('s', row)).toBe(true)
    expect(allows('s', { ...row, 9: 'A', 21: 'later' })).toBe(false)
  })

  it('既存の不足は同じ2勤務日で維持・改善できるが、悪化や別日への付け替えは不可', () => {
    const row = { 2: 'M', 3: 'B', 17: 'M', 18: 'M' } // 2–3日 10時間30分
    const allows = guard(row)
    expect(allows('s', row)).toBe(true)
    expect(allows('s', { ...row, 3: 'M' })).toBe(true)
    expect(allows('s', { ...row, 3: 'A' })).toBe(false)
    expect(allows('s', { ...row, 3: 'M', 18: 'B' })).toBe(false)
  })

  it('前月最終日の夜勤と当月1日を比較し、前月末未登録なら別月の時刻を補わない', () => {
    const row = { 1: 'later', 20: 'A' }
    const swapped = { 1: 'A', 20: 'later' }
    const check = guard(row, { prevTail: { s: { 0: 'N' } } })
    expect(check('s', row)).toBe(true)
    expect(check('s', swapped)).toBe(false)
    expect(guard(row)('s', swapped)).toBe(true)
  })

  it('休日や無時刻の明けを飛ばし、時刻が分かる前後の勤務を比較する', () => {
    const row = { 2: 'N', 3: '明', 4: 'off', 5: 'later' }
    const allows = guard(row, { settings: settings({ minRestHours: 54 }) })
    expect(allows('s', row)).toBe(true) // 3日06時から5日17時は59時間
    expect(allows('s', { ...row, 5: 'A' })).toBe(false) // 49時間
    expect(allows('s', { 2: 'N', 3: '明' })).toBe(true)
  })

  it('始業・終業が同時刻なら24時間勤務として翌日の終了を使う', () => {
    const row = { 5: 'fullDay', 6: 'late' }
    const allows = guard(row, { shiftPatterns: [
      A, { ...A, id: 'fullDay', startTime: '07:00', endTime: '07:00' },
      { ...later, id: 'late', startTime: '18:00' },
    ] })
    expect(allows('s', row)).toBe(true)
    expect(allows('s', { ...row, 6: 'A' })).toBe(false)
  })

  it('最低休息時間未設定時は追加判定を行わない', () => {
    const allows = guard({ 8: 'N', 9: 'later' }, { settings: settings({ minRestHours: null }) })
    expect(allows('s', { 8: 'N', 9: 'A' })).toBe(true)
  })

  it('最低時間ちょうどの端数分は許可し、1分だけ不足する交換を拒否する', () => {
    const row = { 10: 'evening', 11: 'morning' }
    const allows = guard(row, { shiftPatterns: [
      { ...B, id: 'evening', endTime: '21:10' },
      { ...A, id: 'morning', startTime: '08:10' },
      { ...A, id: 'early', startTime: '08:09' },
    ] })
    expect(allows('s', row)).toBe(true)
    expect(allows('s', { ...row, 11: 'early' })).toBe(false)
  })

  it('時刻のない通常勤務の後は始業を早めず、前は終業を遅らせない。休息を延ばす方向は許可', () => {
    const row = { 4: 'B', 5: '不明', 6: 'B' }
    const allows = guard(row)
    expect(allows('s', { ...row, 4: 'M' })).toBe(false)
    expect(allows('s', { ...row, 6: 'A' })).toBe(false)
    expect(allows('s', { ...row, 4: 'A', 6: 'M' })).toBe(true)
  })

  it('前月の夜勤に終業時刻しかなく終了日を確定できないときも、続く実勤務の始業を早めない', () => {
    const row = { 1: '明', 2: 'B', 20: 'A' }
    const allows = guard(row, { prevTail: { s: { 0: '終業のみ' } } })
    expect(allows('s', { ...row, 2: 'A', 20: 'B' })).toBe(false)
    expect(allows('s', { ...row, 2: 'M' })).toBe(true)
  })

  it('次の勤務に始業時刻だけあれば、確実に最低休息時間が残る終業時刻まで許可', () => {
    const row = { 9: 'A', 10: '始業のみ' }
    const allows = guard(row)
    expect(allows('s', { ...row, 9: 'B' })).toBe(true) // 17:30→翌08:00
    expect(allows('s', { ...row, 9: 'M' })).toBe(false) // 22:00→翌08:00
  })

  it('時刻不明の勤務から離れた交換では、その勤務に接する間隔が変わらなければ許可', () => {
    const row = { 1: '不明', 2: 'B', 10: 'A', 20: 'M' }
    const allows = guard(row)
    expect(allows('s', { ...row, 10: 'M', 20: 'A' })).toBe(true)
  })
})
