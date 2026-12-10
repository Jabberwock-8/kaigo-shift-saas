import type {
  Compatibility,
  EmploymentType,
  Rule,
  ShiftPattern,
  ShiftRulesSettings,
  Staff,
} from '../../types/models'
import type { MonthlyLimitsOverride } from './limits'
import type { GenerationConfig } from './defaults'
import type { DayPatternCaps } from './caps'
import type { TraitPairBlock } from './traitPairs'
import type { GridView } from './gridRows'

export type StaffWithId = Staff & { id: string }
export type PatternWithId = ShiftPattern & { id: string }
export type RuleWithId = Rule & { id: string }
export type CompatibilityWithId = Compatibility & { id: string }
export type EmploymentTypeWithId = EmploymentType & { id: string }

/** staffId -> 日(1始まりの文字列) -> shiftPatterns のID */
export type AssignmentGrid = Record<string, Record<string, string>>

export interface CheckInput {
  yearMonth: string
  daysInMonth: number
  staff: StaffWithId[]
  employmentTypes: EmploymentTypeWithId[]
  shiftPatterns: PatternWithId[]
  assignments: AssignmentGrid
  /** 生活相談員などの兼務行（手入力のみ。自動生成は関与しない） */
  secondaryAssignments?: AssignmentGrid
  rules: RuleWithId[]
  compatibilities: CompatibilityWithId[]
  settings: ShiftRulesSettings
  /** staffId -> その月だけの勤務日数上限の上書き */
  monthlyMaxDaysOverride?: Record<string, MonthlyLimitsOverride>
  /**
   * 前月末の勤務（staffId -> { "0": 前月の最終日, "-1": その前日, … }）。月をまたぐ夜勤明け・連続勤務・休息時間の判定に使う。
   * 未設定（前月の勤務表が無い）なら前月は分からないものとして扱う
   */
  prevTail?: PrevMonthTail
  /**
   * 探索の1手で、採点と共有する勤務の読み取り（gridRows.ts。B2）。assignments・staff が同じときだけ使われる。
   * 画面からは渡さない（渡さなくても結果は同じ）
   */
  gridView?: GridView
}

/** 前月末の勤務。日は当月の1日を1として、前月の最終日を0、その前日を-1…とする */
export type PrevMonthTail = Record<string, Record<string, string>>

export interface CellViolation {
  staffId: string
  day: number
  message: string
}

/** 違反1件（§33）。職員や日に結び付かない違反では、無い方が undefined */
export interface ViolationItem {
  kind: 'hard' | 'soft'
  text: string
  staffId?: string
  day?: number
}

export interface CheckResult {
  /** staffId -> 日 -> そのセルの違反メッセージ一覧 */
  cellMessages: Record<string, Record<number, string[]>>
  /** staffId -> 月単位の違反メッセージ一覧（勤務日数の過不足など、特定の日に紐付かないもの） */
  staffMessages: Record<string, string[]>
  hard: string[]
  soft: string[]
  /** 違反ごとの必須／推奨・職員・日（一覧からそのマスへ飛ぶため。§33）。古い結果には無い */
  items?: ViolationItem[]
  hardCount: number
  softCount: number
}

// ------------------------------------------------------------------
// Phase 4d: 自動生成
// ------------------------------------------------------------------

/** canWork（配置可否判定）が参照する、生成途中のグリッドと関連データ */
export interface CanWorkContext {
  grid: AssignmentGrid
  yearMonth: string
  daysInMonth: number
  patternById: Map<string, PatternWithId>
  employmentTypeById: Map<string, EmploymentTypeWithId>
  settings: ShiftRulesSettings
  /** enabled の hard ルールのみで十分（forced-off 判定にのみ使う） */
  rules: RuleWithId[]
  compatibilities: CompatibilityWithId[]
  monthlyMaxDaysOverride?: Record<string, MonthlyLimitsOverride>
  /**
   * 前月末の勤務（staffId -> { "0": 前月の最終日, "-1": その前日, … }）。月をまたぐ夜勤明け・連続勤務・休息時間の判定に使う。
   * 未設定（前月の勤務表が無い）なら前月は分からないものとして扱う
   */
  prevTail?: PrevMonthTail
  /** 「配置しない」「N名以下」の人数上限。未設定なら上限チェックをしない */
  dayPatternCaps?: DayPatternCaps
  /** 必須の「タグのペアを同一シフトに入れない」。未設定ならチェックしない */
  traitPairBlocks?: TraitPairBlock[]
  /** 希望休の日（`${staffId}_${day}`）。ここに含まれる日には勤務を入れない。未設定ならチェックしない */
  wishDays?: Set<string>
}

export interface GenerateInput {
  yearMonth: string
  daysInMonth: number
  staff: StaffWithId[]
  employmentTypes: EmploymentTypeWithId[]
  shiftPatterns: PatternWithId[]
  /** enabled のみ渡す */
  rules: RuleWithId[]
  compatibilities: CompatibilityWithId[]
  settings: ShiftRulesSettings
  /** 当月の希望休（type=希望休）のみ */
  wishes: { staffId: string; day: number }[]
  /** schedule.locks */
  lockedCells: Record<string, Record<string, true>>
  /** ロック引き継ぎ元（現在の assignments） */
  baseAssignments: AssignmentGrid
  monthlyMaxDaysOverride?: Record<string, MonthlyLimitsOverride>
  /**
   * 前月末の勤務（staffId -> { "0": 前月の最終日, "-1": その前日, … }）。月をまたぐ夜勤明け・連続勤務・休息時間の判定に使う。
   * 未設定（前月の勤務表が無い）なら前月は分からないものとして扱う
   */
  prevTail?: PrevMonthTail
  config: GenerationConfig
  /**
   * 乱数（0以上1未満）。未指定なら Math.random。計測（npm run bench）・テストで種を固定するために渡す（B0。random.ts）。
   * 保存はしない（Firestore の項目ではない）
   */
  random?: () => number
  /** 時刻(ms)。未指定なら Date.now。テストで、時間による打ち切りを決まった回数にするために渡す */
  now?: () => number
  /** 計測用の数（npm run bench）。渡すと、探索で試した手の数を足していく（B2）。画面からは渡さない */
  stats?: GenerateStats
}

export interface GenerateStats {
  /** 局所改善（hillClimb）で評価した回数（＝試した手の数） */
  hillClimbEvaluations: number
  /** 局所改善を実行した回数（案の数） */
  hillClimbRuns: number
}

export type ScoreKey = 'fair' | 'comp' | 'wish' | 'soft' | 'interval' | 'spread'

export interface CandidateScores extends Record<ScoreKey, number> {
  total: number
}

export interface Candidate {
  profileKey: string
  label: string
  weights: Record<ScoreKey, number>
  assignments: AssignmentGrid
  scores: CandidateScores
  hardCount: number
  softCount: number
  hardViolations: string[]
  softViolations: string[]
  fulfillmentRate: number
  /** 案を作った時点の勤務表の版（revision。勤務表が無ければ0）。採択時に、その後の手直しを上書きしないか確かめる */
  baseRevision?: number
  /** 生成時の有効な希望休。未保存の旧候補は採択時に全希望休を照合する。 */
  generationWishes?: GenerateInput['wishes']
  /** 同じ生成回に保存した候補のドキュメントID。別の生成回の候補は採択後も残す。 */
  generationCandidateIds?: string[]
}
