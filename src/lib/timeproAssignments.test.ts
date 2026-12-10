import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchTimeproAssignments } from './firestore'

const reads = vi.hoisted(() => ({ getDoc: vi.fn(), getDocFromServer: vi.fn() }))
vi.mock('./firebase', () => ({ db: {} }))
vi.mock('firebase/firestore', async (original) => ({
  ...await original<typeof import('firebase/firestore')>(),
  doc: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
  ...reads,
}))

beforeEach(() => { vi.resetAllMocks() })

describe('TimeProに渡す保存済み勤務表', () => {
  it('採択済みなら、施設と月ごとのサーバー文書から手直し後の主勤務だけを返す', async () => {
    const schedules = new Map([
      ['facilities/east/schedules/2026-12', '早'],
      ['facilities/west/schedules/2026-12', '遅'],
      ['facilities/east/schedules/2027-01', '夜'],
    ])
    reads.getDocFromServer.mockImplementation(async ({ path }: { path: string }) => ({
      metadata: { hasPendingWrites: false },
      data: () => ({
        generationMeta: { source: 'auto', candidateId: null },
        revision: 8,
        assignments: { a: { 1: schedules.get(path) } },
        secondaryAssignments: { a: { 1: '兼務' } },
      }),
    }))
    await expect(fetchTimeproAssignments('east', '2026-12')).resolves.toEqual({ a: { 1: '早' } })
    await expect(fetchTimeproAssignments('west', '2026-12')).resolves.toEqual({ a: { 1: '遅' } })
    await expect(fetchTimeproAssignments('east', '2027-01')).resolves.toEqual({ a: { 1: '夜' } })
    expect(reads.getDoc).not.toHaveBeenCalled()
  })

  it('未確定の書き込みが残る文書を出力対象にしない', async () => {
    reads.getDocFromServer.mockResolvedValue({
      metadata: { hasPendingWrites: true },
      data: () => ({ generationMeta: { source: 'auto' }, assignments: { a: { 1: '手入力直後' } } }),
    })
    await expect(fetchTimeproAssignments('east', '2026-12')).rejects.toThrow('勤務表を保存中')
    expect(reads.getDoc).not.toHaveBeenCalled()
  })

  it.each([
    { label: '文書なし', schedule: undefined },
    { label: '手入力のみの旧勤務表', schedule: { assignments: { a: { 1: '早' } } } },
    { label: '手入力と記録された勤務表', schedule: { generationMeta: { source: 'manual' }, assignments: { a: { 1: '早' } } } },
  ])('採択記録がない場合は開かない（$label）', async ({ schedule }) => {
    reads.getDocFromServer.mockResolvedValue({ metadata: { hasPendingWrites: false }, data: () => schedule })
    await expect(fetchTimeproAssignments('east', '2026-12')).rejects.toThrow('採択記録')
    expect(reads.getDoc).not.toHaveBeenCalled()
  })

  it('サーバー取得に失敗した場合は元のエラーを伝え、通常読みに切り替えない', async () => {
    const unavailable = new Error('サーバーに接続できません')
    reads.getDocFromServer.mockRejectedValue(unavailable)
    await expect(fetchTimeproAssignments('east', '2026-12')).rejects.toBe(unavailable)
    expect(reads.getDoc).not.toHaveBeenCalled()
  })
})
