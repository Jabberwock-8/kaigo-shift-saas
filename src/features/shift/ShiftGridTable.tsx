import { employmentShort, jobShort } from './staffBadges'
import { useEffect, useRef, useState } from 'react'
import {
  fillTarget,
  inRect,
  parseClipboardText,
  planClear,
  planFill,
  planPaste,
  rectOf,
  rectToText,
  skippedText,
  type CellRect,
  type EditContext,
} from './gridEditing'
import { useMasters } from '../../context/MastersContext'
import { currentYearMonth } from '../../lib/dateUtils'
import { staffJobTypeIds } from '../../lib/staffUtils'
import { resolveLimits } from '../../domain/scheduler/limits'
import { TriangleAlert } from 'lucide-react'
import { Fragment } from 'react'
import { formatDate, weekdayOf, WEEKDAY_LABELS } from '../../lib/dateUtils'
import { demandFor, shiftGroupDeficitPatternIds } from '../../domain/scheduler/demand'
import type { ShiftGrid } from './useShiftGrid'

/** 週表示のセルに、記号の下へ名称と時刻を添える */
function WeekCellDetail({ pattern }: { pattern: { label?: string; startTime?: string; endTime?: string } }) {
  const time = pattern.startTime && pattern.endTime ? `${pattern.startTime}〜${pattern.endTime}` : ''
  return (
    <span className="week-cell-detail">
      {pattern.label && <span>{pattern.label}</span>}
      {time && <span>{time}</span>}
    </span>
  )
}

/**
 * シフト表の本体（行事の行・職員の行・兼務の行・日別の集計）。
 * 改善指示書 D7 で ShiftGridPage.tsx から分けた（remaining-work-design.md §26）。
 */
/** マウスを乗せた列を光らせる（その列の data-day を持つマスに色を付ける。表を描き直さずに済むよう、style 要素の中身だけ変える） */
function hoverRule(day: string | null): string {
  if (!day || !/^\d+$/.test(day)) return ''
  return `.grid-scroll table.shift-grid td[data-day="${day}"], .grid-scroll table.shift-grid th[data-day="${day}"] { background-color: var(--color-grid-hover); }`
}

export default function ShiftGridTable({ g }: { g: ShiftGrid }) {
  const { jobTypes } = useMasters()
  const hoverStyleRef = useRef<HTMLStyleElement>(null)
  // 違反のあるマスの説明は、すぐ出る吹き出しにする（title は1秒ほど待つため。§33）
  const [tip, setTip] = useState<{ text: string; left: number; top: number } | null>(null)
  const tipCellRef = useRef<Element | null>(null)
  function handleHover(e: React.MouseEvent) {
    const cell = (e.target as HTMLElement).closest('[data-day]')
    if (hoverStyleRef.current) hoverStyleRef.current.textContent = hoverRule(cell?.getAttribute('data-day') ?? null)
    const tipCell = (e.target as HTMLElement).closest('td[data-tip]')
    if (tipCell !== tipCellRef.current) {
      tipCellRef.current = tipCell
      if (tipCell) {
        const rect = tipCell.getBoundingClientRect()
        setTip({ text: tipCell.getAttribute('data-tip') ?? '', left: rect.left, top: rect.bottom + 4 })
      } else setTip(null)
    }
  }
  function clearHover() {
    if (hoverStyleRef.current) hoverStyleRef.current.textContent = ''
    tipCellRef.current = null
    setTip(null)
  }
  const {
    shiftPatterns,
    yearMonth,
    schedule,
    staffList,
    rules,
    setPicker,
    setEventPicker,
    fitToScreen,
    fitScale,
    naturalSize,
    gridScrollRef,
    gridTableRef,
    dayList,
    isWeek,
    visibleDays,
    canEditMonth,
    previewCandidate,
    effectiveAssignments,
    checkResult,
    wishDates,
    patternById,
    summaryPatterns,
    workPatterns,
    fteFor,
    actualCountFor,
    handleToggleLock,
    employmentTypes,
    settings,
    days,
    showDailyTally,
    showPeriodTally,
    optionsFor,
    setBulkMsg,
    applyCellEdits,
    undoLast,
    jumpTarget,
  } = g

  // マスの選択・コピー・貼り付け・フィルハンドル・消す・元に戻す（§32）。r = 職員の行の番号、c = 表示中の日の番号
  type Pos = { r: number; c: number }
  const [anchor, setAnchor] = useState<Pos | null>(null)
  const [focus, setFocus] = useState<Pos | null>(null)
  const [fillTo, setFillTo] = useState<Pos | null>(null)
  const dragRef = useRef<'select' | 'fill' | null>(null)
  const selRect: CellRect | null = anchor && focus ? rectOf(anchor, focus) : null
  const fillRect: CellRect | null = selRect && fillTo ? fillTarget(selRect, fillTo) : null
  const canEditCells = canEditMonth && !previewCandidate
  const rowIds = staffList.map((s) => s.id)
  const staffById = new Map(staffList.map((s) => [s.id, s]))
  const editCtx: EditContext = {
    rowIds,
    colDays: visibleDays,
    assignments: effectiveAssignments,
    locks: schedule?.locks,
    hasWish: (staffId, day) => {
      const w = wishDates.get(`${staffId}_${formatDate(yearMonth, day)}`)
      return !!w && w.status !== 'rejected'
    },
    canUse: (staffId, patternId) => {
      const st = staffById.get(staffId)
      return !!st && optionsFor(st).some((p) => p.id === patternId)
    },
  }
  function patternIdOfCode(code: string): string | undefined {
    return (shiftPatterns.find((p) => p.code === code) ?? shiftPatterns.find((p) => p.label === code))?.id
  }

  // 月・施設・表示の範囲・職員が変わったら選択を外す
  const selKey = `${yearMonth}|${visibleDays.join(',')}|${rowIds.join(',')}`
  const [prevSelKey, setPrevSelKey] = useState(selKey)
  if (prevSelKey !== selKey) {
    setPrevSelKey(selKey)
    setAnchor(null)
    setFocus(null)
    setFillTo(null)
  }

  // ドラッグ（範囲の選択・フィルハンドル）は、表の外でボタンを離しても終わるように window で受ける
  const fillDoneRef = useRef<() => void>(() => {})
  function fillDone() {
    if (dragRef.current === 'fill' && selRect && fillRect && canEditCells) {
      const plan = planFill(selRect, fillRect, editCtx)
      setAnchor({ r: fillRect.r0, c: fillRect.c0 })
      setFocus({ r: fillRect.r1, c: fillRect.c1 })
      void applyCellEdits(plan.cells, 'フィルハンドル', skippedText(plan.skipped))
    }
    dragRef.current = null
    setFillTo(null)
  }
  useEffect(() => {
    fillDoneRef.current = fillDone
  })
  useEffect(() => {
    const up = () => fillDoneRef.current()
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [])

  function cellEl(pos: Pos): HTMLElement | null {
    return gridScrollRef.current?.querySelector<HTMLElement>(`[data-cell="${pos.r}-${pos.c}"]`) ?? null
  }
  function openPickerAt(pos: Pos) {
    if (!canEditCells) return
    const el = cellEl(pos)
    const staffId = rowIds[pos.r]
    const day = visibleDays[pos.c]
    if (!el || staffId === undefined || day === undefined) return
    setPicker({ staffId, day, rect: el.getBoundingClientRect(), kind: 'primary' })
  }
  function focusGrid() {
    gridScrollRef.current?.focus({ preventScroll: true })
  }

  // 違反の一覧からそのマスへ飛ぶ（§33）。そのマスを選び、見える位置までスクロールして少しの間光らせる。
  // 職員だけの違反はその職員の名前の欄、日だけの違反はその日の最初の職員のマス。
  // 週表示から月表示に切り替わる途中は、その日が表に出てから動く
  const jumpDoneRef = useRef(0)
  useEffect(() => {
    if (!jumpTarget || jumpDoneRef.current === jumpTarget.seq) return
    const r = jumpTarget.staffId ? rowIds.indexOf(jumpTarget.staffId) : 0
    const c = jumpTarget.day != null ? visibleDays.indexOf(jumpTarget.day) : 0
    if (r < 0 || c < 0) return
    jumpDoneRef.current = jumpTarget.seq
    setAnchor({ r, c })
    setFocus({ r, c })
    const codeEl = gridScrollRef.current?.querySelector<HTMLElement>(`[data-cell="${r}-${c}"]`)
    const target = jumpTarget.day != null ? codeEl?.closest('td') : codeEl?.closest('tr')?.querySelector('td.namecol')
    if (!target) return
    target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' })
    target.classList.remove('jump-flash')
    void (target as HTMLElement).offsetWidth
    target.classList.add('jump-flash')
    gridScrollRef.current?.focus({ preventScroll: true })
    const t = window.setTimeout(() => target.classList.remove('jump-flash'), 1800)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpTarget, visibleDays.length])

  function handleGridKeyDown(e: React.KeyboardEvent) {
    if (!focus || !anchor) return
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault()
      if (canEditCells) void undoLast()
      return
    }
    const moves: Record<string, Pos> = { ArrowUp: { r: -1, c: 0 }, ArrowDown: { r: 1, c: 0 }, ArrowLeft: { r: 0, c: -1 }, ArrowRight: { r: 0, c: 1 } }
    const mv = moves[e.key]
    if (mv) {
      e.preventDefault()
      const next = {
        r: Math.min(rowIds.length - 1, Math.max(0, focus.r + mv.r)),
        c: Math.min(visibleDays.length - 1, Math.max(0, focus.c + mv.c)),
      }
      setFocus(next)
      if (!e.shiftKey) setAnchor(next)
      cellEl(next)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      openPickerAt(focus)
      return
    }
    if (e.key === 'Escape') {
      setAnchor(null)
      setFocus(null)
      return
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selRect) {
      e.preventDefault()
      if (!canEditCells) return
      const plan = planClear(selRect, editCtx)
      void applyCellEdits(plan.cells, '消す', skippedText(plan.skipped))
    }
  }
  function handleCopy(e: React.ClipboardEvent) {
    if (!selRect) return
    e.preventDefault()
    e.clipboardData.setData('text/plain', rectToText(selRect, editCtx, (id) => patternById.get(id)?.code ?? ''))
    const n = (selRect.r1 - selRect.r0 + 1) * (selRect.c1 - selRect.c0 + 1)
    setBulkMsg(`${n}マスをコピーしました。貼り付ける所を選んで Ctrl＋V（Excel にも貼り付けられます）`)
  }
  function handlePaste(e: React.ClipboardEvent) {
    if (!selRect) return
    e.preventDefault()
    if (!canEditCells) return
    const src = parseClipboardText(e.clipboardData.getData('text/plain'))
    const plan = planPaste(src, selRect, editCtx, patternIdOfCode)
    void applyCellEdits(plan.cells, '貼り付け', skippedText(plan.skipped))
  }
  // 期間の集計（右端の勤務ごとの回数と換算の列）は、月表示でチェックがあるときだけ（§30）
  const showSum = !isWeek && showPeriodTally
  // 日ごとの集計は、表示中の日に1人でも入っているか、必要人数の条件（グループの条件を含む）がある勤務だけ出す
  // （最初から最後まで0の行は隠す。2026-12-09 ユーザー要望）
  const tallyPatterns = workPatterns.filter((p) =>
    visibleDays.some(
      (d) =>
        actualCountFor(p.id, d) > 0 ||
        demandFor(rules, yearMonth, d)[p.id] != null ||
        shiftGroupDeficitPatternIds(rules, yearMonth, d, (id) => actualCountFor(id, d)).has(p.id),
    ),
  )

  // 列の見た目（改善指示書 D4）。今日は表示中の月が今月のときだけ
  const todayDay = yearMonth === currentYearMonth() ? new Date().getDate() : null
  function colClass(d: number): string {
    const w = weekdayOf(yearMonth, d)
    return [w === 6 ? 'sat' : '', w === 0 ? 'sun' : '', w === 1 ? 'week-start' : '', d === todayDay ? 'today' : '']
      .filter(Boolean)
      .join(' ')
  }
  const jobById = new Map(jobTypes.map((j) => [j.id, j]))
  /** 名前の欄に出す雇用区分・職種（正式名と短い表示）と「勤務日数/必要日数」（必要日数が無い人は日数だけ。§31） */
  function staffMeta(staff: (typeof staffList)[number]) {
    const emp = employmentTypes.find((e) => e.id === staff.employmentTypeId)?.label
    const jobList = staffJobTypeIds(staff)
      .map((id) => jobById.get(id))
      .filter((j): j is NonNullable<typeof j> => !!j)
    const jobs = jobList.map((j) => j.label).join('・')
    const row = effectiveAssignments[staff.id] ?? {}
    const work = dayList.filter((d) => patternById.get(row[String(d)] ?? '')?.isWork).length
    const target = staff.excludeFromGeneration
      ? null
      : resolveLimits(staff, employmentTypes.find((e) => e.id === staff.employmentTypeId), settings, schedule?.monthlyMaxDaysOverride?.[staff.id], days)
          .targetWorkdays
    return {
      label: [emp, jobs].filter(Boolean).join('・'),
      empShort: employmentShort(emp),
      jobShort: jobShort(jobList[0]),
      moreJobs: Math.max(0, jobList.length - 1),
      work,
      target,
    }
  }

  return (
    <>
      {staffList.length > 0 && shiftPatterns.length > 0 && (
        <div className="grid-legend no-print" aria-label="表の印の説明">
          <span className="grid-legend-item"><span className="legend-swatch legend-viol">!</span>違反（マウスを乗せると詳細）</span>
          <span className="grid-legend-item"><span className="legend-swatch legend-wish-ok" />希望休が守れている</span>
          <span className="grid-legend-item"><span className="legend-swatch legend-wish-bad" />希望休なのに勤務</span>
          <span className="grid-legend-item"><span className="legend-swatch legend-lock" />ロック（右クリックで切り替え）</span>
          <span className="grid-legend-item"><span className="legend-swatch legend-sat" />土曜</span>
          <span className="grid-legend-item"><span className="legend-swatch legend-sun" />日曜</span>
          <span className="grid-legend-item"><span className="legend-swatch legend-today" />今日</span>
          <span className="grid-legend-hint">
            クリックで選ぶ・ダブルクリックか Enter で勤務を選ぶ・Ctrl＋C／V でコピー・貼り付け・右下のつまみを引いて連続コピー・Delete で消す・Ctrl＋Z で元に戻す
          </span>
        </div>
      )}
      <style ref={hoverStyleRef} />
      {tip && (
        <div className="cell-tip no-print" role="tooltip" style={{ left: tip.left, top: tip.top }}>
          {tip.text}
        </div>
      )}
      {staffList.length > 0 && shiftPatterns.length > 0 && (
        <div
          className="grid-scroll no-print"
          ref={gridScrollRef}
          tabIndex={0}
          onKeyDown={handleGridKeyDown}
          onCopy={handleCopy}
          onPaste={handlePaste}
          style={
            fitToScreen
              ? { overflow: 'hidden', maxHeight: 'none', height: naturalSize.h ? naturalSize.h * fitScale.y : undefined }
              : undefined
          }
        >
          <div style={fitToScreen ? { transform: `scale(${fitScale.x}, ${fitScale.y})`, transformOrigin: 'top left', width: naturalSize.w || undefined } : undefined}>
          <table
            className={`shift-grid${isWeek ? ' week' : ''}`}
            ref={gridTableRef}
            onMouseOver={handleHover}
            onMouseLeave={clearHover}
          >
            <thead>
              <tr>
                <th className="namecol">職員</th>
                {visibleDays.map((d) => {
                  const w = weekdayOf(yearMonth, d)
                  return (
                    <th key={d} className={colClass(d)} data-day={d}>
                      <span className="day-num">{d}</span>
                      <span className="dow">{WEEKDAY_LABELS[w]}</span>
                    </th>
                  )
                })}
                {showSum &&
                  summaryPatterns.map((p) => (
                    <th key={p.id} className="sumcol">
                      {p.code}
                    </th>
                  ))}
                {showSum && (
                  <th className="sumcol" title="常勤換算（実労働時間 ÷ 常勤の所定労働時間）">
                    換算
                  </th>
                )}
              </tr>
              {/* 日ごとの集計は表の上（見出しと一緒に上に残る。§30）。印刷用の表は下のまま */}
              {showDailyTally && tallyPatterns.map((p) => (
                <tr key={p.id} className="tally-row">
                  <td className="namecol">{p.code} 計</td>
                  {visibleDays.map((d) => {
                    const need = demandFor(rules, yearMonth, d)[p.id]
                    const actual = actualCountFor(p.id, d)
                    if (need == null) {
                      const deficit = shiftGroupDeficitPatternIds(rules, yearMonth, d, (id) => actualCountFor(id, d))
                      return (
                        <td key={d} className={[colClass(d), deficit.has(p.id) ? 'tally-short' : ''].filter(Boolean).join(' ') || undefined} data-day={d}>
                          {actual}
                        </td>
                      )
                    }
                    return (
                      <td key={d} className={[colClass(d), actual < need ? 'tally-short' : ''].filter(Boolean).join(' ') || undefined} data-day={d}>
                        {actual}/{need}
                      </td>
                    )
                  })}
                  {showSum && summaryPatterns.map((sp) => <td key={sp.id} className="sumcol" />)}
                  {showSum && <td className="sumcol" />}
                </tr>
              ))}
            </thead>
            <tbody>
              <tr className="event-row">
                <td className="namecol">行事</td>
                {visibleDays.map((d) => {
                  const text = schedule?.events?.[String(d)] ?? ''
                  return (
                    <td
                      key={d}
                      className={[colClass(d), canEditMonth && !previewCandidate ? 'clickable' : ''].filter(Boolean).join(' ') || undefined}
                      data-day={d}
                      title={text || undefined}
                      onClick={(e) => {
                        if (!canEditMonth || previewCandidate) return
                        setEventPicker({ day: d, rect: e.currentTarget.getBoundingClientRect() })
                      }}
                    >
                      {text}
                    </td>
                  )
                })}
                {showSum && summaryPatterns.map((p) => <td key={p.id} className="sumcol" />)}
                {showSum && <td className="sumcol" />}
              </tr>
              {staffList.map((staff, r) => {
                const staffMsgs = checkResult.staffMessages[staff.id] ?? []
                const staffAssignments = effectiveAssignments[staff.id] ?? {}
                return (
                  <Fragment key={staff.id}>
                  <tr>
                    {(() => {
                      const meta = staffMeta(staff)
                      // マウスを乗せると、氏名・雇用区分・職種の正式名と違反の内容が出る（名前が長いと「…」で省略するため。§31）
                      const title = [
                        `${staff.name}${staff.active === false ? '（無効）' : ''}`,
                        meta.label,
                        meta.target != null ? `勤務日数 ${meta.work}日 ／ 必要日数 ${meta.target}日` : `勤務日数 ${meta.work}日`,
                        ...staffMsgs,
                      ]
                        .filter(Boolean)
                        .join('\n')
                      return (
                        <td className="namecol" title={title}>
                          <div className="name-line">
                            <span className="name-text">
                              {staff.name}
                              {staff.active === false && <span className="muted">（無効）</span>}
                            </span>
                            {staffMsgs.length > 0 && (
                              <TriangleAlert className="name-warn" size={14} aria-label="この職員に違反があります" />
                            )}
                            {/* 雇用区分・職種の枠は幅を決めて、無い人も同じ幅を空けて縦の列をそろえる（2026-12-09 ユーザー要望） */}
                            <span className={`name-badge emp${meta.empShort ? '' : ' blank'}`} aria-hidden={!meta.empShort}>
                              {meta.empShort}
                            </span>
                            <span className={`name-badge job${meta.jobShort ? '' : ' blank'}`} aria-hidden={!meta.jobShort}>
                              {meta.jobShort}
                              {meta.moreJobs > 0 && <span className="name-badge-more">+{meta.moreJobs}</span>}
                            </span>
                            <span className={`name-count${meta.target != null && meta.work < meta.target ? ' short' : ''}`}>
                              {meta.target != null ? `${meta.work}/${meta.target}` : `${meta.work}日`}
                            </span>
                          </div>
                        </td>
                      )
                    })()}
                    {visibleDays.map((d, c) => {
                      const patternId = staffAssignments[String(d)] ?? ''
                      const locked = !previewCandidate && (schedule?.locks?.[staff.id]?.[String(d)] ?? false)
                      const pattern = patternById.get(patternId)
                      const cellMsgs = checkResult.cellMessages[staff.id]?.[d] ?? []
                      const wish = wishDates.get(`${staff.id}_${formatDate(yearMonth, d)}`)
                      const wishBroken = !!wish && !!pattern?.isWork
                      const cellClass = [
                        'grid-cell',
                        colClass(d),
                        cellMsgs.length > 0 ? 'viol' : '',
                        wish ? (wishBroken ? 'wish-bad' : 'wish-ok') : '',
                        inRect(selRect, r, c) ? 'sel' : '',
                        focus && focus.r === r && focus.c === c ? 'sel-focus' : '',
                        fillRect && !inRect(selRect, r, c) && inRect(fillRect, r, c) ? 'fill-preview' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')
                      const title = cellMsgs.length > 0 ? cellMsgs.join('\n') : undefined
                      return (
                        <td key={d} className={cellClass} data-tip={title} data-day={d}>
                          <div className="cell-wrap">
                            <div
                              className="cell-code"
                              data-cell={`${r}-${c}`}
                              style={
                                pattern
                                  ? { backgroundColor: pattern.color, color: pattern.textColor }
                                  : undefined
                              }
                              onMouseDown={(e) => {
                                // クリックで選ぶ（Shift＋クリックで範囲を広げる）。ドラッグで範囲を選ぶ（§32）
                                if (e.button !== 0) return
                                e.preventDefault()
                                focusGrid()
                                if (e.shiftKey && anchor) setFocus({ r, c })
                                else {
                                  setAnchor({ r, c })
                                  setFocus({ r, c })
                                }
                                dragRef.current = 'select'
                              }}
                              onMouseEnter={() => {
                                if (dragRef.current === 'select') setFocus({ r, c })
                                else if (dragRef.current === 'fill') setFillTo({ r, c })
                              }}
                              onDoubleClick={() => openPickerAt({ r, c })}
                              onContextMenu={(e) => {
                                // ロックはパネルを開かず右クリックだけで切り替えられるようにする
                                if (!canEditMonth || previewCandidate) return
                                e.preventDefault()
                                void handleToggleLock(staff.id, d, locked)
                              }}
                            >
                              {pattern?.code ?? ''}
                              {isWeek && pattern && <WeekCellDetail pattern={pattern} />}
                            </div>
                            {locked && <span className="lock-dot" title="ロック中" />}
                            {cellMsgs.length > 0 && <span className="viol-mark">!</span>}
                            {canEditCells && selRect && !fillTo && selRect.r1 === r && selRect.c1 === c && (
                              <span
                                className="fill-handle"
                                title="引っ張ると、選んだ並びを縦か横に繰り返して入れます"
                                onMouseDown={(e) => {
                                  if (e.button !== 0) return
                                  e.preventDefault()
                                  e.stopPropagation()
                                  focusGrid()
                                  dragRef.current = 'fill'
                                  setFillTo({ r, c })
                                }}
                              />
                            )}
                          </div>
                        </td>
                      )
                    })}
                    {showSum && summaryPatterns.map((p) => {
                      const count = dayList.filter((d) => staffAssignments[String(d)] === p.id).length
                      return (
                        <td
                          key={p.id}
                          className="sumcol"
                          style={count && p.textColor ? { color: p.textColor, fontWeight: 700 } : undefined}
                        >
                          {count || ''}
                        </td>
                      )
                    })}
                    {showSum && <td className="sumcol">{fteFor(staff.id)?.toFixed(1) ?? ''}</td>}
                  </tr>
                  {staff.traits?.includes('生活相談員') && (
                    <tr key={`${staff.id}-secondary`} className="secondary-role-row">
                      <td className="namecol">└ 生活相談員</td>
                      {visibleDays.map((d) => {
                        const patternId = schedule?.secondaryAssignments?.[staff.id]?.[String(d)] ?? ''
                        const pattern = patternById.get(patternId)
                        return (
                          <td key={d} className={`grid-cell ${colClass(d)}`.trim()} data-day={d}>
                            <div className="cell-wrap">
                              <div
                                className="cell-code"
                                style={
                                  pattern
                                    ? { backgroundColor: pattern.color, color: pattern.textColor }
                                    : undefined
                                }
                                onClick={(e) => {
                                  if (!canEditMonth || previewCandidate) return
                                  setPicker({
                                    staffId: staff.id,
                                    day: d,
                                    rect: e.currentTarget.getBoundingClientRect(),
                                    kind: 'secondary',
                                  })
                                }}
                              >
                                {pattern?.code ?? ''}
                                {isWeek && pattern && <WeekCellDetail pattern={pattern} />}
                              </div>
                            </div>
                          </td>
                        )
                      })}
                      {showSum && summaryPatterns.map((p) => <td key={p.id} className="sumcol" />)}
                      {showSum && <td className="sumcol" />}
                    </tr>
                  )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
          </div>
        </div>
      )}

    </>
  )
}
