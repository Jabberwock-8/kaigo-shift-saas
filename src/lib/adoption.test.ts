import { beforeEach, describe, expect, it, vi } from 'vitest'
import { collection, deleteField, increment, query, queryEqual, Timestamp, where, type DocumentReference, type Query } from 'firebase/firestore'
import { GENERATION_DEFAULTS_V1 as config } from '../domain/scheduler/defaults'
import type { Candidate } from '../domain/scheduler/types'
import type { LeaveRequest } from '../types/models'
import { db } from './firebase'
import {
  adoptCandidate,
  AdoptionWishesChangedError,
  cleanupAdoptionCandidates,
  clearWish,
  markAdoptionBackupDone,
  reviewAdoptionWishes,
  saveCandidates,
  setWish,
} from './firestore'

const io = vi.hoisted(() => ({
  getDocFromServer: vi.fn(), getDocsFromServer: vi.fn(), runTransaction: vi.fn(),
  getDoc: vi.fn(), getDocs: vi.fn(), writeBatch: vi.fn(),
}))
vi.mock('firebase/firestore', async (original) => ({
  ...await original<typeof import('firebase/firestore')>(), ...io,
}))
vi.mock('./firebase', async () => {
  const { initializeApp } = await import('firebase/app')
  const { getFirestore } = await import('firebase/firestore')
  return { db: getFirestore(initializeApp({ projectId: 'demo-adoption' }, 'adoption-tests')) }
})

const facility = 'example'
const month = '2026-12'
const root = `facilities/${facility}`
const schedulePath = `${root}/schedules/${month}`
const revisionPath = `${root}/settings/wishRevision_${month}`
const candidatePath = (id: string) => `${schedulePath}/candidates/${id}`
const stored = new Map<string, Record<string, unknown>>()
const requests: LeaveRequest[] = []
function snapshot(ref: DocumentReference) {
  return { ref, id: ref.id, exists: () => stored.has(ref.path), data: () => stored.get(ref.path) }
}
const tx = {
  get: vi.fn(async (ref: DocumentReference) => snapshot(ref)),
  update: vi.fn(), set: vi.fn(), delete: vi.fn(),
}

const candidate: Candidate = {
  profileKey: 'fairness', label: 'A', weights: config.profiles[0].weights,
  assignments: { a: { 1: 'day', 2: 'day', 3: 'off' } },
  scores: { fair: 100, comp: 100, wish: 100, soft: 100, interval: 100, spread: 100, total: 100 },
  hardCount: 0, softCount: 0, hardViolations: [], softViolations: [], fulfillmentRate: 100,
  baseRevision: 4, generationWishes: [{ staffId: 'a', day: 1 }],
}
const adopted = 'a-id'
const sibling = 'b-id'
const candidateIds = [adopted, sibling]
const wish = (day: number, extra: Partial<LeaveRequest> = {}): LeaveRequest => ({
  staffId: 'a', yearMonth: month, date: `${month}-${String(day).padStart(2, '0')}`,
  type: '希望休', status: 'approved', priority: 'must', desiredPatternId: null, createdByUid: 'u', ...extra,
})

beforeEach(() => {
  vi.clearAllMocks()
  stored.clear()
  requests.length = 0
  stored.set(schedulePath, { revision: 4, assignments: {} })
  stored.set(revisionPath, { revision: 7 })
  for (const id of candidateIds) stored.set(candidatePath(id), { ...candidate, generationCandidateIds: candidateIds })
  io.getDocFromServer.mockImplementation(async (ref: DocumentReference) => snapshot(ref))
  io.getDocsFromServer.mockImplementation(async (q: Query) => {
    const leaves = collection(db!, root, 'leaveRequests')
    const patterns = collection(db!, root, 'shiftPatterns')
    if (queryEqual(q, query(leaves, where('yearMonth', '==', month)))) {
      return { docs: requests.filter((r) => r.yearMonth === month).map((r) => ({
        id: r.staffId + r.date, data: () => r,
      })) }
    }
    if (queryEqual(q, patterns)) {
      return { docs: ['day', 'off'].map((id) => ({ id, data: () => ({ isWork: id === 'day' }) })) }
    }
    throw new Error('予期しないFirestoreクエリ')
  })
  io.runTransaction.mockImplementation(async (_db, operation) => operation(tx))
})

describe('採択の直前にサーバーから読み直す希望休', () => {
  it('希望休の登録・取消では同じ取引でその月の版を上げ、同じ登録の再試行では上げない', async () => {
    const request = wish(2)
    const leavePath = `${root}/leaveRequests/a_${request.date}`
    await setWish(facility, 'a', request.date, month, 'u')
    expect(io.runTransaction).toHaveBeenCalledTimes(1)
    expect(tx.set).toHaveBeenCalledWith(expect.objectContaining({ path: leavePath }), expect.objectContaining(request))
    expect(tx.set).toHaveBeenCalledWith(expect.objectContaining({ path: revisionPath }), { revision: increment(1) }, { merge: true })

    stored.set(leavePath, { ...request })
    tx.set.mockClear()
    await setWish(facility, 'a', request.date, month, 'u')
    expect(tx.set).not.toHaveBeenCalled()
    await clearWish(facility, 'a', request.date)
    expect(io.runTransaction).toHaveBeenCalledTimes(3)
    expect(tx.delete).toHaveBeenCalledWith(expect.objectContaining({ path: leavePath }))
    expect(tx.set).toHaveBeenCalledWith(expect.objectContaining({ path: revisionPath }), { revision: increment(1) }, { merge: true })
  })

  it('生成後に増えた有効な申請だけを挙げ、そのうち勤務と重なる日を区別する', async () => {
    requests.push(
      wish(1), wish(2, { status: 'pending' }), wish(3, { priority: 'want' }),
      wish(4, { status: 'pending', priority: 'want' }), wish(5, { status: 'rejected' }),
      wish(6, { type: '有給希望' }), wish(7, { type: '勤務希望' }),
      wish(8, { yearMonth: '2027-01', date: '2027-01-08' }),
    )
    const review = await reviewAdoptionWishes(facility, month, candidate)
    expect(review.revision).toBe(7)
    expect(review.scheduleRevision).toBe(4)
    expect(review.added).toHaveLength(2)
    expect(review.added).toEqual(expect.arrayContaining([{ staffId: 'a', day: 2 }, { staffId: 'a', day: 3 }]))
    expect(review.conflicts).toEqual([{ staffId: 'a', day: 2 }])
  })

  it('希望休の記録を持たない旧候補では、元からある申請も含めて兼務との衝突を検出する', async () => {
    const legacy = { ...candidate }
    delete legacy.generationWishes
    stored.set(schedulePath, { revision: 4, secondaryAssignments: { a: { 3: 'day' } } })
    requests.push(wish(1), wish(3))
    const review = await reviewAdoptionWishes(facility, month, legacy)
    expect(review.added).toHaveLength(2)
    expect(review.conflicts).toHaveLength(2)
    expect(review.conflicts).toEqual(expect.arrayContaining([{ staffId: 'a', day: 1 }, { staffId: 'a', day: 3 }]))
  })

  it('マスターにない主勤務・兼務の希望休は採択を止め、非勤務と空欄は通す', async () => {
    const selected = { ...candidate, assignments: { a: { 2: 'old-main', 3: 'off', 4: 'off', 5: '' } } }
    stored.set(candidatePath(adopted), { ...selected, generationCandidateIds: candidateIds })
    stored.set(schedulePath, { revision: 4, secondaryAssignments: { a: { 3: 'old-secondary', 4: 'off' } } })
    requests.push(wish(2), wish(3), wish(4), wish(5), wish(6))
    const wishReview = await reviewAdoptionWishes(facility, month, selected)
    expect(wishReview.conflicts).toEqual([{ staffId: 'a', day: 2 }, { staffId: 'a', day: 3 }])
    await expect(adoptCandidate(facility, month, 31, selected, adopted, 'u', config,
      { wishReview, candidateIds, force: true })).rejects.toBeInstanceOf(AdoptionWishesChangedError)
    expect(tx.update).not.toHaveBeenCalled()
    expect(tx.set).not.toHaveBeenCalled()
  })

  it.each(['衝突する希望休', '確認後の希望休変更', '確認後の勤務表変更'])('force でも%sを通過しない', async (change) => {
    if (change === '衝突する希望休') requests.push(wish(2))
    const wishReview = await reviewAdoptionWishes(facility, month, candidate)
    if (change === '確認後の希望休変更') stored.set(revisionPath, { revision: 8 })
    if (change === '確認後の勤務表変更') stored.set(schedulePath, { revision: 5 })
    await expect(adoptCandidate(facility, month, 31, candidate, adopted, 'u', config,
      { wishReview, candidateIds, force: true })).rejects.toBeInstanceOf(AdoptionWishesChangedError)
    expect(tx.update).not.toHaveBeenCalled()
    expect(tx.set).not.toHaveBeenCalled()
    expect(tx.delete).not.toHaveBeenCalled()
  })
})

describe('勤務表の確定と候補の後片付け', () => {
  const pending = { candidateId: adopted, candidateIds, label: candidate.label, cleanupPending: true, backupPending: true }
  const other = { candidateId: 'new', candidateIds: ['new', 'new-b'], cleanupPending: true, backupPending: true }

  it('候補を保存すると、同じ生成回の全IDが保存データにも画面に返す各候補にも入る', async () => {
    const batch = { set: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) }
    io.getDocs.mockResolvedValueOnce({ docs: [] })
    io.writeBatch.mockReturnValueOnce(batch)
    const saved = await saveCandidates(facility, month, [candidate, { ...candidate, label: 'B' }])
    const ids = saved.map((c) => c.id)
    expect(new Set(ids).size).toBe(2)
    expect(batch.set).toHaveBeenCalledTimes(2)
    for (const c of saved) {
      expect(c.generationCandidateIds).toEqual(ids)
      expect(batch.set).toHaveBeenCalledWith(expect.objectContaining({ path: candidatePath(c.id) }),
        expect.objectContaining({ generationCandidateIds: ids }))
    }
    expect(batch.commit).toHaveBeenCalledOnce()
  })

  it.each(['保存したID群', '旧形式の保存時刻', '世代不明'])('%sから確認できた候補だけを整理し、画面に混じった別世代は残す', async (source) => {
    const mixedIds = [adopted, 'other', 'missing']
    stored.set(candidatePath('other'), { ...candidate, generationCandidateIds: ['other'] })
    let expectedIds = candidateIds
    if (source !== '保存したID群') {
      mixedIds.push(sibling)
      // 同じ秒・同じミリ秒の別バッチでもナノ秒まで異なれば別世代。時刻が無い候補は判別不能。
      stored.set(candidatePath(adopted), source === '世代不明' ? { ...candidate } : { ...candidate, generatedAt: new Timestamp(100, 1000) })
      stored.set(candidatePath(sibling), { ...candidate, generatedAt: new Timestamp(100, 1000) })
      stored.set(candidatePath('other'), { ...candidate, generatedAt: new Timestamp(100, 2000) })
      if (source === '世代不明') expectedIds = [adopted]
    }
    const wishReview = await reviewAdoptionWishes(facility, month, candidate)
    const receipt = await adoptCandidate(facility, month, 31, candidate, adopted, 'u', config,
      { wishReview, candidateIds: mixedIds })
    expect(receipt.candidateIds).toEqual(expectedIds)
    stored.set(schedulePath, { revision: 5, pendingAdoptions: { [adopted]: receipt } })
    await cleanupAdoptionCandidates(facility, month, adopted)
    expect(tx.delete.mock.calls.map(([ref]) => ref.path).sort()).toEqual(expectedIds.map(candidatePath).sort())
  })

  it('休みで収まる追加希望を確認済みなら、別の採択の控えを残して確定し、候補の削除を後に回す', async () => {
    requests.push(wish(3))
    stored.set(schedulePath, { revision: 4, pendingAdoptions: { new: other } })
    const wishReview = await reviewAdoptionWishes(facility, month, candidate)
    expect(wishReview.added).toEqual([{ staffId: 'a', day: 3 }])
    expect(wishReview.conflicts).toEqual([])
    await adoptCandidate(facility, month, 31, candidate, adopted, 'u', config, { wishReview, candidateIds })
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: schedulePath }), expect.objectContaining({
      assignments: candidate.assignments, revision: increment(1),
      pendingAdoptions: { [adopted]: pending, new: other },
    }))
    expect(tx.delete).not.toHaveBeenCalled()
    expect(io.writeBatch).not.toHaveBeenCalled()
  })

  it('同じ生成回の別候補の採択はforceでも勤務表を更新しない', async () => {
    stored.set(schedulePath, { revision: 5, pendingAdoptions: { [adopted]: pending } })
    const wishReview = await reviewAdoptionWishes(facility, month, candidate)
    await expect(adoptCandidate(facility, month, 31, candidate, sibling, 'u', config,
      { wishReview, candidateIds, force: true })).rejects.toThrow()
    expect(tx.update).not.toHaveBeenCalled()
    expect(tx.set).not.toHaveBeenCalled()
  })

  it('確定の応答を受け取れず同じ要求を再送しても、元の控えを返して勤務表を書き直さない', async () => {
    const wishReview = await reviewAdoptionWishes(facility, month, candidate)
    const options = { wishReview, candidateIds }
    const receipt = await adoptCandidate(facility, month, 31, candidate, adopted, 'u', config, options)
    expect(receipt).not.toHaveProperty('previouslyCommitted')
    // 初回の確定後に候補整理も済み、元の確認時点より勤務表・希望休の版も進んでいる。
    const cleaned = { ...receipt, cleanupPending: false }
    stored.set(schedulePath, { revision: 5, pendingAdoptions: { [adopted]: cleaned } })
    stored.set(revisionPath, { revision: 8 })
    stored.delete(candidatePath(adopted))
    tx.update.mockClear()
    await expect(adoptCandidate(facility, month, 31, candidate, adopted, 'u', config, options))
      .resolves.toEqual({ ...cleaned, previouslyCommitted: true })
    expect(cleaned).not.toHaveProperty('previouslyCommitted')
    expect(tx.update).not.toHaveBeenCalled()
    expect(tx.set).not.toHaveBeenCalled()
    expect(tx.delete).not.toHaveBeenCalled()
  })

  it('後から生成した案を残し、削除・バックアップ済みの再試行で勤務表を再確定しない', async () => {
    const schedule = { revision: 5, assignments: candidate.assignments }
    stored.set(schedulePath, { ...schedule, pendingAdoptions: { [adopted]: pending, new: other } })
    for (const id of other.candidateIds) stored.set(candidatePath(id), { ...candidate })
    await cleanupAdoptionCandidates(facility, month, adopted)
    expect(tx.delete.mock.calls.map(([ref]) => ref.path).sort()).toEqual(candidateIds.map(candidatePath).sort())
    const cleaned = { ...pending, cleanupPending: false }
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: schedulePath }), {
      [`pendingAdoptions.${adopted}`]: cleaned,
    })

    stored.set(schedulePath, { ...schedule, pendingAdoptions: { [adopted]: cleaned, new: other } })
    tx.delete.mockClear()
    tx.update.mockClear()
    await cleanupAdoptionCandidates(facility, month, adopted)
    expect(tx.delete).not.toHaveBeenCalled()
    expect(tx.update).not.toHaveBeenCalled()
    await markAdoptionBackupDone(facility, month, adopted)
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: schedulePath }), { [`pendingAdoptions.${adopted}`]: deleteField() })
    stored.set(schedulePath, { ...schedule, pendingAdoptions: { new: other } })
    tx.update.mockClear()
    await markAdoptionBackupDone(facility, month, adopted)
    expect(tx.update).not.toHaveBeenCalled()
  })
})
