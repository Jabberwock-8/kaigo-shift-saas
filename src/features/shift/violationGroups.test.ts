import { describe, expect, it } from 'vitest'
import { groupViolations } from './violationGroups'
import type { ViolationItem } from '../../domain/scheduler/types'

// §33 違反の一覧のまとめ方
const items: ViolationItem[] = [
  { kind: 'soft', text: 'b 3日 休息', staffId: 'b', day: 3 },
  { kind: 'hard', text: '5日: 人数', day: 5 },
  { kind: 'hard', text: 'a 日数不足', staffId: 'a' },
  { kind: 'hard', text: 'b 2日 明', staffId: 'b', day: 2 },
]
const staff = [
  { id: 'a', name: 'A' },
  { id: 'b', name: 'B' },
]

describe('groupViolations', () => {
  it('職員別: 職員の順、必須が先、職員の無い違反は最後', () => {
    const g = groupViolations(items, 'staff', staff)
    expect(g.map((x) => x.title)).toEqual(['A', 'B', '日ごとの条件'])
    expect(g[1].items.map((x) => x.text)).toEqual(['b 2日 明', 'b 3日 休息'])
  })
  it('日別: 日の順、日の無い違反は「月全体」', () => {
    const g = groupViolations(items, 'day', staff)
    expect(g.map((x) => x.title)).toEqual(['2日', '3日', '5日', '月全体'])
    expect(g[3].items[0].text).toBe('a 日数不足')
  })
})
