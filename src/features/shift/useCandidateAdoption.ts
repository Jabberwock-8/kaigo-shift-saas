import { useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { Candidate } from '../../domain/scheduler/types'
import type { PendingAdoption, Schedule } from '../../types/models'
import { prepareBackupFolder, saveFacilityBackup } from '../../lib/autoBackup'
import { runAdoptionFollowUp, type AdoptionTask } from '../../lib/adoptionFollowUp'
import {
  adoptCandidate, AdoptionWishesChangedError, cleanupAdoptionCandidates, fetchCurrentGenerationConfig,
  fetchSchedule, markAdoptionBackupDone, reviewAdoptionWishes, ScheduleChangedError, ScheduleLockedError,
} from '../../lib/firestore'

type SavedCandidate = Candidate & { id: string }
type Messages = Partial<Record<AdoptionTask, string>>
type Change<T> = Dispatch<SetStateAction<T>>
interface Props {
  page: object
  isCurrent: () => boolean
  facilityId: string | null
  facilityName: string
  yearMonth: string
  days: number
  uid?: string
  isAdmin: boolean
  canEditMonth: boolean
  tempUnlocked: boolean
  generatingRef: RefObject<boolean>
  candidates: SavedCandidate[] | null
  staffAll: { id: string; name: string }[]
  schedule: Schedule | null
  setSchedule: Change<Schedule | null>
  setGenError: Change<string | null>
  setGenNotice: Change<string | null>
  onCommitted: (candidateIds: string[]) => void
  reload: (afterAdoption?: PendingAdoption) => Promise<void>
}

const errorText = (e: unknown) => e instanceof Error ? e.message : String(e)

export function useCandidateAdoption({
  page, isCurrent, facilityId, facilityName, yearMonth, days, uid, isAdmin, canEditMonth, tempUnlocked,
  generatingRef, candidates, staffAll, schedule, setSchedule, setGenError, setGenNotice, onCommitted, reload,
}: Props) {
  const adoptingRef = useRef(false)
  const [adoptingId, setAdoptingId] = useState<string | null>(null)
  const running = useRef(new Set<string>())
  const [runningIds, setRunningIds] = useState<string[]>([])
  const [stepErrors, setStepErrors] = useState<Record<string, Messages>>({})
  const [backupMsg, setBackupMsg] = useState<string | null>(null)
  const receipts = useRef(new Set<string>())
  const pendingAdoptions = isAdmin ? Object.values(schedule?.pendingAdoptions ?? {}) : []

  const [displayedPage, setDisplayedPage] = useState(page)
  // 施設・月・権限が変わった描画では、前の画面の結果を子コンポーネントに渡さない。
  if (displayedPage !== page) {
    setDisplayedPage(page)
    setRunningIds([])
    setAdoptingId(null)
    setStepErrors({})
    setBackupMsg(null)
  }
  useLayoutEffect(() => {
    adoptingRef.current = false
    running.current = new Set()
  }, [page])

  // 保存が済んで完了記録だけ失敗した場合、同じブラウザでは再試行で二度書き出さない。
  function backupReceipt(key: string, action: 'read' | 'save' | 'clear') {
    if (action === 'save') receipts.current.add(key)
    if (action === 'clear') receipts.current.delete(key)
    try {
      if (action === 'read') return receipts.current.has(key) || localStorage.getItem(key) === '1'
      if (action === 'save') localStorage.setItem(key, '1')
      if (action === 'clear') localStorage.removeItem(key)
    } catch { /* ブラウザの保存が無効なら、この画面内の控えを使う。 */ }
    return receipts.current.has(key)
  }

  function updatePending(id: string, entry: PendingAdoption | undefined) {
    setSchedule((prev) => {
      if (!prev?.pendingAdoptions?.[id]) return prev
      const pendingAdoptions = { ...prev.pendingAdoptions }
      if (entry) pendingAdoptions[id] = entry
      else delete pendingAdoptions[id]
      return { ...prev, pendingAdoptions }
    })
  }

  async function finishAdoption(entry: PendingAdoption, folder: Promise<boolean>, only?: AdoptionTask) {
    if (!facilityId || !uid || !isAdmin) return
    const id = entry.candidateId
    const busy = running.current
    if (busy.has(id)) return
    busy.add(id)
    if (isCurrent()) setRunningIds([...busy])
    try {
      // 別の管理者・タブで既に済んだ後処理を、古い再試行ボタンからもう一度始めない。
      const pending = only ? (await fetchSchedule(facilityId, yearMonth))?.pendingAdoptions?.[id] : entry
      if (!pending) {
        if (isCurrent()) updatePending(id, undefined)
        return
      }
      const receipt = `shiftMaker.adoptionBackup.${uid}.${facilityId}.${yearMonth}.${id}`
      const results = await runAdoptionFollowUp(pending, {
        cleanup: () => cleanupAdoptionCandidates(facilityId, yearMonth, id),
        backup: async () => {
          if (!backupReceipt(receipt, 'read')) {
            const saved = await saveFacilityBackup(facilityId, facilityName, yearMonth, await folder)
            backupReceipt(receipt, 'save')
            if (isCurrent()) {
              setBackupMsg(saved.savedTo === 'ダウンロードフォルダ'
                ? `バックアップのダウンロードを開始しました（${saved.fileName}）`
                : `バックアップを${saved.savedTo}に保存しました（${saved.fileName}）`)
            }
          }
          try {
            await markAdoptionBackupDone(facilityId, yearMonth, id)
          } catch (e) {
            throw new Error(`バックアップの書き出し後、完了を記録できませんでした。再試行で完了を記録します。（${errorText(e)}）`)
          }
          backupReceipt(receipt, 'clear')
        },
      }, only)
      if (!isCurrent()) return
      const next = {
        ...pending,
        cleanupPending: pending.cleanupPending && !results.cleanup?.ok,
        backupPending: pending.backupPending && !results.backup?.ok,
      }
      updatePending(id, next.cleanupPending || next.backupPending ? next : undefined)
      setStepErrors((prev) => {
        const errors = { ...prev[id] }
        for (const step of ['cleanup', 'backup'] as const) {
          const result = results[step]
          if (result?.ok) delete errors[step]
          else if (result) errors[step] = result.error
        }
        return { ...prev, [id]: errors }
      })
    } catch (e) {
      if (isCurrent() && only) setStepErrors((prev) => ({ ...prev, [id]: { ...prev[id], [only]: errorText(e) } }))
    } finally {
      busy.delete(id)
      if (isCurrent()) setRunningIds([...busy])
    }
  }

  function retryAdoptionStep(entry: PendingAdoption, step: AdoptionTask) {
    if (!isAdmin || !isCurrent() || running.current.has(entry.candidateId)) return
    // フォルダの許可はボタン操作の中で求める。候補整理だけならアクセスしない。
    const folder = step === 'backup' ? prepareBackupFolder().catch(() => false) : Promise.resolve(false)
    return finishAdoption(entry, folder, step)
  }

  async function handleAdopt(candidate: SavedCandidate) {
    if (!facilityId || !uid || !canEditMonth || !isCurrent() || generatingRef.current || adoptingRef.current) return
    if (!candidates?.some((c) => c.id === candidate.id)) return
    if (pendingAdoptions.some((p) => p.candidateIds.includes(candidate.id))) return
    adoptingRef.current = true
    setAdoptingId(candidate.id)
    setGenError(null)
    setGenNotice(null)
    setBackupMsg(null)
    const candidateIds = candidates.map((c) => c.id)
    const names = (list: { staffId: string; day: number }[]) =>
      list.map((w) => `${staffAll.find((s) => s.id === w.staffId)?.name ?? w.staffId}　${Number(yearMonth.slice(-2))}月${w.day}日`).join('、')
    const wishTitle = candidate.generationWishes ? '案を作った後に増えた希望休' : '現在有効な希望休（この案には生成時の控えがありません）'
    try {
      if (candidate.hardCount > 0 && !confirm(`この案には必須条件の違反が${candidate.hardCount}件あります。採択しますか？`)) return
      const folder = prepareBackupFolder().catch(() => false)
      const config = await fetchCurrentGenerationConfig(facilityId)
      for (const force of [false, true]) {
        if (!isCurrent()) return
        const review = await reviewAdoptionWishes(facilityId, yearMonth, candidate)
        if (!isCurrent()) return
        if (review.conflicts.length) {
          setGenError(`${wishTitle}の日に勤務が入っているか、勤務の種類を確認できません。勤務表と勤務パターンを確認して、案を作り直してください。対象：${names(review.conflicts)}。`)
          return
        }
        if (force && !confirm('案を作ったあとに、この月の勤務表が変更されています。採択するとその変更が上書きされます。続けますか？　変更を活かす場合はキャンセルして案を作り直してください。')) return
        if (review.added.length && !confirm(`${wishTitle}：${names(review.added)}。この案ではいずれも勤務がありません。採択を続けますか？`)) return
        try {
          const pending = await adoptCandidate(facilityId, yearMonth, days, candidate, candidate.id, uid, config, {
            wishReview: review, candidateIds, force, allowLocked: tempUnlocked,
          })
          if (isCurrent()) {
            onCommitted(pending.candidateIds)
            if (pending.previouslyCommitted) {
              // 別の画面で採択後に手直しされていることがある。現在の表と、残った後処理だけを表示する。
              setGenNotice(`「${candidate.label}」は採択済みです。`)
              await reload()
              return
            }
            setSchedule((prev) => ({
              ...(prev ?? { yearMonth, daysInMonth: days }), assignments: candidate.assignments,
              pendingAdoptions: { ...prev?.pendingAdoptions, [candidate.id]: pending },
            }))
            setGenNotice(`「${candidate.label}」を採択しました。`)
            // 当月の兼務・ロック・希望休などを最新にしてから、この採択の完了フラグを更新する。
            await reload(pending)
            if (isCurrent()) void finishAdoption(pending, folder)
          }
          return
        } catch (e) {
          if (!(e instanceof ScheduleChangedError) || force) throw e
        }
      }
    } catch (e) {
      if (!isCurrent()) return
      if (e instanceof ScheduleLockedError) await reload()
      if (isCurrent()) setGenError(e instanceof AdoptionWishesChangedError
        ? '採択の直前に希望休または勤務表が更新されました。勤務表は確定していません。もう一度「採択する」を押して最新の状態を確認してください。'
        : errorText(e))
    } finally {
      if (isCurrent()) {
        adoptingRef.current = false
        setAdoptingId(null)
      }
    }
  }

  return { handleAdopt, adoptingId, adoptingRef, backupMsg, pendingAdoptions, runningIds, stepErrors, retryAdoptionStep }
}
