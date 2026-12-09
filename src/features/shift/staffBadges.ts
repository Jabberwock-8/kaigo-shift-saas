/**
 * シフト表の名前の欄に出す、雇用区分と職種の短い表示（純関数。remaining-work-design.md §31）。
 */

/** 雇用区分の1文字。「非常勤」「パート」「アルバイト」→「非」、「常勤」→「常」、どちらでもなければ頭の1文字（無ければ空） */
export function employmentShort(label: string | undefined): string {
  const l = (label ?? '').trim()
  if (!l) return ''
  if (/非常勤|パート|アルバイト/.test(l)) return '非'
  if (l.includes('常勤')) return '常'
  return l.charAt(0)
}

/** 職種の略称。設定された略称（空白は除く）があればそれ、無ければ表示名の頭の2文字 */
export function jobShort(job: { label: string; shortLabel?: string } | undefined): string {
  if (!job) return ''
  const s = (job.shortLabel ?? '').trim()
  return s || job.label.trim().slice(0, 2)
}
