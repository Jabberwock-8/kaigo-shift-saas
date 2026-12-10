import {
  Lock,
  LockOpen,
  PenLine,
  Save,
  TriangleAlert,
} from 'lucide-react'
import { useState } from 'react'
import { NightTargetList, NightTargetSummary, nightTargetRows } from './NightTargetPanel'
import { groupViolations } from './violationGroups'
import CandidatesPanel from '../generate/CandidatesPanel'
import type { ShiftGrid } from './useShiftGrid'

/**
 * 表の上の案内（編集ロック・生成の結果と案・プレビュー・夜勤回数・違反の件数と一覧・読み込み中）。
 * 改善指示書 D7 で ShiftGridPage.tsx から分けた（remaining-work-design.md §26）。
 */
export default function ShiftStatusArea({ g }: { g: ShiftGrid }) {
  const {
    shiftPatterns,
    mastersLoading,
    mastersError,
    isAdmin,
    staffAll,
    staffList,
    setUnlockedKey,
    loading,
    error,
    storedCandidates,
    candidates,
    setCandidates,
    previewId,
    setPreviewId,
    generating,
    genNotice,
    adoptingId,
    genError,
    backupMsg,
    pendingAdoptions,
    runningIds,
    stepErrors,
    retryAdoptionStep,
    bulkMsg,
    showViolationList,
    setShowViolationList,
    days,
    editLocked,
    tempUnlocked,
    canEditMonth,
    handleRemoveLock,
    previewCandidate,
    effectiveAssignments,
    checkResult,
    handleAdopt,
    jumpToViolation,
  } = g
  // 違反の一覧のまとめ方（§33）
  const [groupBy, setGroupBy] = useState<'staff' | 'day'>('staff')
  const groups = checkResult.items ? groupViolations(checkResult.items, groupBy, staffList) : null
  // 違反の件数と夜勤回数を1列の帯に並べる（2026-12-10・ユーザー要望）
  const [nightOpen, setNightOpen] = useState(false)
  const nightRows = loading ? [] : nightTargetRows({ staffList, shiftPatterns, assignments: effectiveAssignments, daysInMonth: days })
  const showViolations = !loading && !mastersLoading && (checkResult.hardCount > 0 || checkResult.softCount > 0)
  return (
    <>
      {editLocked && (
        <p className={`no-print edit-lock-banner${tempUnlocked ? ' unlocked' : ''}`}>
          {tempUnlocked ? (
            <>
              <LockOpen className="ico" size={16} aria-hidden="true" />
              一時解除中です。ほかの月・画面に移るか、再読み込みするとロックに戻ります。
              <button type="button" className="link-btn" onClick={() => setUnlockedKey(null)}>
                ロックに戻す
              </button>
              <button type="button" className="link-btn" onClick={() => void handleRemoveLock()}>
                ロックを外す
              </button>
            </>
          ) : (
            <>
              <Lock className="ico" size={16} aria-hidden="true" />
              この月の勤務表はロックされています（見る・印刷・出力はできます）。{isAdmin && '変更するには「一時解除」を押してください。'}</>
          )}
        </p>
      )}
      {genError && <p className="warn no-print">{genError}</p>}
      {genNotice && <p className="muted no-print">{genNotice}</p>}
      {pendingAdoptions.map((entry) => {
        const id = entry.candidateId
        const busy = loading || runningIds.includes(id)
        return (
          <div key={id} className="no-print" role="status">
            <strong>採択済み　{entry.label ?? '勤務案'}（{id.slice(-6)}）</strong>
            {entry.cleanupPending && (
              <p>
                採択した回の候補整理が未完了です。{stepErrors[id]?.cleanup}
                <button type="button" className="link-btn" disabled={busy} onClick={() => void retryAdoptionStep(entry, 'cleanup')}>
                  候補整理を再試行
                </button>
              </p>
            )}
            {entry.backupPending && (
              <p>
                バックアップの完了を確認できていません。再度書き出す場合は、再試行時点の施設データを使います。{stepErrors[id]?.backup}
                <button type="button" className="link-btn" disabled={busy} onClick={() => void retryAdoptionStep(entry, 'backup')}>
                  バックアップを再試行
                </button>
              </p>
            )}
          </div>
        )
      })}
      {backupMsg && (
        <p className="muted no-print">
          <Save className="ico" size={16} aria-hidden="true" />
          {backupMsg}
        </p>
      )}
      {bulkMsg && (
        <p className="muted no-print">
          <PenLine className="ico" size={16} aria-hidden="true" />
          {bulkMsg}
        </p>
      )}

      {canEditMonth && !candidates && storedCandidates.length > 0 && (
        <p className="no-print" style={{ marginBottom: 10 }}>
          <button type="button" className="link-btn" onClick={() => setCandidates(storedCandidates)}>
            前回の生成結果を表示（{storedCandidates.length}案）
          </button>
        </p>
      )}

      {candidates && canEditMonth && (
        <CandidatesPanel
          candidates={candidates}
          daysInMonth={days}
          staff={staffAll}
          shiftPatterns={shiftPatterns}
          countsStatus={mastersError ? '勤務マスターを読み込めないため、回数を表示できません。'
            : loading || mastersLoading ? '勤務回数の表示に必要な情報を読み込んでいます…' : undefined}
          previewId={previewId}
          adoptingId={adoptingId}
          generating={generating}
          onPreview={(id) => setPreviewId((cur) => (cur === id ? null : id))}
          onAdopt={(c) => void handleAdopt(c)}
        />
      )}

      {previewCandidate && canEditMonth && (
        <p className="no-print preview-banner">
          プレビュー中: {previewCandidate.label}（未確定）
          <button type="button" className="link-btn" disabled={adoptingId !== null || generating} onClick={() => void handleAdopt(previewCandidate)}>
            この案を採択
          </button>
          <button type="button" className="link-btn" onClick={() => setPreviewId(null)}>
            閉じる
          </button>
        </p>
      )}

      {(showViolations || nightRows.length > 0) && (
        <div className="status-strip no-print">
          {showViolations && (
            <span className="status-part">
              {checkResult.hardCount > 0 && (
                <span className="warn">
                  <TriangleAlert className="ico" size={16} aria-hidden="true" />
                  必須条件の違反 {checkResult.hardCount}件
                </span>
              )}
              {checkResult.softCount > 0 && <span className="muted">推奨条件の未達 {checkResult.softCount}件</span>}
              <button type="button" className="link-btn" onClick={() => setShowViolationList((v) => !v)}>
                {showViolationList ? '違反の一覧を閉じる' : '違反の一覧を表示'}
              </button>
            </span>
          )}
          {nightRows.length > 0 && (
            <NightTargetSummary rows={nightRows} open={nightOpen} onToggle={() => setNightOpen((v) => !v)} />
          )}
        </div>
      )}
      {nightOpen && nightRows.length > 0 && <NightTargetList rows={nightRows} />}

      {showViolations && showViolationList && (
        <div className="no-print" style={{ marginBottom: 10 }}>
          {groups && (
            <div className="violation-list">
              <div className="violation-group-bar">
              <div className="view-toggle" role="group" aria-label="一覧のまとめ方">
                <button type="button" className={groupBy === 'staff' ? 'active' : ''} onClick={() => setGroupBy('staff')}>
                  職員別
                </button>
                <button type="button" className={groupBy === 'day' ? 'active' : ''} onClick={() => setGroupBy('day')}>
                  日別
                </button>
              </div>
                <span className="muted violation-hint">クリックすると、表のそのマスへ移動します</span>
              </div>
              {groups.map((grp) => (
                <div key={grp.key} className="violation-group">
                  <h4>{grp.title}</h4>
                  <ul>
                    {grp.items.map((it, i) => (
                      <li key={i} className={it.kind === 'hard' ? 'hard' : 'soft'}>
                        <button
                          type="button"
                          className="violation-link"
                          onClick={() => jumpToViolation(it.staffId, it.day)}
                          disabled={!it.staffId && !it.day}
                        >
                          <span className={`violation-kind ${it.kind}`}>{it.kind === 'hard' ? '必須' : '推奨'}</span>
                          {it.text}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
          {!groups && (
            <div className="violation-list">
              {checkResult.hard.length > 0 && (
                <>
                  <h4 className="warn">必須条件の違反</h4>
                  <ul>
                    {checkResult.hard.map((msg, i) => (
                      <li key={`hard-${i}`}>{msg}</li>
                    ))}
                  </ul>
                </>
              )}
              {checkResult.soft.length > 0 && (
                <>
                  <h4 className="muted">推奨条件の未達</h4>
                  <ul>
                    {checkResult.soft.map((msg, i) => (
                      <li key={`soft-${i}`}>{msg}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {(loading || mastersLoading) && <p className="muted no-print">読み込み中…</p>}
      {error && <p className="warn no-print">{error}</p>}
      {!loading && staffList.length === 0 && (
        <p className="muted no-print">有効な職員が登録されていません。</p>
      )}
      {!loading && !mastersLoading && !mastersError && shiftPatterns.length === 0 && (
        <p className="warn no-print">
          勤務パターンが未登録です。先に「勤務パターン」タブで登録してください。
        </p>
      )}

    </>
  )
}
