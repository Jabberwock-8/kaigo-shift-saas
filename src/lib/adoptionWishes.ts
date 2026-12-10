import type { AssignmentGrid, Candidate, GenerateInput } from '../domain/scheduler/types'
import type { LeaveRequest, ShiftPattern } from '../types/models'

export const wishRevisionId = (yearMonth: string) => 'wishRevision_' + yearMonth

/** 生成と採択の両方で同じ希望休を対象にする。申請の対象月は呼び出し元のクエリで絞る。 */
export function activeGenerationWishes(requests: LeaveRequest[]): GenerateInput['wishes'] {
  return requests
    .filter((w) => w.type === '希望休' && w.status !== 'rejected' && (w.status === 'approved' || w.priority === 'must'))
    .map((w) => ({ staffId: w.staffId, day: Number(w.date.split('-')[2]) }))
}

/** 以前の候補に希望休の記録がない場合は、有効な希望休をすべて照合する。 */
export function compareAdoptionWishes(
  candidate: Pick<Candidate, 'assignments' | 'generationWishes'>,
  current: GenerateInput['wishes'],
  patterns: (Pick<ShiftPattern, 'isWork'> & { id: string })[],
  secondary: AssignmentGrid = {},
) {
  const key = (w: GenerateInput['wishes'][number]) => `${w.staffId}:${w.day}`
  const known = new Set(candidate.generationWishes?.map(key))
  const added = current.filter((w) => !known.has(key(w)))
  // 保存後に勤務記号が消えた場合も、非勤務と確認できるまでは希望休に重なる案を採択しない。
  const offIds = new Set(patterns.filter((p) => p.isWork === false).map((p) => p.id))
  const conflicts = added.filter(({ staffId, day }) =>
    [candidate.assignments[staffId]?.[String(day)], secondary[staffId]?.[String(day)]]
      .some((id) => !!id && !offIds.has(id)),
  )
  return { added, conflicts }
}
