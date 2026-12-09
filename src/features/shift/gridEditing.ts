/**
 * シフト表のマスの選択・コピー・貼り付け・フィルハンドル・消す の計画（純関数。remaining-work-design.md §32）。
 * 表示中の並び（職員の行の順・表示中の日）の上で、行番号 r・列番号 c で範囲を表す。
 */

export interface CellRect {
  r0: number
  c0: number
  r1: number
  c1: number
}

/** 2点から範囲（上下左右をそろえる） */
export function rectOf(a: { r: number; c: number }, b: { r: number; c: number }): CellRect {
  return { r0: Math.min(a.r, b.r), c0: Math.min(a.c, b.c), r1: Math.max(a.r, b.r), c1: Math.max(a.c, b.c) }
}

export function inRect(rect: CellRect | null, r: number, c: number): boolean {
  return !!rect && r >= rect.r0 && r <= rect.r1 && c >= rect.c0 && c <= rect.c1
}

export interface EditContext {
  /** 表示中の職員の行の順（職員ID） */
  rowIds: string[]
  /** 表示中の日 */
  colDays: number[]
  /** 今の勤務（職員ID → 日 → 勤務パターンID） */
  assignments: Record<string, Record<string, string>> | undefined
  /** セルのロック */
  locks: Record<string, Record<string, boolean>> | undefined
  /** 希望（却下以外）がある日か */
  hasWish: (staffId: string, day: number) => boolean
  /** その職員がその勤務を選べるか */
  canUse: (staffId: string, patternId: string) => boolean
}

export interface EditPlan {
  cells: { staffId: string; day: number; value: string | null }[]
  skipped: { locked: number; wish: number; notAllowed: number; unknown: number }
}

function emptyPlan(): EditPlan {
  return { cells: [], skipped: { locked: 0, wish: 0, notAllowed: 0, unknown: 0 } }
}

/** 1マス分を計画に足す（ロック・希望・選べない勤務は飛ばす。消すときは希望・選べない勤務の判定はしない） */
function addCell(plan: EditPlan, ctx: EditContext, r: number, c: number, value: string | null) {
  const staffId = ctx.rowIds[r]
  const day = ctx.colDays[c]
  if (staffId === undefined || day === undefined) return
  if (ctx.locks?.[staffId]?.[String(day)]) {
    plan.skipped.locked++
    return
  }
  if (value !== null) {
    if (ctx.hasWish(staffId, day)) {
      plan.skipped.wish++
      return
    }
    if (!ctx.canUse(staffId, value)) {
      plan.skipped.notAllowed++
      return
    }
  }
  plan.cells.push({ staffId, day, value })
}

/** 選んだ範囲の勤務の記号を、Excel と同じ形（タブ区切り・改行）の文字にする */
export function rectToText(
  rect: CellRect,
  ctx: Pick<EditContext, 'rowIds' | 'colDays' | 'assignments'>,
  codeOf: (patternId: string) => string,
): string {
  const lines: string[] = []
  for (let r = rect.r0; r <= rect.r1; r++) {
    const staffId = ctx.rowIds[r]
    const cols: string[] = []
    for (let c = rect.c0; c <= rect.c1; c++) {
      const pid = ctx.assignments?.[staffId]?.[String(ctx.colDays[c])]
      cols.push(pid ? codeOf(pid) : '')
    }
    lines.push(cols.join('\t'))
  }
  return lines.join('\n')
}

/** クリップボードの文字（タブ区切り・改行）を、行×列の記号にする。最後の空行は除く */
export function parseClipboardText(text: string): string[][] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.map((l) => l.split('\t').map((s) => s.trim()))
}

/**
 * 貼り付けの計画。src は行×列の記号（空は飛ばす。勤務パターンに無い記号は数えて飛ばす）。
 * 1マスだけのときは選んだ範囲全体に入れる。それ以外は選んだ範囲の左上から、表の外にはみ出す分は捨てる
 */
export function planPaste(
  src: string[][],
  selection: CellRect,
  ctx: EditContext,
  patternIdOfCode: (code: string) => string | undefined,
): EditPlan {
  const plan = emptyPlan()
  if (src.length === 0 || src[0].length === 0) return plan
  const single = src.length === 1 && src[0].length === 1
  const height = single ? selection.r1 - selection.r0 + 1 : src.length
  const width = single ? selection.c1 - selection.c0 + 1 : Math.max(...src.map((row) => row.length))
  for (let i = 0; i < height; i++) {
    const r = selection.r0 + i
    if (r >= ctx.rowIds.length) break
    for (let j = 0; j < width; j++) {
      const c = selection.c0 + j
      if (c >= ctx.colDays.length) break
      const code = single ? src[0][0] : src[i]?.[j]
      if (!code) continue
      const pid = patternIdOfCode(code)
      if (!pid) {
        plan.skipped.unknown++
        continue
      }
      addCell(plan, ctx, r, c, pid)
    }
  }
  return plan
}

/**
 * フィルハンドルの計画。source の範囲の並びを、target（source を含み、縦か横の一方に広げた範囲）の
 * source の外の部分に繰り返して入れる。空のマスは「消す」ではなく飛ばす（Excel の連続コピーに近い動き）
 */
export function planFill(source: CellRect, target: CellRect, ctx: EditContext): EditPlan {
  const plan = emptyPlan()
  const h = source.r1 - source.r0 + 1
  const w = source.c1 - source.c0 + 1
  const mod = (n: number, m: number) => ((n % m) + m) % m
  for (let r = target.r0; r <= target.r1; r++) {
    for (let c = target.c0; c <= target.c1; c++) {
      if (inRect(source, r, c)) continue
      const sr = source.r0 + mod(r - source.r0, h)
      const sc = source.c0 + mod(c - source.c0, w)
      const pid = ctx.assignments?.[ctx.rowIds[sr]]?.[String(ctx.colDays[sc])]
      if (!pid) continue
      addCell(plan, ctx, r, c, pid)
    }
  }
  return plan
}

/** 選んだ範囲を消す計画（ロック・空のマスは飛ばす） */
export function planClear(selection: CellRect, ctx: EditContext): EditPlan {
  const plan = emptyPlan()
  for (let r = selection.r0; r <= selection.r1; r++) {
    for (let c = selection.c0; c <= selection.c1; c++) {
      const staffId = ctx.rowIds[r]
      const day = ctx.colDays[c]
      if (staffId === undefined || day === undefined) continue
      if (!ctx.assignments?.[staffId]?.[String(day)]) continue
      addCell(plan, ctx, r, c, null)
    }
  }
  return plan
}

/** フィルハンドルの広げ先: 選んだ範囲から、ドラッグしている所まで、縦か横のうち遠い方に広げる */
export function fillTarget(source: CellRect, to: { r: number; c: number }): CellRect {
  const dr = to.r < source.r0 ? source.r0 - to.r : to.r > source.r1 ? to.r - source.r1 : 0
  const dc = to.c < source.c0 ? source.c0 - to.c : to.c > source.c1 ? to.c - source.c1 : 0
  if (dr === 0 && dc === 0) return source
  if (dr >= dc) return { ...source, r0: Math.min(source.r0, to.r), r1: Math.max(source.r1, to.r) }
  return { ...source, c0: Math.min(source.c0, to.c), c1: Math.max(source.c1, to.c) }
}

/** 飛ばしたマスの案内（例: 「ロック 2・希望のある日 1」）。無ければ空 */
export function skippedText(s: EditPlan['skipped']): string {
  return [
    s.locked && `ロック ${s.locked}`,
    s.wish && `希望のある日 ${s.wish}`,
    s.notAllowed && `その職員が選べない勤務 ${s.notAllowed}`,
    s.unknown && `勤務パターンに無い記号 ${s.unknown}`,
  ]
    .filter(Boolean)
    .join('・')
}
