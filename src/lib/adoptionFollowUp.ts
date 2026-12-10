export type AdoptionTask = 'cleanup' | 'backup'
type TaskResult = { ok: true } | { ok: false; error: string }

async function attempt(action: () => Promise<void>): Promise<TaskResult> {
  try {
    await action()
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** 確定済みの採択の後処理。片方の失敗がもう片方の実行を妨げないよう、結果を個別に返す。 */
export async function runAdoptionFollowUp(
  pending: { cleanupPending: boolean; backupPending: boolean },
  actions: Record<AdoptionTask, () => Promise<void>>,
  only?: AdoptionTask,
) {
  const [cleanup, backup] = await Promise.all([
    pending.cleanupPending && only !== 'backup' ? attempt(actions.cleanup) : undefined,
    pending.backupPending && only !== 'cleanup' ? attempt(actions.backup) : undefined,
  ])
  return { cleanup, backup }
}
