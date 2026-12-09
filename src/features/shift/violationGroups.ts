import type { ViolationItem } from '../../domain/scheduler/types'

/**
 * 違反の一覧を職員別・日別にまとめる（純関数。remaining-work-design.md §33）。
 * 職員別: 職員の並び順。職員に結び付かない違反（日ごとの人数の条件など）は最後に「日ごとの条件」。
 * 日別: 日の順。日に結び付かない違反（勤務日数の過不足など）は最後に「月全体」。
 * 各まとまりの中は、必須を先に、元の順を保つ。
 */
export interface ViolationGroup {
  key: string
  title: string
  items: ViolationItem[]
}

export function groupViolations(
  items: ViolationItem[],
  by: 'staff' | 'day',
  staffList: { id: string; name: string }[],
): ViolationGroup[] {
  const order = (a: ViolationItem, b: ViolationItem) => (a.kind === b.kind ? 0 : a.kind === 'hard' ? -1 : 1)
  const map = new Map<string, ViolationItem[]>()
  const push = (key: string, it: ViolationItem) => {
    const list = map.get(key)
    if (list) list.push(it)
    else map.set(key, [it])
  }
  const REST = '__rest'
  for (const it of items) {
    if (by === 'staff') push(it.staffId ?? REST, it)
    else push(it.day != null ? String(it.day) : REST, it)
  }
  const groups: ViolationGroup[] = []
  if (by === 'staff') {
    for (const s of staffList) {
      const list = map.get(s.id)
      if (list) groups.push({ key: s.id, title: s.name, items: [...list].sort(order) })
    }
    // 職員の一覧に無い職員（表示外）は、職員IDのまとまりで後ろに
    for (const [key, list] of map) {
      if (key !== REST && !staffList.some((s) => s.id === key)) groups.push({ key, title: '（表示外の職員）', items: [...list].sort(order) })
    }
    const rest = map.get(REST)
    if (rest) groups.push({ key: REST, title: '日ごとの条件', items: [...rest].sort(order) })
  } else {
    const days = [...map.keys()].filter((k) => k !== REST).map(Number).sort((a, b) => a - b)
    for (const d of days) groups.push({ key: String(d), title: `${d}日`, items: [...map.get(String(d))!].sort(order) })
    const rest = map.get(REST)
    if (rest) groups.push({ key: REST, title: '月全体', items: [...rest].sort(order) })
  }
  return groups
}
