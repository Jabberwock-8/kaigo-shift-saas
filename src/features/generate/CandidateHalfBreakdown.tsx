import { memo } from 'react'
import type { AssignmentGrid, PatternWithId, StaffWithId } from '../../domain/scheduler/types'
import { buildCandidateHalfCounts } from './candidateHalfCounts'

export interface CandidateHalfCountContext {
  daysInMonth: number
  staff: Pick<StaffWithId, 'id' | 'name'>[]
  shiftPatterns: PatternWithId[]
}

const groups = [
  { key: 'day', label: '日勤' },
  { key: 'night', label: '夜勤（開始日で集計）' },
  { key: 'unknown', label: '種類不明（勤務マスターに未登録）' },
] as const

export default memo(function CandidateHalfBreakdown({
  assignments, daysInMonth, staff, shiftPatterns,
}: CandidateHalfCountContext & { assignments: AssignmentGrid }) {
  const rows = buildCandidateHalfCounts(assignments, staff, shiftPatterns, daysInMonth)
  return (
    <details className="candidate-half-counts">
      <summary>職員別・勤務種類別の回数</summary>
      {rows.length === 0 ? <p>この案には集計対象の主勤務がありません。</p> : (
        <>
          <p>この案の主勤務を、前半（1〜15日）と後半（16〜{daysInMonth}日）で集計しています。割り当てのある組み合わせを表示します。</p>
          <div className="candidate-half-tables" tabIndex={0} role="region" aria-label="職員別の勤務回数">
            {groups.map(({ key, label }) => {
              const groupRows = rows.filter((row) => row.group === key)
              if (!groupRows.length) return null
              return (
                <table key={key}>
                  <caption>{label}</caption>
                  <thead><tr>
                    <th scope="col">職員</th><th scope="col">勤務種類</th>
                    <th scope="col">前半</th><th scope="col">後半</th>
                  </tr></thead>
                  <tbody>
                    {groupRows.map((row) => (
                      <tr key={JSON.stringify([row.staffId, row.patternId])}>
                        <th scope="row">{row.staffName}</th>
                        <td title={row.patternLabel}>{row.patternCode}</td>
                        <td>{row.first}回</td>
                        <td>{row.second}回</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            })}
          </div>
        </>
      )}
    </details>
  )
})
