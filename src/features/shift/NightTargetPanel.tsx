import type { ShiftPattern, Staff } from '../../types/models'

type StaffWithId = Staff & { id: string }
type PatternWithId = ShiftPattern & { id: string }

interface Props {
  staffList: StaffWithId[]
  shiftPatterns: PatternWithId[]
  assignments: Record<string, Record<string, string>>
  daysInMonth: number
}

export interface NightTargetRow {
  staff: StaffWithId
  target: number
  actual: number
  diff: number
}

/** 夜勤回数の目標がある職員ごとの実績。目標のある職員がいなければ空 */
export function nightTargetRows({ staffList, shiftPatterns, assignments, daysInMonth }: Props): NightTargetRow[] {
  const nightPatternIds = new Set(shiftPatterns.filter((p) => p.isNight).map((p) => p.id))
  return staffList
    .filter((s) => s.workConditions?.nightShiftTarget != null)
    .map((s) => {
      const target = s.workConditions!.nightShiftTarget!
      let actual = 0
      for (let d = 1; d <= daysInMonth; d++) {
        if (nightPatternIds.has(assignments[s.id]?.[String(d)] ?? '')) actual++
      }
      return { staff: s, target, actual, diff: actual - target }
    })
}

/**
 * 夜勤回数の目標対比（P5）。実績が目標を超えていれば danger 色、下回っていれば warn 色（旧版と同様）。
 * 2026-12-10: 違反の件数と同じ1列の帯に並べるため、帯の中の要約（NightTargetSummary）と、
 * 開いたときの全員分の一覧（NightTargetList）に分けた（ShiftStatusArea が並べる）
 */
export function NightTargetSummary({ rows, open, onToggle }: { rows: NightTargetRow[]; open: boolean; onToggle: () => void }) {
  const underCount = rows.filter((r) => r.diff < 0).length
  const overCount = rows.filter((r) => r.diff > 0).length
  return (
    <span className="status-part">
      <span className="night-target-title">夜勤回数</span>
      <span className="night-target-summary">
        {underCount === 0 && overCount === 0 ? (
          <span className="ok">全員が目標どおり</span>
        ) : (
          <>
            {underCount > 0 && <span className="warn">未達 {underCount}名</span>}
            {underCount > 0 && overCount > 0 && <span>・</span>}
            {overCount > 0 && <span className="danger">超過 {overCount}名</span>}
          </>
        )}
      </span>
      <button type="button" className="link-btn" onClick={onToggle}>
        {open ? '一覧を閉じる' : '一覧を表示'}
      </button>
    </span>
  )
}

export function NightTargetList({ rows }: { rows: NightTargetRow[] }) {
  return (
    <div className="night-target-panel no-print">
      <span className="night-target-title">夜勤回数</span>
      {rows.map(({ staff: s, target, actual, diff }) => {
        const cls = diff > 0 ? 'danger' : diff < 0 ? 'warn' : 'ok'
        return (
          <span key={s.id} className="night-target-item">
            {s.name}: <span className={cls}>{actual}</span> / {target}
            {diff !== 0 && <span className={cls}> ({diff > 0 ? '+' : ''}{diff})</span>}
          </span>
        )
      })}
    </div>
  )
}
