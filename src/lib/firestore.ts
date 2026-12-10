/**
 * Firestore への型付きアクセスをまとめる薄いレイヤー。
 * 画面(features)側は Firestore の生API(doc/collection)を直接触らず、ここを経由する。
 */
import {
  addDoc,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  increment,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore'
import { db } from './firebase'
import { activeGenerationWishes, compareAdoptionWishes, wishRevisionId } from './adoptionWishes'
import { daysInMonth as daysInMonthOf, shiftYearMonth } from './dateUtils'
import { prevMonthTail } from '../domain/scheduler/gridUtils'
import {
  mergeGenerationConfig,
  type GenerationConfig,
  type GenerationConfigOverride,
} from '../domain/scheduler/defaults'
import type { Candidate, GenerateInput } from '../domain/scheduler/types'
import type {
  AppUser,
  SubmissionSettings,
  Compatibility,
  CompatibilityLevel,
  EmploymentType,
  Facility,
  JobType,
  LeaveRequest,
  PaidLeaveInfo,
  PendingAdoption,
  Rule,
  Schedule,
  ShiftPattern,
  ShiftRulesSettings,
  Staff,
  TimeproExportSettings,
} from '../types/models'

function requireDb() {
  if (!db) {
    throw new Error(
      'Firestore が初期化されていません。.env.development / .env.production を確認してください。',
    )
  }
  return db
}

export async function fetchUser(uid: string): Promise<AppUser | null> {
  const snap = await getDoc(doc(requireDb(), 'users', uid))
  return snap.exists() ? (snap.data() as AppUser) : null
}

export async function fetchFacility(
  facilityId: string,
): Promise<(Facility & { id: string }) | null> {
  const snap = await getDoc(doc(requireDb(), 'facilities', facilityId))
  return snap.exists() ? { id: snap.id, ...(snap.data() as Facility) } : null
}

export async function fetchFacilities(
  facilityIds: string[],
): Promise<(Facility & { id: string })[]> {
  const results = await Promise.all(facilityIds.map((id) => fetchFacility(id)))
  return results.filter((f): f is Facility & { id: string } => f !== null)
}

// ------------------------------------------------------------------
// 施設・ユーザー管理（横展開）。org-admin機能。role='admin'のみアクセス可（firestore.rules参照）
// ------------------------------------------------------------------

/** 自分がまだ所属していない施設も含め、組織内の全施設を返す（施設・ユーザー管理画面用） */
export async function fetchOrganizationFacilities(
  organizationId: string,
): Promise<(Facility & { id: string })[]> {
  const snap = await getDocs(
    query(collection(requireDb(), 'facilities'), where('organizationId', '==', organizationId)),
  )
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Facility) }))
}

export async function createFacility(
  organizationId: string,
  data: { name: string; shortName?: string },
): Promise<string> {
  const ref = await addDoc(collection(requireDb(), 'facilities'), { ...data, organizationId })
  return ref.id
}

export async function updateFacility(
  facilityId: string,
  patch: Partial<Pick<Facility, 'name' | 'shortName' | 'serviceType' | 'officeName'>>,
) {
  // Firestore は undefined の項目を含む書き込みを拒否するため、未入力の項目は消す（deleteField）
  const data = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === undefined || v === '' ? deleteField() : v]))
  await updateDoc(doc(requireDb(), 'facilities', facilityId), data)
}

export async function fetchOrganizationUsers(
  organizationId: string,
): Promise<(AppUser & { id: string })[]> {
  const snap = await getDocs(
    query(collection(requireDb(), 'users'), where('organizationId', '==', organizationId)),
  )
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as AppUser) }))
}

/** 招待済みユーザーの所属施設・主施設・表示名を更新する（組織を跨いだ付け替えは firestore.rules で禁止） */
export async function updateOrgUser(
  uid: string,
  patch: Partial<Pick<AppUser, 'facilityIds' | 'primaryFacilityId' | 'displayName'>>,
) {
  await updateDoc(doc(requireDb(), 'users', uid), patch)
}

// ------------------------------------------------------------------
// 施設のサブコレクションへの汎用アクセス
// ------------------------------------------------------------------

function subCollection(facilityId: string, name: string) {
  return collection(requireDb(), 'facilities', facilityId, name)
}

async function listSub<T extends { order?: number }>(
  facilityId: string,
  name: string,
): Promise<(T & { id: string })[]> {
  // orderBy('order') は order 未設定のドキュメントを結果から黙って除外する（CLAUDE.md の注意事項）。
  // 勤務パターンが1件でも消えると自動生成の入力からも消えるため、取得後にJS側で並べ替える
  const snap = await getDocs(subCollection(facilityId, name))
  const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as T) }))
  return rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
}

async function upsertSub<T extends object>(
  facilityId: string,
  name: string,
  id: string | null,
  data: T,
): Promise<string> {
  if (id) {
    await setDoc(doc(requireDb(), 'facilities', facilityId, name, id), data, {
      merge: true,
    })
    return id
  }
  const ref = await addDoc(subCollection(facilityId, name), data)
  return ref.id
}

async function deleteSub(facilityId: string, name: string, id: string) {
  await deleteDoc(doc(requireDb(), 'facilities', facilityId, name, id))
}

// ------------------------------------------------------------------
// staff
// ------------------------------------------------------------------

export async function fetchStaffList(
  facilityId: string,
): Promise<(Staff & { id: string })[]> {
  // order 未設定のドキュメントが除外されてしまうため orderBy クエリは使わず、取得後にJS側で並べ替える
  const snap = await getDocs(subCollection(facilityId, 'staff'))
  const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Staff) }))
  return rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name, 'ja'))
}

/** 職員カードの並び順だけを更新する。merge なので他のフィールドには触れない */
export async function updateStaffOrder(facilityId: string, id: string, order: number) {
  await setDoc(doc(requireDb(), 'facilities', facilityId, 'staff', id), { order }, { merge: true })
}

export async function fetchStaff(
  facilityId: string,
  staffId: string,
): Promise<(Staff & { id: string }) | null> {
  const snap = await getDoc(doc(requireDb(), 'facilities', facilityId, 'staff', staffId))
  return snap.exists() ? { id: snap.id, ...(snap.data() as Staff) } : null
}

export function upsertStaff(facilityId: string, id: string | null, data: Staff) {
  return upsertSub(facilityId, 'staff', id, data)
}

export function deleteStaff(facilityId: string, id: string) {
  return deleteSub(facilityId, 'staff', id)
}

/** 有給休暇の残日数設定（付与月・付与日数・基準年月・基準残日数）だけを部分更新する */
export async function updateStaffPaidLeave(
  facilityId: string,
  staffId: string,
  patch: PaidLeaveInfo,
) {
  await updateDoc(doc(requireDb(), 'facilities', facilityId, 'staff', staffId), { paidLeave: patch })
}

/** 複数月分の schedules をまとめて取得する（有給残日数ページで消化日数を積算するために使う） */
export async function fetchSchedulesForMonths(
  facilityId: string,
  yearMonths: string[],
): Promise<Record<string, Schedule | null>> {
  const entries = await Promise.all(
    yearMonths.map(async (ym) => [ym, await fetchSchedule(facilityId, ym)] as const),
  )
  return Object.fromEntries(entries)
}

// ------------------------------------------------------------------
// jobTypes
// ------------------------------------------------------------------

export function listJobTypes(facilityId: string) {
  return listSub<JobType>(facilityId, 'jobTypes')
}

export function upsertJobType(facilityId: string, id: string | null, data: JobType) {
  return upsertSub(facilityId, 'jobTypes', id, data)
}

export function deleteJobType(facilityId: string, id: string) {
  return deleteSub(facilityId, 'jobTypes', id)
}

// ------------------------------------------------------------------
// employmentTypes
// ------------------------------------------------------------------

export function listEmploymentTypes(facilityId: string) {
  return listSub<EmploymentType>(facilityId, 'employmentTypes')
}

export function upsertEmploymentType(
  facilityId: string,
  id: string | null,
  data: EmploymentType,
) {
  return upsertSub(facilityId, 'employmentTypes', id, data)
}

export function deleteEmploymentType(facilityId: string, id: string) {
  return deleteSub(facilityId, 'employmentTypes', id)
}

// ------------------------------------------------------------------
// shiftPatterns
// ------------------------------------------------------------------

export function listShiftPatterns(facilityId: string) {
  return listSub<ShiftPattern>(facilityId, 'shiftPatterns')
}

export function upsertShiftPattern(
  facilityId: string,
  id: string | null,
  data: ShiftPattern,
) {
  return upsertSub(facilityId, 'shiftPatterns', id, data)
}

export function deleteShiftPattern(facilityId: string, id: string) {
  return deleteSub(facilityId, 'shiftPatterns', id)
}

// ------------------------------------------------------------------
// compatibilities（相性。「普通」は保存しない）
// ------------------------------------------------------------------

/** 2つのstaffIdを昇順で連結してドキュメントIDにする */
function compatibilityId(a: string, b: string) {
  return [a, b].sort().join('__')
}

export async function listCompatibilities(
  facilityId: string,
): Promise<(Compatibility & { id: string })[]> {
  const col = collection(requireDb(), 'facilities', facilityId, 'compatibilities')
  const snap = await getDocs(col)
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Compatibility) }))
}

/** level が null（＝普通）なら削除、それ以外なら作成/上書き */
export async function setCompatibility(
  facilityId: string,
  staffIdA: string,
  staffIdB: string,
  level: CompatibilityLevel | null,
) {
  const ref = doc(
    requireDb(),
    'facilities',
    facilityId,
    'compatibilities',
    compatibilityId(staffIdA, staffIdB),
  )
  if (!level) {
    await deleteDoc(ref)
    return
  }
  const [a, b] = [staffIdA, staffIdB].sort()
  const data: Compatibility = { staffIdA: a, staffIdB: b, level }
  await setDoc(ref, data)
}

// ------------------------------------------------------------------
// rules（条件ビルダー）
// ------------------------------------------------------------------

export async function listRules(facilityId: string): Promise<(Rule & { id: string })[]> {
  const col = collection(requireDb(), 'facilities', facilityId, 'rules')
  const snap = await getDocs(col)
  const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Rule) }))
  // order が未設定のドキュメントもあり得るため、orderBy クエリではなくここで並べ替える
  return rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
}

export function upsertRule(facilityId: string, id: string | null, data: Rule) {
  return upsertSub(facilityId, 'rules', id, data)
}

export async function setRuleEnabled(facilityId: string, id: string, enabled: boolean) {
  await updateDoc(doc(requireDb(), 'facilities', facilityId, 'rules', id), { enabled })
}

export function deleteRule(facilityId: string, id: string) {
  return deleteSub(facilityId, 'rules', id)
}

// ------------------------------------------------------------------
// schedules（月間シフト。Phase 3a では assignments / locks のみ使用）
// ------------------------------------------------------------------

function scheduleRef(facilityId: string, yearMonth: string) {
  return doc(requireDb(), 'facilities', facilityId, 'schedules', yearMonth)
}

export async function fetchSchedule(
  facilityId: string,
  yearMonth: string,
): Promise<Schedule | null> {
  const snap = await getDoc(scheduleRef(facilityId, yearMonth))
  return snap.exists() ? (snap.data() as Schedule) : null
}

/** 採択すると付く記録。手直しした勤務表にも残る。月の編集ロック・公開状態とは独立。 */
export function isAdoptedSchedule(schedule: Schedule | null | undefined): boolean {
  return schedule?.generationMeta?.source === 'auto'
}

/** 採択後の保存済み主勤務だけをTimeProに渡す。画面上の未保存の手入力を含めない。 */
export async function fetchTimeproAssignments(facilityId: string, yearMonth: string): Promise<Schedule['assignments']> {
  const snap = await getDocFromServer(scheduleRef(facilityId, yearMonth))
  if (snap.metadata.hasPendingWrites) throw new Error('勤務表を保存中です。保存後に開き直してください。')
  const schedule = snap.data() as Schedule | undefined
  if (!isAdoptedSchedule(schedule)) throw new Error('この月の勤務表に採択記録がありません。')
  return schedule?.assignments
}

/** ドキュメントが無ければ空のシフト表として作成する */
async function ensureSchedule(
  facilityId: string,
  yearMonth: string,
  daysInMonth: number,
  uid: string,
) {
  const ref = scheduleRef(facilityId, yearMonth)
  // 2人が同時に最初の入力をしても、後の人が先の人の入力を空の表で上書きしないよう、無いときだけ作る
  await runTransaction(requireDb(), async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists()) tx.set(ref, newScheduleData(yearMonth, daysInMonth, uid))
  })
  return ref
}

function newScheduleData(yearMonth: string, daysInMonth: number, uid: string) {
  return {
    yearMonth,
    daysInMonth,
    status: 'draft',
    assignments: {},
    locks: {},
    revision: 1,
    createdByUid: uid,
    updatedByUid: uid,
    updatedAt: serverTimestamp(),
  }
}

/** 編集ロック中の月に、一時解除していない画面から書き込もうとしたとき投げる（remaining-work-design.md §18 A4） */
export class ScheduleLockedError extends Error {
  constructor() {
    super('この月の勤務表はロックされています。最新の状態を読み込み直しました。変更するには「一時解除」してください。')
    this.name = 'ScheduleLockedError'
  }
}

/** 勤務表への書き込み1件分。path は項目の位置（例: ['assignments', 職員ID, '3']）、value が null なら項目を消す */
export interface ScheduleFieldWrite {
  path: string[]
  value: unknown
}

/**
 * 勤務表が無い月に最初に書くときの内容。従来の「空の表を作る（revision 1）→ 項目を更新して revision +1」と
 * 同じ結果（revision 2）を1回で作る。消す指定（value=null）は、表が無いので何もしない（純関数・テスト用に export）
 */
export function buildNewScheduleWithWrites(
  base: Record<string, unknown>,
  writes: ScheduleFieldWrite[],
): Record<string, unknown> {
  const data: Record<string, unknown> = { ...base, revision: 2 }
  for (const w of writes) {
    if (w.value === null) continue
    let node = data
    w.path.slice(0, -1).forEach((key) => {
      const next = node[key]
      node[key] = next && typeof next === 'object' ? { ...(next as Record<string, unknown>) } : {}
      node = node[key] as Record<string, unknown>
    })
    node[w.path[w.path.length - 1]] = w.value
  }
  return data
}

/**
 * 勤務表の項目を、編集ロックを確かめてから書く（読んでから書くトランザクション1回）。
 * - 書き方は従来どおり項目指定（assignments.職員ID.日 など）。表全体を置き換えないので、同時に入力しているほかの人のマスを消さない
 * - revision を +1 する（採択時の「手直しを上書きしないか」の確認がこれに頼っている）
 * - editLock があり allowLocked（一時解除中）でなければ ScheduleLockedError
 */
async function writeScheduleFields(
  facilityId: string,
  yearMonth: string,
  daysInMonth: number,
  uid: string,
  writesOrSelect: ScheduleFieldWrite[] | ((current: Schedule | null) => ScheduleFieldWrite[]),
  allowLocked: boolean,
): Promise<number> {
  const ref = scheduleRef(facilityId, yearMonth)
  return runTransaction(requireDb(), async (tx) => {
    const snap = await tx.get(ref)
    const current = snap.exists() ? (snap.data() as Schedule) : null
    if (current?.editLock && !allowLocked) throw new ScheduleLockedError()
    // 書く内容を、読んだ最新の勤務表から決める場合（まとめて入力: その時点でも空いているマスだけ）
    const writes = typeof writesOrSelect === 'function' ? writesOrSelect(current) : writesOrSelect
    if (writes.length === 0) return 0
    if (!current) {
      tx.set(ref, buildNewScheduleWithWrites(newScheduleData(yearMonth, daysInMonth, uid), writes))
      return writes.length
    }
    const update: Record<string, unknown> = {
      updatedByUid: uid,
      updatedAt: serverTimestamp(),
      revision: increment(1),
    }
    for (const w of writes) update[w.path.join('.')] = w.value === null ? deleteField() : w.value
    tx.update(ref, update)
    return writes.length
  })
}

/** 複数のマスへの書き込みで、実際に変わったマス（元に戻すために前後の値を持つ。§32） */
export interface CellChange {
  staffId: string
  day: number
  before: string | null
  after: string | null
}

/**
 * 最新の勤務表に対して、書くマスを決める（純関数。§32）。
 * - expect があるマス（元に戻すとき）は、今の値が expect と同じときだけ書く（ほかの人が変えたマスは戻さない）
 * - セルのロックがあるマス・値が変わらないマスは書かない
 */
export function planCellChanges(
  cells: { staffId: string; day: number; value: string | null; expect?: string | null }[],
  current: Pick<Schedule, 'assignments' | 'locks'> | null,
): CellChange[] {
  const out: CellChange[] = []
  for (const c of cells) {
    const key = String(c.day)
    const cur = current?.assignments?.[c.staffId]?.[key] || null
    if (c.expect !== undefined && cur !== c.expect) continue
    if (current?.locks?.[c.staffId]?.[key]) continue
    const value = c.value || null
    if (cur === value) continue
    out.push({ staffId: c.staffId, day: c.day, before: cur, after: value })
  }
  return out
}

/**
 * 複数のマス（貼り付け・フィルハンドル・消す・元に戻す）を1回のトランザクションで書く（§32）。
 * 書き方は従来どおり項目指定、revision は1回 +1。編集ロックの確認は A4 と同じ。実際に書いたマスの前後の値を返す
 */
export async function writeCellsWithUndo(
  facilityId: string,
  yearMonth: string,
  daysInMonth: number,
  cells: { staffId: string; day: number; value: string | null; expect?: string | null }[],
  uid: string,
  allowLocked = false,
): Promise<CellChange[]> {
  const ref = scheduleRef(facilityId, yearMonth)
  return runTransaction(requireDb(), async (tx) => {
    const snap = await tx.get(ref)
    const current = snap.exists() ? (snap.data() as Schedule) : null
    if (current?.editLock && !allowLocked) throw new ScheduleLockedError()
    const changes = planCellChanges(cells, current)
    if (changes.length === 0) return []
    const writes: ScheduleFieldWrite[] = changes.map((ch) => ({
      path: ['assignments', ch.staffId, String(ch.day)],
      value: ch.after,
    }))
    if (!current) {
      tx.set(ref, buildNewScheduleWithWrites(newScheduleData(yearMonth, daysInMonth, uid), writes))
      return changes
    }
    const update: Record<string, unknown> = {
      updatedByUid: uid,
      updatedAt: serverTimestamp(),
      revision: increment(1),
    }
    for (const w of writes) update[w.path.join('.')] = w.value === null ? deleteField() : w.value
    tx.update(ref, update)
    return changes
  })
}

/**
 * 最新の勤務表で、まだ空いていてセルのロックも無いマスだけを残す（まとめて入力用の純関数。§19）。
 * 画面で数えたあとにほかの人が入れたマスは、上書きしないよう外す
 */
export function stillEmptyCells(
  cells: { staffId: string; day: number }[],
  current: Pick<Schedule, 'assignments' | 'locks'> | null,
): { staffId: string; day: number }[] {
  return cells.filter(
    (c) => !current?.assignments?.[c.staffId]?.[String(c.day)] && !current?.locks?.[c.staffId]?.[String(c.day)],
  )
}

/**
 * まとめて入力（C1）: 空いているマスに同じ勤務パターンを1回の書き込みで入れる。実際に入れたマスの数を返す。
 * 項目指定（assignments.職員ID.日）で書き、revision は1回だけ +1。編集ロックの確認は A4 と同じ
 */
export async function fillEmptyAssignments(
  facilityId: string,
  yearMonth: string,
  daysInMonth: number,
  cells: { staffId: string; day: number }[],
  patternId: string,
  uid: string,
  allowLocked = false,
): Promise<number> {
  return writeScheduleFields(
    facilityId,
    yearMonth,
    daysInMonth,
    uid,
    (current) =>
      stillEmptyCells(cells, current).map((c) => ({ path: ['assignments', c.staffId, String(c.day)], value: patternId })),
    allowLocked,
  )
}

export async function setAssignment(
  facilityId: string,
  yearMonth: string,
  daysInMonth: number,
  staffId: string,
  day: number,
  patternId: string | null,
  uid: string,
  allowLocked = false,
) {
  await writeScheduleFields(
    facilityId,
    yearMonth,
    daysInMonth,
    uid,
    [{ path: ['assignments', staffId, String(day)], value: patternId || null }],
    allowLocked,
  )
}

/** 生活相談員などの兼務行（secondaryAssignments）を1セル更新する。assignmentsとは独立 */
/** 勤務表に編集ロックをかける（内容は変えないので revision は上げない） */
export async function setScheduleEditLock(
  facilityId: string,
  yearMonth: string,
  daysInMonth: number,
  lock: { hash: string; salt: string },
  uid: string,
) {
  const ref = await ensureSchedule(facilityId, yearMonth, daysInMonth, uid)
  await updateDoc(ref, { editLock: { ...lock, lockedByUid: uid, lockedAt: serverTimestamp() } })
}

/** 勤務表の編集ロックを外す（シフト表での解除と、施設・ユーザー管理での強制解除） */
export async function clearScheduleEditLock(facilityId: string, yearMonth: string) {
  await updateDoc(scheduleRef(facilityId, yearMonth), { editLock: deleteField() })
}

/**
 * その施設の全月の勤務表（職員・勤務パターンの削除前に、使われていないか確かめるため。§18 A2・A3）。
 * 読めなければ例外のまま返す（呼び出し側は削除させない）
 */
export async function listAllSchedules(facilityId: string): Promise<(Schedule & { id: string })[]> {
  const snap = await getDocs(collection(requireDb(), 'facilities', facilityId, 'schedules'))
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Schedule) }))
}

/** その施設の全期間の希望（勤務パターンの削除前に、勤務希望で使われていないか確かめるため。§18 A3） */
export async function listAllLeaveRequests(facilityId: string): Promise<(LeaveRequest & { id: string })[]> {
  const snap = await getDocs(collection(requireDb(), 'facilities', facilityId, 'leaveRequests'))
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as LeaveRequest) }))
}

/** 編集ロック中の月の一覧（施設・ユーザー管理の強制解除用） */
export async function listEditLockedMonths(facilityId: string): Promise<string[]> {
  const snap = await getDocs(collection(requireDb(), 'facilities', facilityId, 'schedules'))
  return snap.docs
    .filter((d) => !!(d.data() as Schedule).editLock)
    .map((d) => d.id)
    .sort()
}

export async function setSecondaryAssignment(
  facilityId: string,
  yearMonth: string,
  daysInMonth: number,
  staffId: string,
  day: number,
  patternId: string | null,
  uid: string,
  allowLocked = false,
) {
  await writeScheduleFields(
    facilityId,
    yearMonth,
    daysInMonth,
    uid,
    [{ path: ['secondaryAssignments', staffId, String(day)], value: patternId || null }],
    allowLocked,
  )
}

export async function setLock(
  facilityId: string,
  yearMonth: string,
  daysInMonth: number,
  staffId: string,
  day: number,
  locked: boolean,
  uid: string,
  allowLocked = false,
) {
  await writeScheduleFields(
    facilityId,
    yearMonth,
    daysInMonth,
    uid,
    [{ path: ['locks', staffId, String(day)], value: locked ? true : null }],
    allowLocked,
  )
}

/** その月のセルロックをすべて解除する（古いロックが原因で自動生成に不要な制約が残るのを防ぐための一括操作） */
export async function clearAllLocks(
  facilityId: string,
  yearMonth: string,
  daysInMonth: number,
  uid: string,
  allowLocked = false,
) {
  await writeScheduleFields(facilityId, yearMonth, daysInMonth, uid, [{ path: ['locks'], value: {} }], allowLocked)
}

/** 行事・予定（日付→テキスト）を1日分だけ更新する。空文字なら削除する */
export async function setEvent(
  facilityId: string,
  yearMonth: string,
  daysInMonth: number,
  day: number,
  text: string,
  uid: string,
  allowLocked = false,
) {
  await writeScheduleFields(
    facilityId,
    yearMonth,
    daysInMonth,
    uid,
    [{ path: ['events', String(day)], value: text.trim() ? text.trim() : null }],
    allowLocked,
  )
}

/** その月だけの勤務日数上限の上書き（P5）をまとめて保存する */
export async function saveMonthlyMaxDaysOverride(
  facilityId: string,
  yearMonth: string,
  daysInMonth: number,
  override: Record<string, { targetWorkdays?: number | null; maxWorkdays?: number | null }>,
  uid: string,
  allowLocked = false,
) {
  await writeScheduleFields(
    facilityId,
    yearMonth,
    daysInMonth,
    uid,
    [{ path: ['monthlyMaxDaysOverride'], value: override }],
    allowLocked,
  )
}

// ------------------------------------------------------------------
// leaveRequests（希望休。Phase 3b時点では admin が代理入力する運用）
// ------------------------------------------------------------------

/** ドキュメントIDは「職員ID_日付」に固定し、1人1日1件を保証する */
function leaveRequestId(staffId: string, date: string) {
  return `${staffId}_${date}`
}

function monthLeaveRequests(facilityId: string, yearMonth: string) {
  const col = collection(requireDb(), 'facilities', facilityId, 'leaveRequests')
  return query(col, where('yearMonth', '==', yearMonth))
}

function wishRevisionRef(facilityId: string, yearMonth: string) {
  return doc(requireDb(), 'facilities', facilityId, 'settings', wishRevisionId(yearMonth))
}

export async function fetchLeaveRequestsForMonth(
  facilityId: string,
  yearMonth: string,
): Promise<(LeaveRequest & { id: string })[]> {
  const snap = await getDocs(monthLeaveRequests(facilityId, yearMonth))
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as LeaveRequest) }))
}

/** 希望休を立てる（既にあれば何もしない） */
export async function setWish(
  facilityId: string,
  staffId: string,
  date: string,
  yearMonth: string,
  uid: string,
) {
  const ref = doc(
    requireDb(),
    'facilities',
    facilityId,
    'leaveRequests',
    leaveRequestId(staffId, date),
  )
  const data: LeaveRequest = {
    staffId,
    yearMonth,
    date,
    type: '希望休',
    desiredPatternId: null,
    priority: 'must',
    status: 'approved',
    createdByUid: uid,
  }
  // 既にある申請（有給希望など、別の種類を含む）は上書きしない
  await runTransaction(requireDb(), async (tx) => {
    if ((await tx.get(ref)).exists()) return
    tx.set(ref, data)
    tx.set(wishRevisionRef(facilityId, yearMonth), { revision: increment(1) }, { merge: true })
  })
}

/** 希望休を取り消す */
export async function clearWish(facilityId: string, staffId: string, date: string) {
  const ref = doc(
    requireDb(),
    'facilities',
    facilityId,
    'leaveRequests',
    leaveRequestId(staffId, date),
  )
  // 希望休だけを消す（同じ日の有給希望・勤務希望は消さない）
  await runTransaction(requireDb(), async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists() || (snap.data() as LeaveRequest).type !== '希望休') return
    tx.delete(ref)
    tx.set(wishRevisionRef(facilityId, date.slice(0, 7)), { revision: increment(1) }, { merge: true })
  })
}

// ------------------------------------------------------------------
// settings/shiftRules（未作成 = 全て制約なしとして扱う）
// ------------------------------------------------------------------

export const DEFAULT_SHIFT_RULES_SETTINGS: ShiftRulesSettings = {
  nightMode: null,
  nightAvoidPatternIdsAfter2: [],
  shiftConsecutiveCaps: {},
  minRestHours: null,
  preferredFillTimeRange: { start: null, end: null },
  treatCompatibilityXAsHard: null,
  treatRestHoursAsHard: null,
  maxConsecutiveWorkdaysDefault: null,
  monthlyLimitsDefault: { targetWorkdays: null, maxWorkdays: null, maxNightShifts: null, offDaysPerMonth: null },
  maxWishesPerMonth: null,
}

function shiftRulesRef(facilityId: string) {
  return doc(requireDb(), 'facilities', facilityId, 'settings', 'shiftRules')
}

export async function fetchShiftRulesSettings(facilityId: string): Promise<ShiftRulesSettings> {
  const snap = await getDoc(shiftRulesRef(facilityId))
  if (!snap.exists()) return { ...DEFAULT_SHIFT_RULES_SETTINGS }
  const data = snap.data() as Partial<ShiftRulesSettings>
  return {
    ...DEFAULT_SHIFT_RULES_SETTINGS,
    ...data,
    preferredFillTimeRange: {
      ...DEFAULT_SHIFT_RULES_SETTINGS.preferredFillTimeRange,
      ...data.preferredFillTimeRange,
    },
    monthlyLimitsDefault: {
      ...DEFAULT_SHIFT_RULES_SETTINGS.monthlyLimitsDefault,
      ...data.monthlyLimitsDefault,
    },
  }
}

export async function saveShiftRulesSettings(facilityId: string, data: ShiftRulesSettings) {
  await setDoc(shiftRulesRef(facilityId), data, { merge: true })
}

// ------------------------------------------------------------------
// settings/timeproExport（未作成 = patternMap 空。既定値は buildTimeproRows.ts 側で生成）
// ------------------------------------------------------------------

// ------------------------------------------------------------------
// settings/submission（市の提出様式の出力設定。未作成なら既定値）
// ------------------------------------------------------------------

export const DEFAULT_SUBMISSION_SETTINGS: SubmissionSettings = { hoursPerWeek: 40, hoursPerMonth: null, period: '暦月' }

function submissionRef(facilityId: string) {
  return doc(requireDb(), 'facilities', facilityId, 'settings', 'submission')
}

export async function fetchSubmissionSettings(facilityId: string): Promise<SubmissionSettings> {
  const snap = await getDoc(submissionRef(facilityId))
  return { ...DEFAULT_SUBMISSION_SETTINGS, ...(snap.exists() ? (snap.data() as Partial<SubmissionSettings>) : {}) }
}

export async function saveSubmissionSettings(facilityId: string, data: SubmissionSettings) {
  await setDoc(submissionRef(facilityId), data, { merge: true })
}

function timeproExportRef(facilityId: string) {
  return doc(requireDb(), 'facilities', facilityId, 'settings', 'timeproExport')
}

export async function fetchTimeproExportSettings(facilityId: string): Promise<TimeproExportSettings> {
  const snap = await getDoc(timeproExportRef(facilityId))
  if (!snap.exists()) return { patternMap: {} }
  const data = snap.data() as Partial<TimeproExportSettings>
  return { patternMap: data.patternMap ?? {} }
}

export async function saveTimeproExportSettings(facilityId: string, data: TimeproExportSettings) {
  await setDoc(timeproExportRef(facilityId), data, { merge: true })
}

// ------------------------------------------------------------------
// settings/generationConfig（未作成なら defaults.ts の既定値を使う）
// ------------------------------------------------------------------

function generationConfigRef(facilityId: string) {
  return doc(requireDb(), 'facilities', facilityId, 'settings', 'generationConfig')
}

/** 既定値にフィールド単位でマージ済みの生成設定を返す（施設ごとに未作成なら既定値そのもの） */
export async function fetchCurrentGenerationConfig(facilityId: string): Promise<GenerationConfig> {
  const snap = await getDoc(generationConfigRef(facilityId))
  const override = snap.exists() ? (snap.data() as GenerationConfigOverride) : null
  return mergeGenerationConfig(override)
}

// ------------------------------------------------------------------
// 自動生成（Phase 4e）: 入力の組み立て・候補の保存・採択
// ------------------------------------------------------------------

/** 自動生成エンジンへ渡す入力一式を、既存フェッチャの Promise.all で組み立てる */
export async function loadGenerateInput(facilityId: string, yearMonth: string): Promise<GenerateInput> {
  const days = daysInMonthOf(yearMonth)
  const [staffAll, employmentTypes, shiftPatterns, rulesAll, compatibilities, settings, wishesAll, schedule, config] =
    await Promise.all([
      fetchStaffList(facilityId),
      listEmploymentTypes(facilityId),
      listShiftPatterns(facilityId),
      listRules(facilityId),
      listCompatibilities(facilityId),
      fetchShiftRulesSettings(facilityId),
      fetchLeaveRequestsForMonth(facilityId, yearMonth),
      fetchSchedule(facilityId, yearMonth),
      fetchCurrentGenerationConfig(facilityId),
    ])
  // 月をまたぐ夜勤明け・連続勤務のため、前月末の勤務を渡す（前月の勤務表が無ければ渡さない）
  const prevYm = shiftYearMonth(yearMonth, -1)
  const prevSchedule = await fetchSchedule(facilityId, prevYm)

  return {
    yearMonth,
    daysInMonth: days,
    // シフト作成の対象外の職員（施設長・看護師など）は生成に含めない。勤務は手で入れたものを採択時に残す
    staff: staffAll.filter((s) => s.active !== false && !s.excludeFromGeneration),
    employmentTypes,
    shiftPatterns,
    rules: rulesAll.filter((r) => r.enabled),
    compatibilities,
    settings,
    wishes: activeGenerationWishes(wishesAll),
    lockedCells: (schedule?.locks ?? {}) as Record<string, Record<string, true>>,
    baseAssignments: schedule?.assignments ?? {},
    monthlyMaxDaysOverride: schedule?.monthlyMaxDaysOverride,
    prevTail: prevSchedule ? prevMonthTail(prevSchedule.assignments, daysInMonthOf(prevYm)) : undefined,
    config,
  }
}

function candidatesCollection(facilityId: string, yearMonth: string) {
  return collection(requireDb(), 'facilities', facilityId, 'schedules', yearMonth, 'candidates')
}

export async function listCandidates(
  facilityId: string,
  yearMonth: string,
): Promise<(Candidate & { id: string })[]> {
  const snap = await getDocs(candidatesCollection(facilityId, yearMonth))
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Candidate) }))
}

/** 既存の候補（あれば）を削除してから、生成された3案を保存する */
export async function saveCandidates(
  facilityId: string,
  yearMonth: string,
  candidates: Candidate[],
): Promise<(Candidate & { id: string })[]> {
  const col = candidatesCollection(facilityId, yearMonth)
  const old = await getDocs(col)
  const refs = candidates.map(() => doc(col))
  const generationCandidateIds = refs.map((ref) => ref.id)
  // 古い案の削除と新しい案の保存を一度に行う（途中で失敗しても、古い案と新しい案が混ざらない）
  const batch = writeBatch(requireDb())
  old.docs.forEach((d) => batch.delete(d.ref))
  const saved = candidates.map((c, i) => {
    const ref = refs[i]
    const entry = { ...c, generationCandidateIds }
    batch.set(ref, { ...entry, generatedAt: serverTimestamp() })
    return { ...entry, id: ref.id }
  })
  await batch.commit()
  return saved
}

/** 案を作ったあとに勤務表が変更されていたとき、採択で投げる（画面で確認してから force で採択し直す） */
export class ScheduleChangedError extends Error {
  constructor() {
    super('案を作ったあとに、この月の勤務表が変更されています')
    this.name = 'ScheduleChangedError'
  }
}

export interface AdoptionWishReview {
  revision: number
  scheduleRevision: number
  added: GenerateInput['wishes']
  conflicts: GenerateInput['wishes']
}

/** 事前確認から確定までに希望休・兼務等が変わった。新しい状態を画面で確認し直す。 */
export class AdoptionWishesChangedError extends Error {
  constructor() {
    super('希望休または勤務表が更新されました。最新の希望休と候補をもう一度確認してください。')
    this.name = 'AdoptionWishesChangedError'
  }
}

export async function reviewAdoptionWishes(
  facilityId: string,
  yearMonth: string,
  candidate: Candidate,
): Promise<AdoptionWishReview> {
  // 希望休を読む前の版を控える。その後の更新は採択トランザクションで検知する。
  const version = await getDocFromServer(wishRevisionRef(facilityId, yearMonth))
  const [requests, patterns, schedule] = await Promise.all([
    getDocsFromServer(monthLeaveRequests(facilityId, yearMonth)),
    getDocsFromServer(collection(requireDb(), 'facilities', facilityId, 'shiftPatterns')),
    getDocFromServer(scheduleRef(facilityId, yearMonth)),
  ])
  const month = schedule.data() as Schedule | undefined
  const wishes = activeGenerationWishes(requests.docs.map((d) => d.data() as LeaveRequest))
  const shiftPatterns = patterns.docs.map((d) => ({ id: d.id, isWork: (d.data() as ShiftPattern).isWork }))
  return {
    revision: version.data()?.revision ?? 0,
    scheduleRevision: month?.revision ?? 0,
    ...compareAdoptionWishes(candidate, wishes, shiftPatterns, month?.secondaryAssignments),
  }
}

/** 勤務表と後処理の控えを一度で確定する。候補整理とバックアップは別々に再試行できる。 */
export async function adoptCandidate(
  facilityId: string,
  yearMonth: string,
  daysInMonth: number,
  candidate: Candidate,
  candidateId: string,
  uid: string,
  configSnapshot: GenerationConfig,
  options: { wishReview: AdoptionWishReview; candidateIds: string[]; force?: boolean; allowLocked?: boolean },
): Promise<PendingAdoption & { previouslyCommitted?: true }> {
  const { wishReview, candidateIds, force = false, allowLocked = false } = options
  const ref = scheduleRef(facilityId, yearMonth)
  const selected = doc(candidatesCollection(facilityId, yearMonth), candidateId)
  return runTransaction(requireDb(), async (tx) => {
    const [snap, saved, version] = await Promise.all([
      tx.get(ref),
      tx.get(selected),
      tx.get(wishRevisionRef(facilityId, yearMonth)),
    ])
    const month = snap.data() as Schedule | undefined
    // 確定直後に応答だけ届かなかった場合は、同じ勤務表をもう一度書かず残った後処理に戻る。
    const existing = month?.pendingAdoptions?.[candidateId]
    if (existing) return { ...existing, previouslyCommitted: true as const }
    if (month?.editLock && !allowLocked) throw new ScheduleLockedError()
    const current = month?.revision ?? 0
    if (wishReview.conflicts.length || wishReview.revision !== (version.data()?.revision ?? 0) || wishReview.scheduleRevision !== current) {
      throw new AdoptionWishesChangedError()
    }
    if (!saved.exists() || Object.values(month?.pendingAdoptions ?? {}).some((p) => p.candidateIds.includes(candidateId))) {
      throw new Error('この候補は採択済みか、ほかの画面で更新されています。候補を読み込み直してください。')
    }
    const stored = saved.data() as Candidate
    if (candidate.baseRevision !== stored.baseRevision) throw new ScheduleChangedError()
    if (!force && stored.baseRevision != null && current !== stored.baseRevision) throw new ScheduleChangedError()
    const groupIds = new Set([candidateId])
    if (stored.generationCandidateIds) {
      for (const id of stored.generationCandidateIds) groupIds.add(id)
    } else {
      // 旧候補も同一バッチで保存していた。同じ確定時刻と証明できる候補に限って整理する。
      const time = saved.data().generatedAt
      if (typeof time?.seconds === 'number' && typeof time.nanoseconds === 'number') {
        const siblings = await Promise.all([...new Set(candidateIds)].filter((id) => id !== candidateId)
          .map((id) => tx.get(doc(candidatesCollection(facilityId, yearMonth), id))))
        for (const sibling of siblings) {
          const other = sibling.data()?.generatedAt
          if (other?.seconds === time.seconds && other.nanoseconds === time.nanoseconds) groupIds.add(sibling.id)
        }
      }
    }
    const pending: PendingAdoption = {
      candidateId,
      candidateIds: [...groupIds],
      label: stored.label,
      cleanupPending: true,
      backupPending: true,
    }
    const update = {
      assignments: stored.assignments,
      generationMeta: { source: 'auto', candidateId, generationConfigSnapshot: configSnapshot, generatedAt: serverTimestamp() },
      pendingAdoptions: { ...month?.pendingAdoptions, [candidateId]: pending },
      updatedByUid: uid,
      updatedAt: serverTimestamp(),
    }
    if (snap.exists()) tx.update(ref, { ...update, revision: increment(1) })
    else tx.set(ref, { ...newScheduleData(yearMonth, daysInMonth, uid), ...update })
    return pending
  })
}

async function completeAdoptionStep(
  facilityId: string,
  yearMonth: string,
  candidateId: string,
  step: 'cleanupPending' | 'backupPending',
) {
  const ref = scheduleRef(facilityId, yearMonth)
  await runTransaction(requireDb(), async (tx) => {
    const snap = await tx.get(ref)
    const pending = (snap.data() as Schedule | undefined)?.pendingAdoptions?.[candidateId]
    if (!pending?.[step]) return
    if (step === 'cleanupPending') {
      const candidates = candidatesCollection(facilityId, yearMonth)
      for (const id of pending.candidateIds) tx.delete(doc(candidates, id))
    }
    const next = { ...pending, [step]: false }
    tx.update(ref, { [`pendingAdoptions.${candidateId}`]: next.cleanupPending || next.backupPending ? next : deleteField() })
  })
}

export function cleanupAdoptionCandidates(facilityId: string, yearMonth: string, candidateId: string) {
  return completeAdoptionStep(facilityId, yearMonth, candidateId, 'cleanupPending')
}

export function markAdoptionBackupDone(facilityId: string, yearMonth: string, candidateId: string) {
  return completeAdoptionStep(facilityId, yearMonth, candidateId, 'backupPending')
}
