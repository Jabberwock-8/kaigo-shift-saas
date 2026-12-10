import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { disableNetwork, doc, enableNetwork, getDocFromServer, setDoc, terminate, type Firestore } from 'firebase/firestore'
import { db } from './firebase'
import { GENERATION_DEFAULTS_V1 as config } from '../domain/scheduler/defaults'
import type { Candidate } from '../domain/scheduler/types'
import type { Schedule } from '../types/models'
import { runAdoptionFollowUp } from './adoptionFollowUp'
import { adoptCandidate, AdoptionWishesChangedError, cleanupAdoptionCandidates, clearWish, markAdoptionBackupDone,
  reviewAdoptionWishes, saveCandidates, setWish } from './firestore'
import { exportFacilityData, importFacilityData } from './facilityTransfer'
import { saveFacilityBackup } from './autoBackup'

// 明示したローカルのエミュレータだけを使う。アプリの dev / prod の設定は読み込まない。
const env = vi.hoisted(() => ({
  port: Number(process.env.ADOPTION_EMULATOR_PORT),
  project: 'demo-adoption-review',
  uid: 'test-admin-' + crypto.randomUUID(),
}))
vi.mock('./firebase', async () => {
  const { initializeApp } = await import('firebase/app')
  const { getFirestore, connectFirestoreEmulator } = await import('firebase/firestore')
  const local = getFirestore(initializeApp({ projectId: env.project }, env.uid))
  connectFirestoreEmulator(local, '127.0.0.1', env.port || 8080, { mockUserToken: { sub: env.uid } })
  return { db: local, firebaseStatus: { projectId: env.project } }
})

describe.skipIf(!env.port)('Firestore Emulatorで採択と後処理を確認する', () => {
  const facility = 'test-facility-' + randomUUID()
  const month = '2026-12'
  let local: Firestore
  const candidate: Candidate = {
    profileKey: 'fairness', label: '案A', weights: config.profiles[0].weights, baseRevision: 0, generationWishes: [],
    assignments: { testStaff: { 1: 'work', 2: 'off' } },
    scores: { fair: 100, comp: 100, wish: 100, soft: 100, interval: 100, spread: 100, total: 100 },
    hardCount: 0, softCount: 0, hardViolations: [], softViolations: [], fulfillmentRate: 100,
  }
  beforeAll(async () => {
    local = db!
    const url = `http://127.0.0.1:${env.port}/v1/projects/${env.project}/databases/(default)/documents/users/${env.uid}`
    const seed = await fetch(url, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { role: { stringValue: 'admin' }, organizationId: { stringValue: 'test-org' },
        facilityIds: { arrayValue: { values: [{ stringValue: facility }] } } } }) })
    expect(seed.ok).toBe(true)
    const facilityRef = doc(local, 'facilities', facility)
    await setDoc(facilityRef, { name: '架空施設', organizationId: 'test-org' })
    await setDoc(doc(facilityRef, 'shiftPatterns', 'work'), { isWork: true })
    await setDoc(doc(facilityRef, 'shiftPatterns', 'off'), { isWork: false })
  })
  afterAll(async () => { if (local) await terminate(local) })

  it('最新希望休の照合後だけ確定し、再読込後に未完の候補削除・バックアップだけを再試行できる', async () => {
    const roster = doc(local, 'facilities', facility, 'schedules', month)
    const read = async () => (await getDocFromServer(roster)).data() as Schedule
    const [a, b] = await saveCandidates(facility, month, [candidate, { ...candidate, label: '案B' }])
    const commit = (review: Awaited<ReturnType<typeof reviewAdoptionWishes>>) =>
      adoptCandidate(facility, month, 31, a, a.id, env.uid, config, { wishReview: review, candidateIds: [a.id, b.id], force: true })
    const first = await reviewAdoptionWishes(facility, month, a)
    await setWish(facility, 'testStaff', month + '-01', month, env.uid)
    await expect(commit(first)).rejects.toBeInstanceOf(AdoptionWishesChangedError)
    const conflict = await reviewAdoptionWishes(facility, month, a)
    expect(conflict.conflicts).toEqual([{ staffId: 'testStaff', day: 1 }])
    await expect(commit(conflict)).rejects.toBeInstanceOf(AdoptionWishesChangedError)
    expect((await getDocFromServer(roster)).exists()).toBe(false)

    await clearWish(facility, 'testStaff', month + '-01')
    await setWish(facility, 'testStaff', month + '-02', month, env.uid)
    const review = await reviewAdoptionWishes(facility, month, a)
    expect(review.added).toEqual([{ staffId: 'testStaff', day: 2 }])
    expect(review.conflicts).toEqual([])
    const receipt = await commit(review)
    const revision = (await read()).revision
    expect(await commit(review)).toEqual({ ...receipt, previouslyCommitted: true })

    // 別PCがその後に保存した案。古い控えからの再試行が消してはならない。
    const newCandidate = doc(roster, 'candidates', 'independent')
    await setDoc(newCandidate, { label: '別の案' })
    const actions = {
      cleanup: vi.fn(() => cleanupAdoptionCandidates(facility, month, a.id)).mockRejectedValueOnce(new Error('候補の整理に失敗')),
      backup: vi.fn(async () => {
        const file = await exportFacilityData(facility, 'server')
        expect(file.collections.schedules[month].assignments).toEqual(candidate.assignments)
        expect(file.collections.schedules[month]).not.toHaveProperty('pendingAdoptions')
        expect(file.collections.settings).not.toHaveProperty('wishRevision_' + month)
        await markAdoptionBackupDone(facility, month, a.id)
      }).mockRejectedValueOnce(new Error('保存先への書き出しに失敗')),
    }
    await runAdoptionFollowUp(receipt, actions)
    const pending = (await read()).pendingAdoptions![a.id]
    expect(pending).toMatchObject({ cleanupPending: true, backupPending: true })
    await runAdoptionFollowUp(pending, actions, 'cleanup')
    expect((await getDocFromServer(doc(roster, 'candidates', b.id))).exists()).toBe(false)
    expect((await getDocFromServer(newCandidate)).exists()).toBe(true)
    const remaining = (await read()).pendingAdoptions![a.id]
    expect(remaining).toMatchObject({ cleanupPending: false, backupPending: true })
    await runAdoptionFollowUp(remaining, actions, 'backup')
    const final = await read()
    expect(final.pendingAdoptions?.[a.id]).toBeUndefined()
    expect(final.assignments).toEqual(candidate.assignments)
    expect(final.revision).toBe(revision)
    expect(actions.cleanup).toHaveBeenCalledTimes(2)
    expect(actions.backup).toHaveBeenCalledTimes(2)
  }, 30000)

  it('切断した端末は、取得済みのデータだけで採択バックアップを完了しない', async () => {
    await exportFacilityData(facility, 'server')
    await disableNetwork(local)
    try {
      await expect(saveFacilityBackup(facility, '架空施設', month, false)).rejects.toMatchObject({ code: 'unavailable' })
    } finally {
      await enableNetwork(local)
    }
  })

  it('施設データから希望休を追加・削除した場合も、復元前の確認結果では採択しない', async () => {
    const ym = '2027-01'
    const [a] = await saveCandidates(facility, ym, [candidate])
    const review = () => reviewAdoptionWishes(facility, ym, a)
    const before = await review()
    const file = await exportFacilityData(facility)
    const id = 'testStaff_' + ym + '-01'
    file.collections.leaveRequests[id] = { staffId: 'testStaff', date: ym + '-01', yearMonth: ym,
      type: '希望休', priority: 'must', status: 'approved', createdByUid: env.uid }
    const me = { uid: env.uid, user: { role: 'admin' as const, email: 'test@example.invalid',
      organizationId: 'test-org', facilityIds: [facility], primaryFacilityId: facility, linkedStaffId: null } }
    await importFacilityData(file, me)
    const added = await review()
    expect(added.revision).toBeGreaterThan(before.revision)
    expect(added.conflicts).toEqual([{ staffId: 'testStaff', day: 1 }])
    await expect(adoptCandidate(facility, ym, 31, a, a.id, env.uid, config, { wishReview: before, candidateIds: [a.id] }))
      .rejects.toBeInstanceOf(AdoptionWishesChangedError)
    delete file.collections.leaveRequests[id]
    await importFacilityData(file, me)
    const deleted = await review()
    expect(deleted.revision).toBeGreaterThan(added.revision)
    expect(deleted.conflicts).toEqual([])
  }, 30000)
})
