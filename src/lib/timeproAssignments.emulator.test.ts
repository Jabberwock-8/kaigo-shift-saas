import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { disableNetwork, doc, enableNetwork, setDoc, terminate, type Firestore } from 'firebase/firestore'
import { db } from './firebase'
import { fetchTimeproAssignments, setAssignment } from './firestore'

// TIMEPRO_EMULATOR_PORT を指定した場合だけ、ローカルの架空プロジェクトで検証する。
const local = vi.hoisted(() => ({
  project: 'demo-timepro-review', port: Number(process.env.TIMEPRO_EMULATOR_PORT), uid: crypto.randomUUID(),
}))
vi.mock('./firebase', async () => {
  if (!local.port) return { db: null }
  const { initializeApp } = await import('firebase/app')
  const { connectFirestoreEmulator, getFirestore } = await import('firebase/firestore')
  const firestore = getFirestore(initializeApp({ projectId: local.project }, local.uid))
  connectFirestoreEmulator(firestore, '127.0.0.1', local.port, { mockUserToken: { sub: local.uid } })
  return { db: firestore }
})

describe.skipIf(!local.port)('TimeProのサーバー取得（Firestore Emulator）', () => {
  const east = 'east-' + local.uid
  const west = 'west-' + local.uid
  const month = '2026-12'
  const staff = 's1'
  let firestore: Firestore

  beforeAll(async () => {
    firestore = db!
    // 初期ユーザーだけ管理APIで用意し、その後はアプリのルールを適用したSDKで読み書きする。
    const url = `http://127.0.0.1:${local.port}/v1/projects/${local.project}/databases/(default)/documents/users/${local.uid}`
    const result = await fetch(url, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { role: { stringValue: 'admin' }, organizationId: { stringValue: 'test-org' },
        facilityIds: { arrayValue: { values: [east, west].map((id) => ({ stringValue: id })) } } } }) })
    expect(result.ok).toBe(true)
  })
  afterAll(async () => { if (firestore) await terminate(firestore) })

  it('手入力のみを拒否し、採択後に保存した手直しを施設・月を分けて読み、オフラインのキャッシュを渡さない', async () => {
    const roster = (facility: string, ym: string) => doc(firestore, 'facilities', facility, 'schedules', ym)
    const adopted = (pattern: string) => ({
      assignments: { [staff]: { 1: pattern } }, secondaryAssignments: { [staff]: { 1: '兼務' } },
      generationMeta: { source: 'auto', candidateId: 'adopted' },
    })
    await setAssignment(east, month, 31, staff, 1, 'B1', local.uid)
    await expect(fetchTimeproAssignments(east, month)).rejects.toThrow('採択記録')
    await setDoc(roster(east, month), adopted('B1'), { merge: true })
    expect(await fetchTimeproAssignments(east, month)).toEqual({ [staff]: { 1: 'B1' } })
    await setAssignment(east, month, 31, staff, 1, 'D1', local.uid)
    await setDoc(roster(west, month), adopted('W1'))
    await setDoc(roster(east, '2027-01'), adopted('J1'))
    expect(await fetchTimeproAssignments(east, month)).toEqual({ [staff]: { 1: 'D1' } })
    expect(await fetchTimeproAssignments(west, month)).toEqual({ [staff]: { 1: 'W1' } })
    expect(await fetchTimeproAssignments(east, '2027-01')).toEqual({ [staff]: { 1: 'J1' } })
    await expect(fetchTimeproAssignments('unrelated', month)).rejects.toMatchObject({ code: 'permission-denied' })
    await disableNetwork(firestore)
    try {
      await expect(fetchTimeproAssignments(east, month)).rejects.toMatchObject({ code: 'unavailable' })
    } finally {
      await enableNetwork(firestore)
    }
  }, 30000)
})
