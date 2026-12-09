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

/**
 * よく使う職種名の決まった略称（略称の欄が空のときに使う。2026-12-09 ユーザー要望）。
 * 表示名にこの名前が含まれていれば使う。長い名前から順に調べる（「准看護師」が「看護師」より先）
 */
const KNOWN_JOB_SHORTS: [string, string][] = [
  ['児童発達支援管理責任者', '児発管'],
  ['サービス管理責任者', 'サビ管'],
  ['サービス提供責任者', 'サ責'],
  ['介護支援専門員', 'ケアマネ'],
  ['ケアマネージャー', 'ケアマネ'],
  ['ケアマネジャー', 'ケアマネ'],
  ['機能訓練指導員', '機能訓練'],
  ['職業指導員', '職業指導'],
  ['児童指導員', '児童指導'],
  ['生活支援員', '支援員'],
  ['就労支援員', '就労支援'],
  ['生活相談員', '相談員'],
  ['支援相談員', '相談員'],
  ['理学療法士', 'PT'],
  ['作業療法士', 'OT'],
  ['言語聴覚士', 'ST'],
  ['介護福祉士', '介護'],
  ['介護職員', '介護'],
  ['管理栄養士', '栄養士'],
  ['准看護師', '准看'],
  ['看護職員', '看護'],
  ['看護師', '看護'],
  ['栄養士', '栄養士'],
  ['調理員', '調理'],
  ['事務員', '事務'],
  ['世話人', '世話人'],
  ['保育士', '保育士'],
  ['施設長', '施設長'],
  ['管理者', '管理者'],
].sort((a, b) => b[0].length - a[0].length) as [string, string][]

/**
 * 職種の略称。設定された略称（空白は除く）があればそれ。無ければ、よく使う職種名の決まった略称、
 * それも無ければ表示名の頭の2文字
 */
export function jobShort(job: { label: string; shortLabel?: string } | undefined): string {
  if (!job) return ''
  const s = (job.shortLabel ?? '').trim()
  if (s) return s
  const label = job.label.replace(/\s/g, '')
  const known = KNOWN_JOB_SHORTS.find(([name]) => label.includes(name))
  return known ? known[1] : label.slice(0, 2)
}
