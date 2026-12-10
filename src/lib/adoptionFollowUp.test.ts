import { describe, expect, it, vi } from 'vitest'
import { runAdoptionFollowUp, type AdoptionTask } from './adoptionFollowUp'
import { backupFileName } from './autoBackup'

describe('採択済み勤務表の後処理', () => {
  it('同じ施設・対象月の再試行が同時でも保存先ファイルを区別できる', () => {
    const now = new Date(2026, 11, 10, 12, 0)
    expect(backupFileName('架空施設', '2026-12', now)).not.toBe(backupFileName('架空施設', '2026-12', now))
  })
  it.each(['cleanup', 'backup'] as const)('%s が失敗しても、もう一方を完了し、失敗した処理だけを再実行する', async (failed) => {
    const pending = { cleanupPending: true, backupPending: true }
    const actions = {
      cleanup: vi.fn(async () => { pending.cleanupPending = false }),
      backup: vi.fn(async () => { pending.backupPending = false }),
    }
    const succeeded: AdoptionTask = failed === 'cleanup' ? 'backup' : 'cleanup'
    actions[failed].mockRejectedValueOnce(new Error('通信エラー'))

    const first = await runAdoptionFollowUp(pending, actions)
    expect(first[failed]).toEqual({ ok: false, error: '通信エラー' })
    expect(first[succeeded]).toEqual({ ok: true })
    const retry = await runAdoptionFollowUp({ ...pending }, actions, failed)
    expect(retry[failed]).toEqual({ ok: true })
    expect(retry[succeeded]).toBeUndefined()
    expect(pending).toEqual({ cleanupPending: false, backupPending: false })
    expect(actions[failed]).toHaveBeenCalledTimes(2)
    expect(actions[succeeded]).toHaveBeenCalledTimes(1)
  })

  it('両方失敗した場合も、指定した未完了処理だけ再試行する', async () => {
    const pending = { cleanupPending: true, backupPending: true }
    const actions = {
      cleanup: vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('候補整理失敗')).mockResolvedValue(undefined),
      backup: vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('書き出し失敗')),
    }
    const result = await runAdoptionFollowUp(pending, actions)
    expect(result.cleanup?.ok).toBe(false)
    expect(result.backup?.ok).toBe(false)
    const retry = await runAdoptionFollowUp(pending, actions, 'cleanup')
    expect(retry.cleanup?.ok).toBe(true)
    expect(actions.backup).toHaveBeenCalledTimes(1)
  })
})
