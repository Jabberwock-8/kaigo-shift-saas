/**
 * Firestore コレクションの型定義。
 * 詳細・フィールドの意味は docs/firestore-design.md を参照。
 * Phase 1 で使うものだけを先に定義し、以降のフェーズで拡張する。
 */

/**
 * removed = 施設・ユーザー管理で削除した管理者。ログイン用アカウントは Spark プランでは画面から消せないため、
 * users は残したまま権限と所属施設を外す（firestore.rules は role == 'admin' しか権限を与えない）
 */
export type Role = 'admin' | 'staff' | 'removed'

export interface AppUser {
  email: string
  displayName?: string
  organizationId: string
  facilityIds: string[]
  primaryFacilityId: string | null
  role: Role
  linkedStaffId: string | null
}

export interface Organization {
  name: string
}

export interface Facility {
  organizationId: string
  name: string
  shortName?: string
  /** 市の提出様式（勤務形態一覧表）のサービス種別。様式のシートを選ぶのに使う（例: 障害者支援施設） */
  serviceType?: string
  /** 市の提出様式の事業所名。同じ事業所名の施設（第二恵光の男性棟・女性棟など）は1枚にまとめて出力する */
  officeName?: string
}

export interface StaffWorkConditions {
  workablePatternIds?: string[]
  ngPatternIds?: string[]
  nightShiftAllowed?: boolean | null
  nightShiftTarget?: number | null
  maxNightShiftsPerMonth?: number | null
  targetWorkdaysPerMonth?: number | null
  maxWorkdaysPerMonth?: number | null
  maxConsecutiveWorkdays?: number | null
  fixedOffWeekdays?: number[]
  notes?: string
}

/**
 * 有給休暇の残日数を計算するための設定（features/paidLeave/calcPaidLeave.ts が使う）。
 * 「基準年月時点の残日数」を起点に、以後の付与（毎年grantMonthに+grantDays）と
 * 消化（勤務パターンcategory='paidLeave'の日数）を積み上げて計算する。
 */
export interface PaidLeaveInfo {
  /** 毎年の付与月（1〜12）。null=付与なし（残日数は基準からの消化のみで減っていく） */
  grantMonth?: number | null
  /** 1回の付与日数 */
  grantDays?: number | null
  /** 残日数の基準年月（"YYYY-MM"）。この年月の消化・付与を反映する前の残日数を baselineDays に持つ */
  baselineYearMonth?: string | null
  baselineDays?: number | null
}

export interface Staff {
  name: string
  nameKana?: string
  /** 職種。兼務があるため複数持てる（例: サービス管理責任者 + 世話人） */
  jobTypeIds?: string[]
  /** 旧・単数の職種。既存データの読み取り互換のために残している。書き込みは jobTypeIds を使う */
  jobTypeId?: string
  /** 役職（管理者・統括・リーダーなど）。職種とは別軸で、表示・書類用 */
  position?: string
  employmentTypeId?: string
  active: boolean
  order?: number
  qualifications?: string[]
  traits?: string[]
  workConditions?: StaffWorkConditions
  paidLeave?: PaidLeaveInfo
  /**
   * シフト作成の対象外（施設長・看護師・事務など）。自動生成に含めず、勤務は手で入れる。
   * シフト表・TimePro貼付用・市の提出様式には出る
   */
  excludeFromGeneration?: boolean
  /** 市の提出様式（勤務形態一覧表）に出す内容。未設定の項目は雇用区分・職種・資格から自動で決める */
  report?: StaffReportInfo
}

export interface StaffReportInfo {
  /** 勤務形態 A:常勤専従 B:常勤兼務 C:非常勤専従 D:非常勤兼務 */
  workStyle?: 'A' | 'B' | 'C' | 'D' | null
  /** 様式の職種（例: 生活支援員、看護職員、サービス管理責任者） */
  jobTitle?: string | null
  /** 様式の資格（人員基準・加算上必要なもの） */
  qualification?: string | null
  /** 兼務状況（兼務先・兼務する職務）など */
  note?: string | null
}

export interface JobType {
  label: string
  shortLabel?: string
  order?: number
  color?: string
}

export interface EmploymentType {
  label: string
  order?: number
  /** true の区分は「必要勤務日数(下限)」チェックの対象になる（例: 常勤） */
  hasTargetWorkdays?: boolean
}

export type ShiftCategory =
  | 'day'
  | 'early'
  | 'late'
  | 'night'
  | 'afterNight'
  | 'off'
  | 'paidLeave'
  | 'individual'

export interface ShiftPattern {
  code: string
  label: string
  startTime?: string
  endTime?: string
  /** 中抜け（休憩）時間。開始〜終了からこの時間を差し引いたものが実労働時間になる */
  breakHours?: number
  category?: ShiftCategory
  isWork: boolean
  isNight: boolean
  isSystem?: boolean
  order?: number
  color?: string
  /** 記号の文字色（パステル背景とペアで使う） */
  textColor?: string
  /**
   * 市の提出様式に書く1日の勤務時間。未設定なら開始〜終了から休憩を引いた時間（時刻が無ければ8。常勤換算と同じ）。
   * 夜勤（16:00〜翌10:00 を8時間）と明出（8時間）のように、届出上の時間が時刻の差と違うときに使う
   */
  reportHours?: number | null
  /**
   * 自動生成の必要出勤日数の補充で後回しにする（ほかの勤務で埋まらないときだけ使う）。
   * 全員が選べるようにしてあるが、なるべく入れたくない勤務（アミティホーム寺田の B1）に使う
   */
  lowFillPriority?: boolean
}

export type RuleDaysType = 'all' | 'weekdays' | 'weekend' | 'dow' | 'dates'

export interface RuleDays {
  type: RuleDaysType
  /** dow: 0(日)〜6(土) の配列 / dates: "YYYY-MM-DD" の配列 */
  values?: number[] | string[]
}

export type RuleTargetType =
  | 'shift'
  | 'qualification'
  | 'trait'
  | 'staff'
  | 'traitPair'
  | 'shiftGroup'
  /** 生活相談員などの兼務（シフト表の兼務行）を対象にした条件。valueはshiftと同じくpatternId */
  | 'secondaryShift'

export interface RuleTarget {
  type: RuleTargetType
  /** shift/staff: id、qualification/trait/traitPairのvalue: 名称、shiftGroup: id配列 */
  value?: string | string[]
  /** traitPair のときだけ使う、もう一方のタグ名 */
  value2?: string
}

export type RuleCondType =
  | 'exact'
  | 'atLeast'
  | 'atMost'
  | 'none'
  | 'work'
  | 'off'
  | 'together'
  | 'notTogether'
  | 'atLeastGroup'
  | 'notTogetherGroup'
  | 'preferShift'

export interface RuleCond {
  type: RuleCondType
  count?: number
  /** preferShift のときだけ使う、優先する勤務パターンID */
  value?: string
}

export type RuleKind = 'hard' | 'soft'

export interface Rule {
  enabled: boolean
  kind: RuleKind
  days: RuleDays
  target: RuleTarget
  cond: RuleCond
  order?: number
}

export type CompatibilityLevel = 'double' | 'caution' | 'x'

/**
 * 職員ペアの相性。「普通(good)」は保存しない（存在しない＝普通）。
 * ドキュメントIDは staffIdA/staffIdB を昇順で連結したもの（lib/firestore.ts 参照）。
 */
export interface Compatibility {
  staffIdA: string
  staffIdB: string
  level: CompatibilityLevel
  weight?: number | null
  note?: string
}

export type LeaveRequestType = '希望休' | '有給希望' | '勤務希望'
export type LeaveRequestPriority = 'must' | 'want'
export type LeaveRequestStatus = 'pending' | 'approved' | 'rejected'

export interface LeaveRequest {
  staffId: string
  yearMonth: string
  date: string
  type: LeaveRequestType
  desiredPatternId: string | null
  priority: LeaveRequestPriority
  status: LeaveRequestStatus
  createdByUid: string
}

export type NightMode = 'ake' | 'direct'

/**
 * facilities/{fid}/settings/shiftRules。未作成なら「全て制約なし」として扱う
 * （lib/firestore.ts の fetchShiftRulesSettings が既定値を返す）。
 */
export interface ShiftRulesSettings {
  /** null = 夜勤ブロックの制約なし。'ake' = 夜→明→休／'direct' = 夜→公休 */
  nightMode: NightMode | null
  /**
   * 'ake' のとき、明の翌日を必ず公休にするか。null/未設定/true = 必ず公休（ロング夜勤 16:00〜翌9:00 など、明が勤務の運用）。
   * false = 翌日は自由（準夜勤 21:00〜翌7:00 などで、明を「明休」として休みに数える運用）
   */
  akeRequiresOffNextDay?: boolean | null
  /**
   * 'ake' のとき、夜勤の連続（夜→夜→明休）を認めるか。true なら明は連続の最後の翌日に必要。
   * 連続の上限は shiftConsecutiveCaps で決める。自動生成は連続夜勤を作らない（手入力・ロックした連続を尊重する）
   */
  akeAllowConsecutiveNights?: boolean | null
  /**
   * 夜勤の前日に入れる勤務パターンID（第二男性棟の「M3→夜勤→明出→公休」のような決まった流れ）。
   * 設定すると、夜勤の前日は必ずこの勤務になる（夜勤の連続中と、月の1日の夜勤は除く）。null/未設定なら決まりなし
   */
  nightPrecedingPatternId?: string | null
  /** direct のとき、夜勤の2日後に避ける勤務パターンID */
  nightAvoidPatternIdsAfter2: string[]
  /** patternId -> 連続日数の上限 */
  shiftConsecutiveCaps: Record<string, number>
  /** 勤務間インターバル（時間）。下回ると違反（treatRestHoursAsHardでhard/softを切替） */
  minRestHours: number | null
  preferredFillTimeRange: { start: string | null; end: string | null }
  /** null/true = 相性×を必須(hard)扱い。false = スコア減点のみ */
  treatCompatibilityXAsHard: boolean | null
  /** null/true = 休息時間不足を必須(hard)扱いにし、自動生成でも配置しない。false = 推奨(soft)のみに緩める */
  treatRestHoursAsHard: boolean | null
  maxConsecutiveWorkdaysDefault: number | null
  monthlyLimitsDefault: {
    targetWorkdays: number | null
    maxWorkdays: number | null
    maxNightShifts: number | null
    /**
     * 月の公休日数。設定すると、施設の既定の勤務日数（下限・上限とも）を「その月の日数 − 公休日数」にする
     * （30日の月は20日、31日の月は21日…）。月ごとに日数を直す手間を省くため。null/未設定なら上の固定値を使う
     */
    offDaysPerMonth?: number | null
  }
  /** 希望休（有給希望含む）の月間上限日数。null = 上限なし */
  maxWishesPerMonth: number | null
}

/** 勤務パターン1件分の TimePro-VG 表記（kotai=勤怠区分／shift=シフト区分） */
export interface TimeproPatternMapEntry {
  kotai?: string
  shift?: string
}

/**
 * facilities/{fid}/settings/timeproExport。未作成なら patternMap は空とし、
 * 画面側で勤務パターンから既定値を生成して表示する（lib/firestore.ts 参照）。
 */
export interface TimeproExportSettings {
  patternMap: Record<string, TimeproPatternMapEntry>
}

export type ScheduleStatus = 'draft' | 'confirmed' | 'archived'

export type ScheduleGenerationSource = 'manual' | 'auto'

/** 自動生成で採択した場合の記録（schedules/{ym}.generationMeta） */
export interface ScheduleGenerationMeta {
  source: ScheduleGenerationSource
  /** auto のとき採択した candidates ドキュメントID */
  candidateId: string | null
  /** 生成時に使った重み・係数のスナップショット（監査用。中身は問わない） */
  generationConfigSnapshot: Record<string, unknown> | null
  generatedAt: unknown | null
}

/** 採択は確定済みで、続きの処理を再開できる状態。 */
export interface PendingAdoption {
  candidateId: string
  candidateIds: string[]
  label?: string
  cleanupPending: boolean
  backupPending: boolean
}

/** facilityId/schedules/{yearMonth} の中身。 */
export interface Schedule {
  yearMonth: string
  daysInMonth: number
  status?: ScheduleStatus
  /** staffId -> 日(1始まりの文字列) -> shiftPatterns のドキュメントID */
  assignments?: Record<string, Record<string, string>>
  /** 生活相談員などの兼務行。staffId -> 日 -> shiftPatterns のドキュメントID（assignmentsとは独立） */
  secondaryAssignments?: Record<string, Record<string, string>>
  /** staffId -> 日 -> ロック中か */
  locks?: Record<string, Record<string, boolean>>
  /** この月だけの勤務日数上限の上書き（P5） */
  monthlyMaxDaysOverride?: Record<string, { targetWorkdays?: number | null; maxWorkdays?: number | null }>
  /** 日(1始まりの文字列) -> 行事・予定のテキスト（P5） */
  events?: Record<string, string>
  generationMeta?: ScheduleGenerationMeta
  pendingAdoptions?: Record<string, PendingAdoption>
  revision?: number
  /** 勤務表の編集ロック（月ごと・パスワード付き）。無ければ編集できる。remaining-work-design.md §17 */
  editLock?: ScheduleEditLock
}

export interface ScheduleEditLock {
  /** パスワードを PBKDF2 で変換した値（パスワードそのものは保存しない） */
  hash: string
  salt: string
  lockedByUid: string
  lockedAt?: unknown
}

/** 市の提出様式の出力設定（facilities/{fid}/settings/submission。未作成なら既定値） */
export interface SubmissionSettings {
  /** 常勤の従業者が勤務すべき時間数（週） */
  hoursPerWeek: number | null
  /** 常勤の従業者が勤務すべき時間数（月） */
  hoursPerMonth: number | null
  /** 記載する期間 */
  period: '暦月' | '４週'
}
