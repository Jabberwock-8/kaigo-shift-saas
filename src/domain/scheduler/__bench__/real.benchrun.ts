/**
 * 実際の施設のデータで、勤務の偏りを測る（2026-12-09）。手元の PC の中だけで動かし、Firestore には触れない。
 * 施設のバックアップのファイル（「施設データの引っ越し」で書き出す JSON）を読み、指定の月を種を変えて生成し、
 * 今の生成（dayPickByPace=false）と直した生成（true）の偏りを比べる。採択済みの勤務表の偏りも出す。
 * 氏名は出さない（職員は雇用区分と目標日数だけで表す）。
 * 環境変数: REAL_FILE（JSON のパス）、REAL_MONTH（例 2026-12）、BENCH_SEEDS（既定5）
 */
import { readFileSync } from 'node:fs'
import { it } from 'vitest'
import { generate } from '../generate'
import { createSeededRandom } from '../random'
import { mergeGenerationConfig } from '../defaults'
import { prevMonthTail } from '../gridUtils'
import { DEFAULT_SHIFT_RULES_SETTINGS } from '../../../lib/firestore'
import type { Candidate, GenerateInput } from '../types'
import { biasOf } from './bias'

const FILE = process.env.REAL_FILE
const MONTH = process.env.REAL_MONTH ?? '2026-12'
const SEEDS = Number(process.env.BENCH_SEEDS ?? 5)

type Doc = Record<string, unknown> & { id: string }
const list = (o: Record<string, Record<string, unknown>> | undefined): Doc[] =>
  Object.entries(o ?? {}).map(([id, v]) => ({ ...v, id }) as Doc)
const dim = (ym: string) => {
  const [y, m] = ym.split('-').map(Number)
  return new Date(y, m, 0).getDate()
}
const prevYm = (ym: string) => {
  const [y, m] = ym.split('-').map(Number)
  const d = new Date(y, m - 2, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function buildInput(): { input: GenerateInput; adopted: Record<string, Record<string, string>> } {
  const j = JSON.parse(readFileSync(FILE!, 'utf8'))
  const c = j.collections
  const days = dim(MONTH)
  const sch = c.schedules?.[MONTH] ?? {}
  const prev = c.schedules?.[prevYm(MONTH)]
  const st = c.settings?.shiftRules ?? {}
  const settings = {
    ...DEFAULT_SHIFT_RULES_SETTINGS,
    ...st,
    preferredFillTimeRange: { ...DEFAULT_SHIFT_RULES_SETTINGS.preferredFillTimeRange, ...st.preferredFillTimeRange },
    monthlyLimitsDefault: { ...DEFAULT_SHIFT_RULES_SETTINGS.monthlyLimitsDefault, ...st.monthlyLimitsDefault },
  }
  const staff = list(c.staff)
    .filter((s) => s.active !== false && !s.excludeFromGeneration)
    .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))
  const wishes = list(c.leaveRequests)
    .filter((w) => String(w.date).startsWith(MONTH))
    .filter((w) => w.type === '希望休' && w.status !== 'rejected' && (w.status === 'approved' || w.priority === 'must'))
    .map((w) => ({ staffId: String(w.staffId), day: Number(String(w.date).split('-')[2]) }))
  const input = {
    yearMonth: MONTH,
    daysInMonth: days,
    staff,
    employmentTypes: list(c.employmentTypes),
    shiftPatterns: list(c.shiftPatterns),
    rules: list(c.rules).filter((r) => r.enabled),
    compatibilities: list(c.compatibilities),
    settings,
    wishes,
    lockedCells: sch.locks ?? {},
    baseAssignments: sch.assignments ?? {},
    monthlyMaxDaysOverride: sch.monthlyMaxDaysOverride,
    prevTail: prev ? prevMonthTail(prev.assignments, dim(prevYm(MONTH))) : undefined,
    config: mergeGenerationConfig(null),
  } as unknown as GenerateInput
  return { input, adopted: sch.assignments ?? {} }
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const f1 = (n: number) => n.toFixed(1)
const recommended = (cs: Candidate[]) =>
  cs.reduce((b, c) => (c.hardCount < b.hardCount || (c.hardCount === b.hardCount && c.scores.total > b.scores.total) ? c : b))

// REAL_FILE が無いとき（npm run bench）は飛ばす
it.skipIf(!FILE)('real: 実データの偏り', () => {
  const { input, adopted } = buildInput()
  const out: string[] = []
  const line = (label: string, b: ReturnType<typeof biasOf>[], extra = '') => {
    const full = b.flatMap((x) => x.full)
    const part = b.flatMap((x) => x.part)
    const win = b.flatMap((x) => x.win)
    const type = b.flatMap((x) => x.type)
    const typeWin = b.flatMap((x) => x.typeWin)
    out.push(
      `| ${label} | ${f1(avg(type))} | ${f1(Math.max(0, ...type))} | ${f1(avg(typeWin))} | ${f1(avg(full))} | ${f1(Math.max(0, ...full, ...part))} | ${f1(avg(win))} |${extra}`,
    )
  }
  out.push(`月 ${MONTH}・生成の対象の職員 ${input.staff.length}人・種 ${SEEDS}個`, '')
  out.push('| 対象 | 種類 前後半の差 平均 | 種類 前後半の差 最大 | 種類 10日の差 平均 | 日数 前後半の差 常勤 | 日数 前後半の差 最大 | 日数 7日の差 平均 | 必須違反 平均 | 総合点 平均 |')
  out.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|')
  line('採択済みの勤務表', [biasOf(input, { assignments: adopted })], ' - | - |')
  const variants = (process.env.REAL_VARIANTS ?? 'old,new').split(',')
  for (const v of variants) {
    const pace = v === 'new'
    const bs: ReturnType<typeof biasOf>[] = []
    const hard: number[] = []
    const total: number[] = []
    for (let seed = 1; seed <= SEEDS; seed++) {
      const spreadW = pace && process.env.REAL_SPREAD_W ? Number(process.env.REAL_SPREAD_W) : null
      const cfg = {
        ...input.config,
        engine: { ...input.config.engine, typeSpreadByWindow: pace },
        score:
          pace && process.env.REAL_TYPEK
            ? { ...input.config.score, spread: { ...input.config.score.spread, typeK: Number(process.env.REAL_TYPEK) } }
            : input.config.score,
        profiles: spreadW == null ? input.config.profiles : input.config.profiles.map((p) => ({ ...p, weights: { ...p.weights, spread: spreadW } })),
      }
      const pick = recommended(generate({ ...input, config: cfg, random: createSeededRandom(seed) }))
      bs.push(biasOf(input, pick))
      hard.push(pick.hardCount)
      total.push(pick.scores.total)
    }
    line(pace ? '直した生成' : '今の生成', bs, ` ${f1(avg(hard))} | ${f1(avg(total))} |`)
  }
  process.stdout.write(['', ...out, ''].join('\n'))
}, 3_600_000)
