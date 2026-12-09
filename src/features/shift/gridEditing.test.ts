import { describe, expect, it } from 'vitest'
import {
  fillTarget,
  inRect,
  parseClipboardText,
  planClear,
  planFill,
  planPaste,
  rectOf,
  rectToText,
  skippedText,
  type EditContext,
} from './gridEditing'
import { planCellChanges } from '../../lib/firestore'

// §32 マスの選択・コピー・貼り付け・フィルハンドル・消す・元に戻す
const P = { A2: 'pA2', B1: 'pB1', N1: 'pN1' } as Record<string, string>
const codeOf = (id: string) => Object.keys(P).find((k) => P[k] === id) ?? '?'
const idOf = (code: string) => P[code]

function ctx(patch: Partial<EditContext> = {}): EditContext {
  return {
    rowIds: ['s1', 's2', 's3'],
    colDays: [1, 2, 3, 4, 5],
    assignments: { s1: { '1': 'pA2', '2': 'pB1' }, s2: {}, s3: { '3': 'pN1' } },
    locks: {},
    hasWish: () => false,
    canUse: () => true,
    ...patch,
  }
}

describe('範囲', () => {
  it('rectOf は上下左右をそろえ、inRect は範囲の中か', () => {
    expect(rectOf({ r: 2, c: 3 }, { r: 0, c: 1 })).toEqual({ r0: 0, c0: 1, r1: 2, c1: 3 })
    expect(inRect({ r0: 0, c0: 0, r1: 1, c1: 1 }, 1, 1)).toBe(true)
    expect(inRect(null, 0, 0)).toBe(false)
  })
})

describe('コピー（rectToText）と読み取り（parseClipboardText）', () => {
  it('Excel と同じタブ区切り・改行。空のマスは空文字', () => {
    const text = rectToText({ r0: 0, c0: 0, r1: 1, c1: 2 }, ctx(), codeOf)
    expect(text).toBe('A2\tB1\t\n\t\t')
    expect(parseClipboardText(text + '\r\n')).toEqual([
      ['A2', 'B1', ''],
      ['', '', ''],
    ])
  })
})

describe('planPaste', () => {
  it('左上から入れ、空・知らない記号は飛ばし、表の外は捨てる', () => {
    const plan = planPaste([['A2', 'ZZ', ''], ['B1', 'N1', 'B1']], { r0: 2, c0: 3, r1: 2, c1: 3 }, ctx(), idOf)
    expect(plan.cells).toEqual([
      { staffId: 's3', day: 4, value: 'pA2' },
    ])
    expect(plan.skipped.unknown).toBe(1)
  })

  it('1マスをコピーして範囲に貼ると、範囲全体に入る', () => {
    const plan = planPaste([['N1']], { r0: 0, c0: 3, r1: 1, c1: 4 }, ctx(), idOf)
    expect(plan.cells.map((c) => `${c.staffId}-${c.day}`)).toEqual(['s1-4', 's1-5', 's2-4', 's2-5'])
  })

  it('ロック・希望のある日・選べない勤務は飛ばして数える', () => {
    const plan = planPaste(
      [['A2', 'A2', 'A2']],
      { r0: 1, c0: 0, r1: 1, c1: 0 },
      ctx({
        locks: { s2: { '1': true } },
        hasWish: (s, d) => s === 's2' && d === 2,
      }),
      idOf,
    )
    expect(plan.cells).toEqual([{ staffId: 's2', day: 3, value: 'pA2' }])
    expect(plan.skipped).toEqual({ locked: 1, wish: 1, notAllowed: 0, unknown: 0 })
    const notAllowed = planPaste([['A2']], { r0: 1, c0: 0, r1: 1, c1: 0 }, ctx({ canUse: () => false }), idOf)
    expect(notAllowed.skipped.notAllowed).toBe(1)
  })
})

describe('planFill / fillTarget', () => {
  it('横に引くと、選んだ並びを繰り返す（空のマスは飛ばす）', () => {
    // s1 の 1〜2 日（A2, B1）を 5 日まで
    const source = { r0: 0, c0: 0, r1: 0, c1: 1 }
    const target = fillTarget(source, { r: 0, c: 4 })
    expect(target).toEqual({ r0: 0, c0: 0, r1: 0, c1: 4 })
    const plan = planFill(source, target, ctx())
    expect(plan.cells).toEqual([
      { staffId: 's1', day: 3, value: 'pA2' },
      { staffId: 's1', day: 4, value: 'pB1' },
      { staffId: 's1', day: 5, value: 'pA2' },
    ])
  })

  it('縦に引くと、同じ日のほかの職員に入る。遠い方の向きに広げる', () => {
    const source = { r0: 0, c0: 0, r1: 0, c1: 0 }
    expect(fillTarget(source, { r: 2, c: 1 })).toEqual({ r0: 0, c0: 0, r1: 2, c1: 0 })
    const plan = planFill(source, fillTarget(source, { r: 2, c: 0 }), ctx())
    expect(plan.cells).toEqual([
      { staffId: 's2', day: 1, value: 'pA2' },
      { staffId: 's3', day: 1, value: 'pA2' },
    ])
  })
})

describe('planClear', () => {
  it('入っているマスだけ消す。ロックは飛ばす', () => {
    const plan = planClear({ r0: 0, c0: 0, r1: 2, c1: 2 }, ctx({ locks: { s3: { '3': true } } }))
    expect(plan.cells).toEqual([
      { staffId: 's1', day: 1, value: null },
      { staffId: 's1', day: 2, value: null },
    ])
    expect(plan.skipped.locked).toBe(1)
  })
})

describe('planCellChanges（書く直前の最新の勤務表で決める）', () => {
  const current = { assignments: { s1: { '1': 'pA2', '2': 'pB1' } }, locks: { s1: { '2': true } } }
  it('ロック・値が同じマスは書かず、前後の値を返す', () => {
    expect(
      planCellChanges(
        [
          { staffId: 's1', day: 1, value: 'pN1' },
          { staffId: 's1', day: 2, value: 'pN1' },
          { staffId: 's1', day: 3, value: null },
          { staffId: 's2', day: 1, value: 'pA2' },
        ],
        current,
      ),
    ).toEqual([
      { staffId: 's1', day: 1, before: 'pA2', after: 'pN1' },
      { staffId: 's2', day: 1, before: null, after: 'pA2' },
    ])
  })
  it('元に戻すときは、今の値が自分の入れた値のままのマスだけ戻す（§0.5 の 9）', () => {
    expect(
      planCellChanges(
        [
          { staffId: 's1', day: 1, value: null, expect: 'pA2' },
          { staffId: 's2', day: 1, value: 'pB1', expect: 'pN1' },
        ],
        current,
      ),
    ).toEqual([{ staffId: 's1', day: 1, before: 'pA2', after: null }])
  })
  it('勤務表が無い月でも動く', () => {
    expect(planCellChanges([{ staffId: 's1', day: 1, value: 'pA2' }], null)).toEqual([
      { staffId: 's1', day: 1, before: null, after: 'pA2' },
    ])
  })
})

describe('skippedText', () => {
  it('飛ばしたマスの案内', () => {
    expect(skippedText({ locked: 2, wish: 1, notAllowed: 0, unknown: 0 })).toBe('ロック 2・希望のある日 1')
    expect(skippedText({ locked: 0, wish: 0, notAllowed: 0, unknown: 0 })).toBe('')
  })
})
