import type { Candidate, GenerateInput } from '../types'

/**
 * 勤務の偏り（2026-12-09 追加）。生成の対象の職員ごとに、
 * - 前後半の差: 月の前半（1〜15日）の勤務日数と「日数の割合どおりなら入る日数」との差（日）
 * - 7日の差: どの連続7日を取っても、その7日の勤務日数と「月の割合どおりなら入る日数」との差の最大（日）
 * を出し、常勤（目標日数のある区分）と非常勤ほか に分けて平均する
 */
export function biasOf(input: GenerateInput, c: Pick<Candidate, 'assignments'>) {
  const work = new Set(input.shiftPatterns.filter((p) => p.isWork).map((p) => p.id))
  const D = input.daysInMonth
  const half = 15
  const fullIds = new Set(input.employmentTypes.filter((e) => e.hasTargetWorkdays).map((e) => e.id))
  const out = { full: [] as number[], part: [] as number[], win: [] as number[], type: [] as number[], typeWin: [] as number[] }
  for (const s of input.staff) {
    if (s.excludeFromGeneration) continue
    const row = c.assignments[s.id] ?? {}
    const w = (d: number) => (work.has(row[String(d)] ?? '') ? 1 : 0)
    let total = 0
    let first = 0
    for (let d = 1; d <= D; d++) {
      total += w(d)
      if (d <= half) first += w(d)
    }
    if (total < 4) continue
    const dev = Math.abs(first - (total * half) / D)
    ;(fullIds.has(s.employmentTypeId ?? '') ? out.full : out.part).push(dev)
    let maxWin = 0
    for (let st = 1; st + 6 <= D; st++) {
      let n = 0
      for (let d = st; d < st + 7; d++) n += w(d)
      maxWin = Math.max(maxWin, Math.abs(n - (total * 7) / D))
    }
    out.win.push(maxWin)
    // 勤務の種類ごと（3回以上入っている種類）: 前後半の差と、どの連続10日でも出る差の最大（2026-12-09 追加）
    const byType = new Map<string, number[]>()
    for (let d = 1; d <= D; d++) {
      const pid = row[String(d)]
      if (pid && work.has(pid)) byType.set(pid, [...(byType.get(pid) ?? []), d])
    }
    for (const ds of byType.values()) {
      if (ds.length < 3) continue
      const f = ds.filter((d) => d <= half).length
      out.type.push(Math.abs(f - (ds.length * half) / D))
      let mw = 0
      for (let st = 1; st + 9 <= D; st++) {
        const n = ds.filter((d) => d >= st && d < st + 10).length
        mw = Math.max(mw, Math.abs(n - (ds.length * 10) / D))
      }
      out.typeWin.push(mw)
    }
  }
  return out
}

