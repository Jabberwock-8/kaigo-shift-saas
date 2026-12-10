import { describe, expect, it } from 'vitest'
import type { PatternWithId } from '../../domain/scheduler/types'
import { buildCandidateHalfCounts } from './candidateHalfCounts'

const staff = [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }]
function pattern(id: string, patch: Partial<PatternWithId> = {}): PatternWithId {
  return { id, code: id, label: id, isWork: true, isNight: false, category: 'day', ...patch }
}
const patterns = [
  pattern('B1', { label: '早番' }), pattern('M1'),
  pattern('N1', { isNight: true, category: 'night' }),
  pattern('明出', { category: 'afterNight' }), pattern('明休', { category: 'afterNight', isWork: false }),
  pattern('公休', { category: 'off', isWork: false }), pattern('有給', { category: 'paidLeave', isWork: false }),
  pattern('記録のみ', { category: 'individual', isWork: false }),
]

describe('候補の主勤務の前後半回数', () => {
  it('15日までと16日以降で実回数を分け、職員・勤務記号をマスター順に並べ、片側の0を残す', () => {
    const rows = buildCandidateHalfCounts({
      b: { 1: 'M1', 2: 'B1' },
      a: { 2: 'M1', 14: 'B1', 15: 'B1', 16: 'M1', 17: 'M1', 31: 'M1' },
    }, staff, patterns, 31)
    expect(rows.map((r) => [r.staffName, r.patternCode, r.first, r.second])).toEqual([
      ['甲', 'B1', 2, 0], ['甲', 'M1', 1, 3], ['乙', 'B1', 1, 0], ['乙', 'M1', 1, 0],
    ])
    expect(rows[0]).toMatchObject({ group: 'day', patternLabel: '早番' })
  })

  it.each([28, 29, 30, 31])('%i日月では月末当日まで数える', (daysInMonth) => {
    const rows = buildCandidateHalfCounts({ a: {
      0: 'B1', 15: 'M1', 16: 'B1', [daysInMonth]: 'B1', [daysInMonth + 1]: 'B1',
    } }, staff, patterns, daysInMonth)
    expect(rows.map(({ patternCode, first, second }) => [patternCode, first, second])).toEqual([
      ['B1', 0, 2], ['M1', 1, 0],
    ])
  })

  it('月の回数が少ない夜勤の0対3、日中の勤務の2対6も実数で返す', () => {
    const rows = buildCandidateHalfCounts({ a: {
      1: 'M1', 15: 'M1', 16: 'M1', 17: 'M1', 18: 'M1', 19: 'M1', 20: 'M1', 21: 'M1',
      22: 'N1', 26: 'N1', 30: 'N1',
    } }, staff, patterns, 31)
    expect(rows.map((r) => [r.patternCode, r.first, r.second])).toEqual([['M1', 2, 6], ['N1', 0, 3]])
  })

  it('夜勤は日中と分けて初日で数え、勤務扱いの明出も公休・有給・非勤務とともに除く', () => {
    const rows = buildCandidateHalfCounts({ a: {
      14: 'M1', 15: 'N1', 16: '明出', 17: '公休', 21: 'N1', 22: '明休', 23: '有給', 24: '記録のみ',
    } }, staff, patterns, 30)
    expect(rows.map((r) => [r.group, r.patternCode, r.first, r.second])).toEqual([
      ['day', 'M1', 1, 0], ['night', 'N1', 1, 1],
    ])
  })

  it('旧候補の未登録ID・既存職員・区分未設定の旧勤務を実数で残し、空欄を除く', () => {
    const rows = buildCandidateHalfCounts({
      gone: { 15: '廃止', 16: 'B1', 18: '廃止', 19: '廃止' },
      a: { 1: '', 2: '個別', 28: '不詳' },
      b: { 1: '公休' },
    }, staff, [...patterns, pattern('個別', { category: undefined })], 28)
    expect(rows).toHaveLength(4)
    expect(rows.map((r) => [r.staffId, r.patternId, r.group, r.first, r.second])).toEqual([
      ['a', '個別', 'day', 1, 0], ['a', '不詳', 'unknown', 0, 1],
      ['gone', 'B1', 'day', 0, 1], ['gone', '廃止', 'unknown', 1, 2],
    ])
    expect(rows[3].staffName).toContain('gone')
    expect(rows[3]).toMatchObject({ patternCode: '廃止', patternLabel: 'マスター未登録' })
  })

  it('候補が空または非勤務のみなら表示する組は0件', () => {
    expect(buildCandidateHalfCounts({}, staff, patterns, 31)).toEqual([])
    expect(buildCandidateHalfCounts({ a: { 2: '公休', 5: '有給' } }, staff, patterns, 31)).toEqual([])
  })
})
