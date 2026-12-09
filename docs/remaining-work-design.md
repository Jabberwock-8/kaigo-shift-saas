# 残作業 実装設計書（Phase 4d 〜 機能パリティ完了まで）

作成日: 2026-09-14 / 作成: 設計セッション（実装は後続セッションが本書に従って行う）
前提資料: `firestore-design.md`(rev.3) / `legacy-html-analysis.md` / `feature-parity.md`

---

## 0. この文書の位置づけと絶対ルール

- **完成済みの機能（Phase 0〜4c、UI刷新）は変更しない。** 本書に「変更許可」と明記した統合ポイントのみ触ってよい。
- 実装は本書のフェーズ順に**1フェーズずつ**進め、各フェーズ完了時に
  ①ユーザーの手動確認 → ②`feature-parity.md` 更新 → ③コミット → ④`npm run deploy:dev` → ⑤ユーザーにpush依頼、
  の既存サイクルを守る。
- Firebase CLI は常に `firebase.cmd`。prod への操作は毎回ユーザー確認。dev は確認不要。
- 新規依存は **P7(Excel) の `xlsx` のみ**。それ以外のライブラリ追加は禁止（無駄の排除）。
- 生成はブラウザ内で実行する（Cloud Functions 不使用。Sparkプランのまま）。

### 完成済み（触らない）
ログイン/施設選択、マスタCRUD(職種/雇用区分/勤務パターン)、職員CRUD、
シフト表(手修正/ロック/印刷/個人別集計列/セルピッカー)、希望休、相性、条件ビルダー、
違反チェック `src/domain/scheduler/check.ts`、サイドバーUI。

---

## 1. 残作業の全体像と実装順

| # | フェーズ | 内容 | 依存 |
|---|---|---|---|
| S1 | 設定画面 | `settings/shiftRules` の編集UI + checkMonth拡張 | なし |
| 4d-1 | エンジン基盤 | `defaults.ts` / `score.ts` / `demand` / `canWork` | S1 |
| 4d-2 | 生成本体 | `generateOne` / `repair` / `hillClimb` | 4d-1 |
| 4e | 生成UI | 3案生成・比較カード・プレビュー・採択・候補の永続化 | 4d-2 |
| P5 | 表まわり小物 | 行事(events)行 / 月の上限調整 / 夜勤目標対比パネル | S1 |
| P6 | TimePro連携 | 変換表 + 2列クリップボードコピー | なし |
| P7a | Excel出力 | テンプレート生成（現データの書き出し兼用） | なし |
| P7b | Excel取込 | 解析 + 差分プレビュー + バッチ反映 | P7a |
| P8 | 週表示 | 画面の週表示 + A4縦印刷（**保留のまま。指示があれば着手**） | なし |

S1→4d-1→4d-2→4e が本線。P5/P6/P7 は本線と独立なので、ユーザーの希望順で差し込み可能。
既定の推奨順は表の上から順。

---

## 2. S1: 設定画面（`settings/shiftRules`）

### 2-1. データ
`facilities/{fid}/settings/shiftRules`（rev.3 §4 の定義どおり。未作成=全て制約なし）:

```ts
export interface ShiftRulesSettings {
  nightMode: 'ake' | 'direct' | null            // null = 夜勤ブロック制約なし
  nightAvoidPatternIdsAfter2: string[]          // direct時、夜勤2日後に避ける
  shiftConsecutiveCaps: Record<string, number>  // patternId -> 連続上限
  minRestHours: number | null                   // 勤務間インターバル（soft）
  preferredFillTimeRange: { start: string | null; end: string | null }
  treatCompatibilityXAsHard: boolean | null     // null は true 扱い（旧版既定）
  maxConsecutiveWorkdaysDefault: number | null
  monthlyLimitsDefault: {
    targetWorkdays: number | null
    maxWorkdays: number | null
    maxNightShifts: number | null
  }
}
```

- `lib/firestore.ts` に追加（変更許可）: `fetchShiftRulesSettings(fid)`（未作成なら全null既定値を返す）、
  `saveShiftRulesSettings(fid, data)`（setDoc merge:true）。
- `types/models.ts` に上記型を追加（変更許可）。

### 2-2. UI
- サイドバーに「⚙️ 設定」タブ追加（`FacilityShell` の TABS と Routes に1行ずつ。変更許可）。
- `features/settings/SettingsPage.tsx` 新規。フォームは1画面・「保存」ボタン1つ（行単位保存にしない）。
  - 夜勤明けの扱い: select（未設定/明を使う/公休に直行）。direct選択時のみ「2日後に避ける勤務」チェック群を表示
  - 勤務パターン別連続上限: パターンselect+日数+追加/削除（旧版のcapsと同じ）
  - 最低休息時間・不足補充の優先時間帯・相性×を必須扱い・施設既定の連続/月間上限
- admin以外は読み取り表示のみ（既存画面と同じ流儀）。

### 2-3. checkMonth 拡張（`domain/scheduler/check.ts` 変更許可）
`CheckInput` に `settings: ShiftRulesSettings` を追加し、以下を追加実装（全て旧版 checkMonth の移植）:

1. **夜勤ブロック**（`nightMode` 設定時のみ）
   - `ake`: 夜勤の翌日は afterNightカテゴリ、その翌日は offカテゴリ でないと hard違反。
     夜勤なしの「明」も hard違反。
   - `direct`: 夜勤ブロック終端の翌日が isWork なら hard違反（「夜勤翌日は休みが必要」）。
     翌々日が `nightAvoidPatternIdsAfter2` に含まれる勤務なら hard違反。
     連続夜勤はブロックとして1回だけ判定（旧版 checkMonth の e ループと同じ）。
2. **パターン別連続上限** `shiftConsecutiveCaps`: 超過で hard違反。
3. **休息時間** `minRestHours`: 夜勤絡み・時刻未設定ペアは対象外。
   `gap = (24 - 前日end) + 翌日start`（>24なら-24）。gap < minRest で **soft** 違反。
4. **既定値の解決**: 職員の `maxConsecutiveWorkdays` / `targetWorkdaysPerMonth` /
   `maxWorkdaysPerMonth` / `maxNightShiftsPerMonth` が null のとき settings の既定値へフォールバック。
   解決関数は `domain/scheduler/limits.ts` に新設し check と engine で共用:
   ```ts
   resolveLimits(staff, employmentType, settings, monthlyOverride?):
     { targetWorkdays, maxWorkdays, maxConsecutive, maxNights }  // 各 number | null
   ```
   - targetWorkdays は employmentType.hasTargetWorkdays が true のときのみ有効。
   - 優先順: 月別上書き(P5) → 職員 → 施設既定 → null(制約なし)。rev.3 §4-1どおり。
5. **相性×**: `treatCompatibilityXAsHard === false` のときは hard違反にしない（softにも入れない。
   スコアの comp でのみ減点）。null/true は現行どおり hard。
6. CheckInput へ `employmentTypes` と `monthlyMaxDaysOverride` も追加（4のため）。

呼び出し側の `ShiftGridPage` は settings/employmentTypes を load に追加して渡す（変更許可）。
※ checkMonth のシグネチャ変更はこのフェーズで一度に済ませ、以後凍結する。

---

## 3. 4d-1: エンジン基盤（純関数・UI非依存）

すべて `src/domain/scheduler/` 配下。React/Firestore を import しない。

### 3-1. `defaults.ts` — 旧版由来の初期係数（v1として凍結）
```ts
export const GENERATION_DEFAULTS_V1 = {
  profiles: [
    { key: 'fairness', label: '案A 公平性重視', weights: { fair: 40, comp: 20, wish: 25, soft: 15, interval: 15, spread: 15 } },
    { key: 'compat',   label: '案B 相性重視',   weights: { fair: 20, comp: 40, wish: 25, soft: 15, interval: 15, spread: 15 } },
    { key: 'leave',    label: '案C 希望休優先', weights: { fair: 20, comp: 15, wish: 50, soft: 15, interval: 15, spread: 15 } },
  ],
  score: {
    fair:     { workdaySd: 10, nightTargetDev: 12, weekendSd: 8, typeFairDev: 7 },
    comp:     { double: +2, caution: -2, x: -6 },
    interval: { penaltyPerHour: 18 },
    spread:   { overallWeight: 0.5, typeWeight: 0.5, overallK: 60, typeK: 35 },
  },
  engine: { hillClimbMs: 800, repairMaxIter: 400, groupRepairMaxIter: 100,
            nightPickTopN: 2, dayPickTopN: 3, typeCountWeight: 0.8, restPenalty: 3 },
} as const
```
`settings/generationConfig` ドキュメントが存在すればフィールド単位で上書き（deep mergeユーティリティを1つ書く）。
**generationConfig の編集UIは作らない**（当面コンソール編集で足りる。UI化は将来）。

### 3-2. 入力型（`types.ts` に追記。変更許可）
```ts
export interface GenerateInput {
  yearMonth: string
  daysInMonth: number
  staff: StaffWithId[]                    // active のみ
  employmentTypes: (EmploymentType & { id: string })[]
  shiftPatterns: PatternWithId[]
  rules: RuleWithId[]                     // enabled のみ渡す
  compatibilities: CompatibilityWithId[]
  settings: ShiftRulesSettings
  wishes: { staffId: string; day: number }[]        // 当月の希望休のみ（type=希望休）
  lockedCells: Record<string, Record<string, true>> // schedule.locks
  baseAssignments: Record<string, Record<string, string>> // ロック引継ぎ元（現在の adopted）
  monthlyMaxDaysOverride?: Record<string, { targetWorkdays?: number|null; maxWorkdays?: number|null }>
  config: typeof GENERATION_DEFAULTS_V1   // マージ済みを渡す
}

export interface Candidate {
  profileKey: string
  label: string
  weights: Record<'fair'|'comp'|'wish'|'soft'|'interval'|'spread', number>
  assignments: Record<string, Record<string, string>>
  scores: { fair: number; comp: number; wish: number; soft: number; interval: number; spread: number; total: number }
  hardCount: number; softCount: number
  hardViolations: string[]; softViolations: string[]
  fulfillmentRate: number
}
```
グリッドは既存と同じ `Record<staffId, Record<day文字列, patternId>>` を使う（新表現を作らない）。

### 3-3. `demand.ts` — 必要人数（旧 demandFor の移植）
有効な **hard** ルールのうち `target.type==='shift'` かつ `cond.type ∈ {exact, atLeast}` から
`demandFor(day): Record<patternId, number>`（同一パターン複数ルールは max）。
※ `shiftGroup/atLeastGroup` は demand に入れない（旧版同様、repairGroups で扱う）。

### 3-4. `canWork.ts` — 配置可否（旧 canWork の移植 + rev.3 対応）
`canWork(grid, staff, day, patternId, ctx): boolean`。判定順（早期return）:
1. `workablePatternIds` が非空で含まれない → 不可（空/未設定なら全パターン可。既存UIと同じ解釈）
2. 既にその日に割当あり → 不可
3. `fixedOffWeekdays` に該当曜日 → 不可
4. 「特定職員を勤務させない」hard ルール（target:staff / cond:off）該当日 → 不可
4.5. **人数上限（2026-09-17 追加。旧HTML版からの意図的な逸脱）**:
   target:shift かつ cond:none（配置しない）/ cond:atMost（N名以下）の hard ルールから
   日ごと・パターンごとの上限を作り（`caps.ts` の `buildDayPatternCaps`）、上限に達していたら不可。
   同一パターンに複数ルールがあれば min、最後に同日の `demandFor` と比較して大きい方を採用する
   （「N名以上」と「配置しない」が同居する矛盾データでは上限が必要人数まで上がり、
   従来と完全に同一の挙動になる＝充足率が下がる回帰が起きない）。
   - 逸脱の理由: 旧版は違反を作ってから hillClimb が偶然見つけたときだけ消す作りだが、
     手順8の repair は不足の補充しかせず**過剰配置を除去しない**ため取りこぼしが残り続けていた
     （アミティホーム寺田で毎回2〜4件、発生日はランダム）。`defaults.ts` の restPenalty 変更と同じ扱い。
   - `exact` の超過は塞がない（fillMinimumWorkdays の配置先が狭まり「必要出勤日数未達」に化けるため）。
     資格/特性の件数ルールも対象外（CanWorkContext に職員リストが無く型変更が要るため別フェーズ）。
   - `engine.enforceDayPatternCaps`（既定 true）で施設ごとに旧挙動へ戻せる。
   - ロック済みセルが既に上限超過の場合、その日そのパターンは全ブロックになる（checkMonth が違反として報告する）。
4.6. **タグのペアの同席禁止（2026-09-24 追加。4.5 と同じく旧HTML版からの意図的な逸脱）**:
   target:traitPair かつ cond:notTogether の hard ルールについて、配置しようとしている職員と
   同じ日・同じ勤務に、相手側のタグを持つ別の職員がすでにいれば不可（`traitPairs.ts`）。
   勤務でないパターン（公休など）は対象外。判定の意味は check.ts の evalRuleDay と揃えている。
   - 逸脱の理由: 4.5 と同じ。生成は同席を作ってから hillClimb が偶然見つけたときだけ消していた
     （アミティホーム寺田の「臼井と中野を同じ勤務帯にしない」が違反一覧に出ていた）。
     hillClimb を止めた状態で比べると、ブロック無しでは配置の段階で同席が生まれ、有りでは0件になる。
   - `together`（必ず同席）は対象外。「置かない」判定では表せないため（必要になれば別途）。
   - `engine.enforceTraitPairs`（既定 true）で施設ごとに旧挙動へ戻せる。
   - 2.5 希望休の日には勤務を置かない（2026-09-25 追加。旧HTML版からの意図的な逸脱）。旧版は不足時の最後の手段として
     希望休を崩していたが、必要出勤日数の補充（fillMinimumWorkdays）と hillClimb の同日交換には希望休の確認自体が無く、
     人手に余裕があっても希望休に勤務が入っていた。canWork で塞ぎ、canWork を通らない同日交換にも確認を足した。
     守った結果の不足は必須違反として表に出る（管理者が手で判断する）。`engine.enforceWishes`（既定 true）で旧挙動へ戻せる。
5. 夜勤ブロック（nightMode設定時のみ）:
   - direct: 前日が夜勤なら夜勤以外不可（連続夜勤は許容、上限はcapsで管理）。
     前々日が夜勤で patternId が nightAvoid に含まれる → 不可。
     夜勤を置く場合、翌日が既埋まりなら不可。
   - ake: 前日が夜勤なら不可（明はエンジンが自動でセットするため候補にしない）。
     前日が afterNight → 不可。夜勤を置く場合、翌日/翌々日が既埋まりなら不可。
6. 連続勤務: 前後の連続 work 数 + 1 が resolveLimits().maxConsecutive 超 → 不可（null なら無制限）
7. パターン別連続上限 caps 超 → 不可
8. 月間: workCount+1 > maxWorkdays → 不可 / 夜勤なら nightCount+1 > maxNights → 不可
9. 相性×（treatCompatibilityXAsHard !== false のとき）: 同日同パターンに×相手が既にいる → 不可

### 3-5. `score.ts` — 6指標採点（旧 scoreGrid の忠実移植）
係数はすべて `config.score` から。数式は旧版と同一:
- **fair** = max(0, 100 − (勤務日数SD×workdaySd + 夜勤目標乖離RMS×nightTargetDev + 土日勤務SD×weekendSd + 同条件グループ内種別SD平均×typeFairDev))
  - 夜勤目標乖離: `nightShiftTarget` 設定者のみ `sqrt(Σ(実績−目標)² / n)`
  - 同条件グループ: `workablePatternIds の日勤部分をsortしてjoin` が同じ職員同士で各種別回数のSD
- **comp**: 同日同パターンの全ペアに ◎+2/△−2/×−6 を加算（基準50）、
  `max(0, min(100, pairs ? 50 + (raw−50)×2/√pairs : 70))`
- **wish** = 守れた希望休/全希望休×100（希望なしは100）
- **soft** = softルール充足日数/対象日数×100（対象なしは100）
- **interval** = checks ? max(0, round(100 − (不足時間合計/checks)×penaltyPerHour)) : 100
- **spread** = 週ごとの稼働密度均等(overallK=60) と 種別の週分散(typeK=35, 月2回未満の種別は除外) を 0.5:0.5 合成
- **total** = round(Σ(指標×重み)/Σ重み)
- `fulfillmentRate(grid)` = Σmin(need, actual)/Σneed ×100（needなしは100）

---

## 4. 4d-2: 生成本体（`generate.ts` / `repair.ts` / `hillClimb.ts`）

`generate(input): Candidate[]` — profiles ごとに `generateOne` を実行して3案返す。
`generateOne(input, profile)` のパイプライン（旧版と同一手順）:

1. **seed**: 空グリッド作成 → `lockedCells` にある座標は `baseAssignments` の値をコピー
   → 希望休の日を offパターンで仮置き（既埋まりはスキップ）。
   - 前提: category `off` のパターン必須。nightMode='ake' なら category `afterNight` も必須。
     欠けていたら例外を投げ、UI側で「先に勤務パターンで◯◯を登録してください」と表示。
2. **夜勤割当**: 日1→末日、夜勤パターンごとに demand を満たすまで:
   - 候補 = canWork を通る職員を `nightPriority` 昇順 + 乱数タイブレークでソート
     - `nightPriority(p) = (target!=null && count<target) ? -1000 + (count - target) : count`
   - 上位 `nightPickTopN`(=2) からランダムに1人選び配置。
   - nightMode='ake': 翌日 afterNight・翌々日 off を自動セット（ロック済みセルは上書きしない）。
     'direct': 翌日 off を自動セット。null: 何もしない。
3. **日中割当**: 日ごと・日中パターンごとに demand を満たすまで:
   - 優先度 = `workCount + typeCount(そのパターン)×typeCountWeight + restPenalty(前日との休息<minRestなら+3)` 昇順+乱数
   - 上位 `dayPickTopN`(=3) からランダム。
   - **（2026-09-18/24 追加）職員ごとのルールを優先度に加減する**（`staffRuleAdjust`、重み `preferShiftWeight`=4）:
     「〜を優先」は該当勤務なら −重み・別の勤務なら +重み、「必ず勤務させる」は −重み（必須は −1000）、
     「勤務させない（推奨）」は +重み。さらに上位3人の中から選ぶ際、後押しされている人がいればその人から、
     いなければ押し下げられていない人から選ぶ（優先度を上げ下げするだけでは均等な抽選で打ち消され、
     「優先」は条件によって30日中0日、「勤務させない（推奨）」はまったく効いていなかったため）。
     上位に入るかは従来どおり勤務日数などで決まるので公平性の歯止めは残る。重み0で旧挙動。
4. **空セルを off で埋める。**
5. **fillMinimumWorkdays**: `resolveLimits().targetWorkdays` 未達の職員（hasTargetWorkdays区分のみ）に対し、
   月を7日区切りにし各週から順に off の日（ロック外・希望休外）を勤務へ振替。
   振替先パターンは `preferredFillTimeRange` に時刻が近く、同じ週で同種別が偏らないものを優先
   （旧版: `timeDistance + 週内種別使用数×1.5` 昇順）。振替は canWork を通る場合のみ。
6. **repair**（最大 repairMaxIter=400 反復・1反復1修正）: demand 不足の (日,パターン) に対し順に
   ① 休みの職員を充当（希望休の人と勤務数多い人を後回し）
   ② 同日の余剰パターンから付替え
   ③ 2手修復: 別日の余剰勤務を休に振替→空いた職員を充当
   その後 `repairGroups`（最大100反復）: shiftGroup 系 hard ルールの
   atLeastGroup 不足補充 / notTogetherGroup の後勝ち解消（旧版と同じ）。
   atLeastGroup の不足補充は次の順に試す（②③は旧HTML版からの意図的な逸脱）:
   ① 休みの職員を充当（旧版と同じ）
   ② 2手修復: 別日の余剰勤務を休に振替→空いた職員を充当（2026-09-18 追加）。
      振替元が他の atLeastGroup を割らないか `canSpare` で確認、希望休の職員は動かさない
   ③ 同日の余剰勤務から付け替え（2026-09-24 追加。repair ②と同じ考え方）: 必要人数を超えて
      入っている勤務の職員を、不足グループの勤務へ付け替える。本人の勤務の種類が変わり
      「〜を優先」を崩しやすいため最後の手段とし、崩す数が少ない職員から試す。付け替え元も `canSpare` で守る
7. **hillClimb**（時間制限 hillClimbMs=800ms）: ランダムに3種の近傍操作
   （35% 休↔勤務の日入替 / 30% 同日2人交換 / 35% 不足への充当）。
   各操作の事前ガードは旧版どおり（ロック・希望休・夜勤/明絡みはスキップ）。
   ただし「休↔勤務の日入替」だけは canWork を通らないため、3-4 の 4.5（人数上限）を
   ガード内で自前に判定する（同日2人交換はパターン別人数が不変なので不要、不足への充当は canWork 経由）。
   採用条件: `checkMonth の hardCount が減る` または `同数で total が上がる`。ダメなら巻き戻す。
   ※ 毎回フル checkMonth+score で良い（17名規模で旧版実証済み。増分計算は将来最適化）。
8. **repair 再実行** → checkMonth + score → Candidate を返す。

- 実行は同期関数でよいが、UI から呼ぶ際は `setTimeout(…, 30)` 相当で1フレーム逃してから実行
  （旧版と同じ。Web Worker は使わない＝無駄の排除。3案×0.8s 程度は許容）。
- 乱数: `Math.random()` 直使用でよい（再現性が必要になったら seed 化。今はしない）。

---

## 5. 4e: 生成UI（候補比較・プレビュー・採択）

### 5-1. データ入出力（`lib/firestore.ts` 変更許可）
- `loadGenerateInput(fid, yearMonth)`: 既存フェッチャの Promise.all + config マージ。
  wishes は `type==='希望休'` のみ day 数値に変換。
- `saveCandidates(fid, ym, candidates)`: 既存 candidates を全削除（≤3件）→ 3件 addDoc。
- `adoptCandidate(fid, ym, daysInMonth, candidate, candidateId, uid, configSnapshot)`:
  ensureSchedule 後、updateDoc で `assignments` 全置換 + `generationMeta{source:'auto', candidateId,
  generationConfigSnapshot, generatedAt}` + `updatedByUid/updatedAt` + `revision: increment(1)`。
  locks はそのまま（seed 済みなので矛盾しない）。

### 5-2. UI（`ShiftGridPage` への統合。変更許可の統合ポイント）
- ヘッダーに「⚡ パターン生成」ボタン（admin のみ）。押下で生成→ `candidates` state + Firestore 保存。
- グリッド上に `features/generate/CandidatesPanel.tsx`（新規）を表示: 3カードを横並び
  （充足率/総合/6指標/必須違反件数+先頭1件/おすすめバッジ=hardCount最少→total最大）。
  各カードに「プレビュー」「採択する」。
- **プレビュー**: `previewAssignments` state をセットし、グリッドはそれを表示・編集無効・
  バナー「プレビュー中:◯◯（未確定）[この案を採択][閉じる]」。checkMonth/集計列もプレビュー側で再計算
  （assignments を1変数に集約して渡すだけなので既存ロジックはそのまま使える）。
- **採択**: hardCount>0 なら confirm。採択後 candidates/preview をクリアし load()。
- ページ再訪時: Firestore に candidates が残っていれば「前回の生成結果を表示」リンクで復元（軽実装でよい）。

---

## 6. P5: 表まわりの小物（3点セット・1フェーズで実施）

1. **行事(events)**: `schedules/{ym}.events: Record<day, string>`。
   グリッドの曜日行の下に「行事」行を追加（旧版と同配置・印刷にも出す）。
   セルクリック→小ポップオーバー（CellPicker と同じ fixed 方式）でテキスト入力・保存は
   `updateDoc { ['events.'+day]: text || deleteField(), revision: increment(1), … }`。
2. **月の上限調整**: ヘッダーに「📅 月の上限を調整」ボタン→モーダル。
   `monthlyMaxDaysOverride: Record<staffId, {targetWorkdays, maxWorkdays}>` を編集。
   旧版同様「この月の公休数から一括計算（日数−公休数）」ボタン（hasTargetWorkdays 区分のみに適用、
   target と max の両方に同値を設定）。checkMonth / engine は S1 の resolveLimits で自動反映済み。
3. **夜勤目標対比パネル**: `nightShiftTarget` 設定者がいる場合のみグリッド上に表示。
   `実績 n / 目標 m (±差)`。差>0 は danger色、<0 は warn色（旧版同様）。

モーダルは既存に仕組みがないため、`components/Modal.tsx`（オーバーレイ+中央カード、Escで閉じる）を
1つだけ新設し、以後のモーダル（TimePro/Excel確認）でも共用する。

---

## 7. P6: TimePro-VG 連携

- `settings/timeproExport` ドキュメント: `{ patternMap: Record<patternId, {kotai: string, shift: string}> }`。
  未作成時の既定値生成は旧版踏襲: offカテゴリ→`{kotai:'公休'}`、paidLeave→`{kotai:'有給'}`、
  isWork→`{shift: code + ':' + HHMM開始 + '-' + HHMM終了}`（時刻なしは code のみ）、他→`{kotai: code}`。
- グリッドヘッダーに「📋 TimePro貼付用」→ Modal:
  職員select / 対応表の折りたたみ編集(保存でsettingsへ) / 当月日別テーブル(処理日・曜日・勤怠区分・シフト区分) /
  「勤怠区分をコピー」「シフト区分をコピー」（`navigator.clipboard.writeText`、改行区切り1列分）。
- 純ロジック（行生成）は `features/timepro/buildTimeproRows.ts` に分離（テスト可能性のため）。

---

## 8. P7: Excel 入出力（唯一の新規依存 `xlsx` を導入）

### P7a: テンプレート出力
- 旧版はテンプレを base64 内蔵していたが、新版は **SheetJS でその場生成**（無駄なバイナリ同梱を排除）。
- シート構成は旧版互換 + rev.3 変更（`legacy-html-analysis.md` §5 / firestore-design §10）:
  使い方 / 施設情報 / 勤務記号 / 職員（勤務日数は**「必要勤務日数」「最大勤務日数」の2列**）/ 条件 / 勤務実績(任意)
- 「空テンプレDL」と「現在の施設データ入りDL」の両対応（後者がバックアップ兼用。JSONエクスポートの代替として
  feature-parity の「JSONバックアップ」は本機能で充足とし 🔮→✅ に更新してよい）。
- 日本語ラベル⇔enum の対応表は `features/excel/labels.ts` に一元化（P7bと共用）。

### P7b: 取込（全置換ではなく差分反映）
1. ファイル読取→`parseTemplate.ts`: 旧版 parseExcelTemplate と同じ寛容パース+warnings[]。
   固定休み曜日列は staff.workConditions.fixedOffWeekdays へ（ルール化しない）。
2. `diff.ts`: 現Firestoreデータと突合し、勤務パターン/職員/条件を 新規/変更/削除/据置 に分類。
   照合キー: 勤務パターン=code、職員=name、条件=正規化した内容のJSON一致。
3. 確認Modal: 件数+警告一覧+分類明細。**削除は既定OFF**（チェックした項目のみ）。
   使用中パターン（assignments/workablePatternIds/rules が参照）は削除不可と表示。
4. 反映: `writeBatch`（500件で分割）。ドキュメントIDは既存維持・新規は autoId。
- 対象は常に選択中施設のみ。settings/schedules の取込は「施設情報」「勤務実績」シート分のみ。

---

## 9. P8: 週表示（2026-09-28 実装）

`ShiftGridPage` に 月/週トグル、週は7日分を広セル（名称+時刻表示）で表示、印刷は A4縦。データ・ロジック変更なし（表示だけ）。

- 週の区切りは月曜始まり・月をまたがない（`weeksOfMonth`。最初と最後の週は7日未満になりうる）。旧版の区切り方は資料に無いため、
  ユーザーに変更の余地を伝えたうえでこの形にした。月を切り替えると、今月なら今日を含む週・それ以外は第1週を開く。
- 週表示でも編集・ロック・行事・違反表示・日別集計行は月表示と同じ表を使う（表示する日を絞るだけ）。
  個人別の回数・常勤換算の列は月全体の値で、週の表に並べると誤解を招くため週表示では出さない。
- 印刷は `PrintableShiftGrid` に `days` を渡し、`@page` を後勝ちの `<style>` で A4縦に上書きする。

---

## 10. 横展開（複数施設）観点の確認

新規設計は不要。既存構造で成立していることの確認のみ:
- 施設追加 = `facilities/{newId}` 作成 + `users` の `facilityIds` に追加（施設2つ目から選択画面が自動で出る）。
- 全データ・設定・生成は施設サブコレクション内で完結。ルールも施設単位で既に分離済み。
- 新施設の初期投入は P7 の Excel テンプレートが担う（これが横展開の実務手順になる）。
- 法人横断ビュー / orgAdmin / 職員個人ログインは将来フェーズ（firestore-design §6 の案A→B移行手順どおり）。

---

## 11. 実装セッション向けメモ

- 既知の落とし穴: Firestore の orderBy は対象フィールド未設定のドキュメントを**除外**する
  （rules で踏んだ）。新クエリは equality where のみ + JS側ソートを基本とする。
- `settings/*` 読取は「未作成 = 全null既定」を返すヘルパーに寄せ、画面/エンジンに null 分岐を散らさない。
- checkMonth のシグネチャ変更は S1 の1回のみ。以後のフェーズで入力を増やさないこと
  （必要になったら設計に戻る）。
- 生成エンジンのファイルは React/Firestore を import しない（レビュー時に import 文で機械的に確認できる）。
- 各フェーズの動作確認はユーザーの手動テスト（パスワード入力を伴うため）。確認項目リストを毎回提示する。
- コミットメッセージは日本語・フェーズ名先頭の既存慣例を踏襲。

---

## 12. 施設データの引っ越し（dev → prod 移行用。2026-09-24 追加・ユーザー承認済み）

### 目的
開発環境（dev）で作り込んだ施設データを、本番環境（prod）へ**そのまま**移す。P7 の Excel は
職員名・記号で照合し直す差分取込のため、職種・相性・表示順・役職・月の上限・ロック・勤務表・希望休が移らない。
本機能はドキュメントIDを保ったまま丸ごと写すので、条件・勤務表・ロックが参照する職員IDの結びつきが崩れない。
本番開始前に何度やり直してもよい（読み込むたびにファイルの内容で置き換わる）。バックアップにも使える。

### データ
- ファイル: JSON 1つ = 1施設。`format: 'kaigo-shift-saas/facility-data'`, `version: 1`,
  `exportedAt`, `sourceProjectId`, `facility {id, name, shortName?}`, `collections {名前: {docId: data}}`。
- 対象サブコレクション: jobTypes / employmentTypes / shiftPatterns / staff / rules / compatibilities /
  settings / schedules / leaveRequests。**schedules の下の candidates（生成した案の控え）は対象外**（採択前の一時データ）。
- Firestore の Timestamp は `{"__timestamp__": {seconds, nanoseconds}}` に置き換えて書き出し、読み込み時に戻す。
  それ以外の特殊な型が見つかったら書き出しを止める（黙って壊さない）。
- `users` は写さない（環境ごとにログインアカウントが別のため）。leaveRequests.createdByUid は書き出し元の uid の
  まま写る（管理者が全員分を入力する現運用では参照しない）。

### 読み込みの手順（`lib/facilityTransfer.ts`）
1. ファイルの形式・版を検証（`lib/facilityTransferCodec.ts` の純関数。vitest で検証）。
2. `facilities/{同じID}` を作成または更新（organizationId は読み込む人の組織に置き換える）。
3. 読み込む人の `users.facilityIds` にその施設が無ければ追加（firestore.rules の書き込み権限がこれに依存するため先に行う）。
   主施設が未設定なら主施設にもする。
4. 各サブコレクションで、ファイルにある文書は丸ごと上書き（merge しない）、ファイルに無い文書は削除。
   `writeBatch` を200件ずつに分割。途中で止まってももう一度読み込めば正しい状態になる（冪等）。
- 権限は既存の firestore.rules のまま（管理者なら施設作成・自分の所属施設への書き込み・同じ組織の users 更新が可能）。
  rules の変更は不要。

### UI（`features/orgAdmin/FacilityTransferSection.tsx`。`OrgAdminPage` の末尾に1行で差し込む）
- 書き出し: 組織内の施設を選んで「書き出す」→ `施設データ_{施設名}_{YYYYMMDD}.json` をダウンロード。
- 読み込み: ファイル選択 → 施設名・書き出し元・日時・件数を表示 → 確認ダイアログ → 実行 → 結果表示。
  書き出し元と同じ環境への読み込み・既存施設の置き換えは、内容を明示して警告する。
- 所属施設が0件の管理者は `HomeGate` から「施設・ユーザー管理」へ進めるリンクを出す（本番で最初にログインした直後に必要）。

### 本番開始までの流れ（ユーザーと合意済み）
1. `npm run deploy:prod`（2026-09-24 実施済み）
2. 本番の管理者アカウント作成（Authentication。パスワードを伴うためユーザーが実施）→
   Firestore コンソールで `organizations/{id}` と `users/{uid}`（role: admin, facilityIds: []）を作成
3. dev で各施設を書き出し → prod で読み込み

---

## 13. アプリとしてのインストール（PWA。2026-09-24 追加・ユーザー承認済み）

- `public/manifest.webmanifest`（名前「SHIFT MAKER（介護シフト作成）」、短縮名「SHIFT MAKER」、`display: standalone`）と
  アイコン PNG を置き、`index.html` から読み込む。Chrome / Edge のアドレスバーの「インストール」で、デスクトップや
  スタートメニューにアイコン付きで入り、専用ウィンドウで開く。iPad・スマホは「ホーム画面に追加」。
- **Service Worker は入れない。** 現在の Chrome はインストールに必須としておらず、入れるとキャッシュのせいで
  デプロイ後も古い画面が残る問題（2026-09-24 に `firebase.json` のキャッシュ設定で解消済み）が再発しうるため。
  オフライン動作も不要（データは Firestore にあり、ネット接続が前提）。
- アイコンの図案は `scripts/build-icons.mjs` の `ART` が正本（案2「カレンダー＋文字」、ユーザー選定）。
  アプリと同じ M PLUS Rounded 1c で描くため、手元の Chrome を headless で起動して PNG を撮る（npm の追加依存なし）。
  図案を直したら `npm run icons` → 生成された PNG をコミット。
  - 角丸・四隅透明: `icons/icon-192.png` `icons/icon-512.png` `favicon-32.png` `favicon-16.png`
  - 全面塗り（OS が切り抜く）: `icons/maskable-512.png`（中身80%）、`apple-touch-icon.png`（中身90%）

## 14. 採択後の自動バックアップ（2026-09-28 追加・ユーザー要望）

- シフト表で案を「採択する」と、採択の完了後にその施設のデータを §12 と同じ形式（`exportFacilityData`）で書き出して保存する。
  「読み込む」でそのまま元に戻せる。ファイル名は `施設データ_{施設名}_{対象月}採択_{年月日_時分}.json`（上書きしない）。
- 保存先は既定でブラウザのダウンロードフォルダ。施設・ユーザー管理の「保存先フォルダを選ぶ」で指定すると、
  File System Access API（`showDirectoryPicker`、Chrome / Edge のみ）でそのフォルダへ直接書き込む。
  フォルダの指定は端末（ブラウザ）ごとに IndexedDB（`shift-maker-backup`）へ保存する。Firestore には置かない
  （フォルダはパソコンごとに違うため）。実装は `src/lib/autoBackup.ts`。
- ブラウザの制限で「ダウンロード」「ドキュメント」「デスクトップ」そのものは選べない（「システム ファイルが含まれている」
  と表示される）。選ぶ画面をダウンロードフォルダで開き（`startIn: 'downloads'`）、中に作ったフォルダを選ぶよう画面で案内する。
- フォルダへの書き込み許可はブラウザを開き直すと再確認になり、許可の確認はボタン操作の直後にしか出せないため、
  採択ボタンの処理の最初（Firestore への書き込みより前）で確認する。許可されない・フォルダが消えた等で書けないときは
  ダウンロードフォルダへ保存する。
- バックアップの失敗で採択は取り消さない（採択は先に完了している）。失敗時は手動の「書き出す」を案内する。
- 新規 npm 依存なし。firestore.rules の変更なし（読み取りは §12 の書き出しと同じ）。

## 15. 管理者の削除・招待メールの再送（2026-09-28 追加・ユーザー要望）

- **再送**: 管理者一覧の各行の「招待メールを再送」で、パスワード設定メール（sendPasswordResetEmail、日本語）を送り直す。
  メールのリンクには期限があり、期限内に設定できなかった人やパスワードを忘れた人に使う。招待と同じく使い捨ての
  セカンダリ App から送り、操作している管理者のログインには触れない。
- **削除**: Spark プランでは画面から他人のログイン用アカウント（Firebase Authentication）を消せない（Admin SDK が必要）。
  そこで users/{uid} を残したまま `role: 'removed'`・`facilityIds: []`・`primaryFacilityId: null` にする。
  firestore.rules は role == 'admin' と所属施設でしか権限を与えないため、削除された人はログインできても
  「所属施設が見つかりません」になり、データには一切触れられない。自分の users を admin に戻すことも rules で不可
  （update は操作する人が admin であることが条件）。一覧では removed を表示しない。自分自身は削除できない。
- **招待し直し**: 招待時に同じメールアドレス（大文字小文字・前後の空白は無視）の users が組織内にあれば、
  removed なら users を管理者に戻して設定メールを送る（アカウントは残っているため新規作成しない）。
  有効な管理者なら招待せず「一覧の再送を使う」よう案内する。
- firestore.rules の変更なし（既存の users の update ルールの範囲で行える）。

## 16. 市の提出様式（勤務形態一覧表）の出力（2026-10-21 追加・ユーザー要望）

- アプリの勤務表はそのままにし、シフト表に「📄 市の提出様式」を追加。岐阜市「従業者の勤務の体制及び勤務形態一覧表」
  （参考様式10・令和8年7月版。市のサイトの変更届用 `kinmu_sya_r80721.xlsx`）を `public/forms/gifu_kinmu_r80721.xlsx` に置き、
  施設のサービス種別のシートだけを残して書き込む（`src/features/submission/`）。様式の罫線・計算式・入力の選択肢を残すため
  `exceljs` を使う（`xlsx` の無料版は書式を保てない）。exceljs は大きいので出力するときだけ読み込む。
- 書き込むもの: 年月・事業所名・記載する期間（暦月／４週。様式の選択肢は「歴月」表記）・予定／実績・常勤の勤務時間（週・月）、
  職員ごとに職種・勤務形態（A〜D）・資格・氏名・日ごとの勤務時間・兼務状況。合計・週平均・常勤換算・必要な配置数は様式の計算式に任せる。
  利用者の区分・人数の欄は空けて、Excel で手入力してもらう。
- 日ごとの時間は勤務パターンの「届出時間」（`reportHours`）。未設定なら開始〜終了から休憩を引いた時間（時刻が無ければ8）。
  有給は「休」（様式の注意書き）、公休・明休は空欄。夜勤と明出は各8時間（法人の書式と同じ。ユーザー決定）。
- 職員の欄は20行（11〜30行目）しかないため、足りないときは行を足す。共有の計算式を個別の式に直したうえで、
  職員の欄全体（11〜30行目）を指す範囲は終わりを伸ばし、30行目より下を指す参照・結合・入力の選択肢・印刷範囲をずらす。
  別シート（選択肢）への参照は変えない（`shiftFormula`）。
- 施設の設定: サービス種別（様式のシート。施設名の横に表示）と事業所名を、施設・ユーザー管理の施設の ✎ で入れる。
  **同じ事業所名の施設は1枚にまとめる**（第二恵光の男性棟・女性棟）。職員は様式の注意書きどおり職種ごとにまとめる
  （管理者・サービス管理責任者が先）。常勤の勤務時間などは出力画面で入れ、施設の `settings/submission` に覚える。
- 職員の設定: 勤務形態（未設定なら雇用区分から A／C）・様式の職種（未設定なら職種）・資格（未設定なら資格欄）・兼務状況。
  あわせて「シフト作成の対象外」（`excludeFromGeneration`）を追加。施設長・看護師・事務などを登録し、勤務は手で入れる。
  自動生成の入力から外し、生成した案には手で入れた勤務を残す。違反チェックの個人の決まり（日数・連続など）も見ない。
  シフト表・TimePro貼付用・市の提出様式には出る。
- 施設データの引っ越しでサービス種別・事業所名も運ぶ。
- 新しい依存: `exceljs`（様式の書式を保って書き込むため）、開発用に `@types/node`（テストで様式ファイルを読むため）。

## 17. 勤務表の編集ロック（月ごと・パスワード付き。2026-10-29 追加・ユーザー要望）

作成済みの勤務表を、ほかの人（動作確認中の自分も含む）がうっかり変えないようにする。ユーザー決定（3点とも推奨案）:

- **止める操作**: その月の変更をすべて（勤務の手入力・兼務行・セルのロック・自動作成と採択・行事・月の上限調整）。
  見る・印刷・Excel/市の様式/TimePro の出力はできる。TimePro の対応表など施設の設定はロックの対象外
- **直すとき**: パスワードで「一時解除」。そのシフト表を開いている間だけ変更でき、ほかの月・画面に移るか再読み込みするとロックに戻る。
  一時解除中に「ロックを外す」を押すと、ロック自体を消す
- **忘れたとき**: 施設・ユーザー管理の「勤務表のロック解除」から、パスワードなしで解除できる（自分の所属施設だけ。勤務表の書き込みは所属施設の管理者に限られるため）

実装:
- `schedules/{ym}.editLock = { hash, salt, lockedByUid, lockedAt }`。パスワードは保存せず、ソルト付き PBKDF2（SHA-256・10万回）の値だけ（`src/lib/editLock.ts`）。
  パスワードは4文字以上で、操作する職員が自由に決める
- ロックをかける・外す操作は勤務表の内容を変えないので `revision` を上げない（採択時の確認が出ないように）
- 画面側で止める仕組みで、firestore.rules は変えていない。Firestore を直接操作できる人は止められない（誤操作の防止が目的）
- 制約: ほかの人がロックをかけた時点で、すでにシフト表を開いていた人の画面は、再読み込みや次の操作による読み込みまでロックを知らない
- 施設データの引っ越し・バックアップには `editLock` も含まれる（読み込むとロックも戻る）

## 18. 改善指示書 A1〜A6（不具合・事故の予防。2026-11-12 追加・ユーザー指示）

元の指示は `docs/改善指示書-2026-11-12.md` §1。§0.5（入力済みのデータを壊さない決まり）を全項目に適用する。
データの形は変えない（新しい項目なし・一括の書き換えなし・ID の作り方そのまま）。

- **A1 ダークモード**: `App.css` の `@media (prefers-color-scheme: dark)` 3か所を削除（`index.css` で明るい配色に固定済みのため）。
- **A2 無効にした職員の表示**: `src/lib/staffUtils.ts` に「その月に表示する職員」を決める関数を置く
  （有効な職員＋その月の通常行・兼務行に1日でも入力がある無効の職員。並び順は従来どおり）。
  - 使う所: シフト表（画面・違反チェック・日別集計・印刷・Excel出力・TimePro）と市の提出様式。
    希望休・有給休暇・相性・月の上限の画面は従来どおり有効な職員だけ。
  - 画面の名前の横に「（無効）」を出す（職員画面の表記に合わせる）。印刷・出力の名前には付けない。
  - 違反チェック・日別集計にも含める（実際に勤務した人を数えないと、過去の月に誤った人数不足が出るため）。
    そのため、無効の職員に入力がある月だけ、違反の件数が以前と変わることがある。
  - 自動生成の対象には入れない（従来どおり）。採択で勤務表を置き換えるとき、生成の対象外の職員
    （無効・削除済み・シフト作成の対象外）の入力は、案を作った時点の勤務表からそのまま残す
    （従来は「シフト作成の対象外」だけを残しており、月の途中で無効にした職員の入力が採択で消えていた）。
  - 職員の削除: 削除前に全月の勤務表を読み、通常行・兼務行に入力があれば削除せず「無効にする」を案内する。
    読み込みに失敗したら削除しない。
- **A3 使用中の勤務パターン**: `src/features/masters/patternUsage.ts` に参照の判定を置く。
  Excel 取込の判定（職員の「可能な勤務」・条件）は同じ関数を使い、結果は従来と同じにする（§0.5 の 13）。
  勤務パターン画面の削除は、それに加えて 職員の「不可の勤務」・兼務の条件・設定（夜勤の前日の勤務・夜勤2日後に避ける勤務・
  連続の上限）・全月の勤務表（通常行・兼務行）・勤務希望 を調べ、使われていれば削除せず使用箇所を表示する。読み込みに失敗したら削除しない。
- **A4 編集ロックの確認を書き込み側でも行う**: `lib/firestore.ts` の
  `setAssignment`・`setSecondaryAssignment`・`setLock`・`clearAllLocks`・`setEvent`・`saveMonthlyMaxDaysOverride`・`adoptCandidate` を、
  1回のトランザクション（読んでから書く）にする。`editLock` があり、呼び出し側が一時解除中でなければ `ScheduleLockedError` を投げる。
  - 書き方は従来どおり項目指定（`assignments.職員ID.日` など）。全体の置き換えにしない。`revision` を +1 する動きも同じ。
  - 勤務表が無い月は、従来の「空の表を作る→更新」と同じ内容（revision 2）を1回で書く。
  - 画面はエラーを受けたら読み込み直してから「この月はロックされています」と出す（読み込み直しで消えないよう、表示は読み込みの後）。
- **A5 試験用の環境の表示**: 接続先が dev（`kaigo-shift-saas`）のときだけ、画面の上に帯を出し、サイドバーの色を変える。印刷には出さない。
- **A6 エラー境界**: `main.tsx` で全体を包み、描画中のエラーで白い画面にせず、案内・エラー内容・再読み込みボタンを出す。

## 19. 改善指示書 C1 まとめて入力（2026-11-12 追加・ユーザー指示）

元の指示は `docs/改善指示書-2026-11-12.md` §3 C1。§0.5 の 6〜8・10 を守る。データの形は変えない。

- 場所: シフト表の「⚙ その他」→「✏ まとめて入力」（管理者・その月を変更できるときだけ。プレビュー中は不可）。
- 選ぶもの: 職員（複数。表に出ている有効な職員だけ。「シフト作成の対象外を全部」の一括選択あり）・
  曜日（平日＝月〜金／土日／曜日指定）・期間（○日〜○日。既定は月全体）・勤務パターン（1つ）。
  祝日の情報はアプリに無いので、平日に祝日も含まれる（画面に書く）。
- 入れるマス: 通常行の**空いているマスだけ**。次は飛ばす: 入力済み・セルのロック済み・その日に希望（希望休・有給希望・勤務希望の
  いずれか。却下を除く）がある日・その職員の「可能な勤務」に無いパターン（`optionsFor` と同じ判定）。
  兼務行は対象外。
- 確認: 実行前に「○名・○マスに入れます」と、飛ばすマスの内訳を表示し、ボタンで実行する。
- 書き込み: `lib/firestore.ts` の `fillEmptyAssignments`。1回のトランザクションで、最新の勤務表を読み、
  **その時点でも空いていてロックされていないマス**だけを `assignments.職員ID.日` の項目指定でまとめて書き、revision を1回だけ +1。
  編集ロックの確認は A4 と同じ（`ScheduleLockedError`）。途中で止まって半端に残ることはない（全部書くか、何も書かない）。
  ほかの人が先に入れたマスは上書きせず、実際に入れた件数を返して画面に出す。
- 対象マスの計算は純関数 `src/features/shift/bulkFill.ts`（テスト付き）。

## 20. 改善指示書 B0 計測の土台（2026-11-13 追加・ユーザー指示）

元の指示は `docs/改善指示書-2026-11-12.md` §2 B0。B1〜B5 で生成を直すとき、良くなったかを数字で比べるための準備。
画面の動き・保存するデータは変えない（生成は採択まで勤務表を変えない、§0.5 の 11）。

- **乱数と時計の差し替え**: `GenerateInput` に任意の `random`（0以上1未満）と `now`（ms）を追加（`src/domain/scheduler/random.ts`）。
  未指定なら従来どおり `Math.random`・`Date.now`。画面からは渡さない。Firestore には保存しない。
  - 種付き乱数は mulberry32（`createSeededRandom(seed)`）。
  - 比較関数に `Math.random() - 0.5` を混ぜていた並べ替え4か所（必要出勤日数の補充・夜勤割当・日中割当・修復2か所）は、
    「先にシャッフル → 安定した並べ替え」に置き換えた。同点を乱数で並べる性質は同じ（実行環境の並べ替え方に左右されなくなった）。
- **再現性テスト**: `__tests__/seededRandom.test.ts`。種と「呼ぶたびに1ms進む時計」を渡すと、4施設とも3案が毎回同じになる。
- **架空の4施設**: `__tests__/fixtures/facilities.ts`。実名・実データは入れていない。形だけをまねた仮の人数・必要数。
  夜勤→公休直行／明出→公休＋夜勤前日M3／明出→公休＋男女別／明休＋B1後回し。推奨（soft）の人数条件を入れ、差が出る厳しさにした。
- **`npm run bench`**: `vitest.bench.config.ts` で `src/**/*.benchrun.ts` だけを実行（通常の `npm test` には入らない）。
  種1〜10で `generate()` を回し、各回の「おすすめ」案（必須違反が少ない → 総合点が高い。画面と同じ選び方）の数字を、
  施設ごとに平均と最悪値で表にする。結果は画面と `bench-results/`（Git 対象外）に出る。
  時間で打ち切る処理は実際の時計で動くので、比べるときは同じ PC で回す。`BENCH_SEEDS`・`BENCH_ONLY` で絞れる。

### 基準値（2026-11-13・この PC・種10個。B1 以降はこの数字と比べる）

| 施設の形 | 必須違反 平均 | 必須違反 最悪 | 推奨未達 平均 | 推奨未達 最悪 | 総合点 平均 | 総合点 最低 | 充足率% 平均 | 充足率% 最低 | 1回の秒数 平均 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 夜勤→公休直行 | 0.0 | 0 | 13.5 | 17 | 81.6 | 74.0 | 100.0 | 100.0 | 2.4 |
| 明出→公休＋夜勤前日M3 | 0.0 | 0 | 10.9 | 15 | 85.3 | 83.0 | 100.0 | 100.0 | 2.4 |
| 明出→公休＋男女別 | 0.0 | 0 | 7.2 | 9 | 89.3 | 89.0 | 100.0 | 100.0 | 2.4 |
| 明休＋B1後回し | 0.0 | 0 | 0.8 | 2 | 83.7 | 82.0 | 100.0 | 100.0 | 2.4 |

- 必須違反は人数を減らしても0のままだった（今の生成は必須条件に強い）。必須違反は「悪くならないこと」の確認に使い、
  改善の比較は主に推奨未達・総合点の平均と最悪値で行う。
- 1回の秒数は3案分（1案あたり約0.8秒の探索が中心）。B2 の「手数」は、着手時に探索の回数を数える仕組みを足して測る。

## 21. 改善指示書 B1 生成を裏で動かす（Web Worker 化）（2026-11-19 追加・ユーザー指示）

元の指示は `docs/改善指示書-2026-11-12.md` §2 B1。生成中に画面が固まらないようにし、進み具合と中止を出す。
生成の中身（`src/domain/scheduler/`）と、結果の形（`Candidate[]`）・保存（`saveCandidates`）・採択は変えない（§0.5 の 11）。

- `src/features/generate/generate.worker.ts`: 入力（`GenerateInput`）を受け取り、`config.profiles` の順に `generateOne` を実行する。
  各案の前に「何案目か」を送り、終わったら3案をまとめて返す（`generate()` と同じ順・同じ処理）。中身は `runProfiles.ts` の純関数。
- `src/features/generate/runGenerate.ts`: 画面から呼ぶ入口。Worker で動かし、進み具合を知らせ、中止（`AbortSignal`）で Worker を止める。
  Worker が作れない・読み込めない環境では、従来どおり画面と同じ所で動かす（各案の間で一息つき、中止も各案の間で効く）。
  関数（`random`・`now`）は Worker に送れないので外す（画面からは渡していない）。
- 画面: ボタンが「案A 作成中…（1/3）」になり、横に「中止」。中止すると何も保存しない（勤務表・前回の案はそのまま）。
  月・施設を移ったときは自動で中止する（古い月の案が新しい月の画面に出ないように）。
  生成中も表は操作できる。生成中に勤務表を直した場合は、従来の採択時の確認（版の違い）で知らせる。
  生成中は、表示中の古い案の「採択する」を押せない（作成が終わるか中止してから。2026-11-19 dev 確認時に追加）。

## 22. 改善指示書 B2 探索の1手を軽くする（2026-11-19 追加・ユーザー指示）

元の指示は `docs/改善指示書-2026-11-12.md` §2 B2。**計算の結果は変えず、同じ処理を速く書き直した**（案の中身の決まり方は従来と同じ）。

やったこと（プロファイルで重い所から順に。1つずつ、直す前と結果が同じかを確かめた）:
1. 曜日を月ごとの表にした（`dateUtils.weekdayOf`。毎回 Date を作っていたのが全体の約28%）。時刻の読み取りも覚えておく（`parseTimeToHours`）。
2. 相性の採点で、毎日全員の組み合わせを調べるのをやめた（同じ勤務の人数から組の数を数え、相性が登録された組だけ調べる）。
3. ルールの説明文は、違反があったときだけ作る（`evalRuleDay`）。
4. 勤務の読み取りを「職員ごとの日の並び」にし、日ごと・勤務ごとの人数の表を作って、違反チェックと採点で共有する
   （`src/domain/scheduler/gridRows.ts`。`CheckInput.gridView`・`scoreGrid` の4つ目の引数は任意。画面からは渡さない）。
5. 探索で、必須違反が増えた手は採点せずに戻す（採点しても採らないので判定は同じ）。
6. 連続日数の上限の勤務の一覧を、日ごとに作り直さない。

確かめ方:
- 直す前のコードと、ランダムな勤務表1,600枚（4施設×400枚・相性の重複や職員にいない人を含む）の違反チェック全体・6指標の採点、
  種と時計を固定した生成結果（4施設×3案）を JSON で突き合わせ、**完全に一致**（一時的な比較。コミットしていない）。
- 同じ性質を `__tests__/fastEval.test.ts` に残した（曜日の表＝Date、読み取り＝直接引く、共有あり＝なし、相性の採点＝直す前の書き方の写し）。
- 改善指示書の「件数だけ数える別の評価を作り、`checkMonth().hardCount` と一致を確かめる」は、別の評価を作らず
  `checkMonth` 自体を速くしたので不要になった（2つの実装がずれる心配が無い）。

結果（この PC。種10個。§20 と同じ物差し）:

| 施設の形 | 1回の評価（直す前→後） | 探索の手数（1案。直す前→後） | 倍率 |
|---|---:|---:|---:|
| 夜勤→公休直行 | 517→約90 μs | 1,533→6,594 | 4.3倍 |
| 明出→公休＋夜勤前日M3 | 388→約75〜95 μs | 2,002→8,602 | 4.3倍 |
| 明出→公休＋男女別 | 617→約115〜150 μs | 1,177→4,732 | 4.0倍 |
| 明休＋B1後回し | 327→約70 μs | 2,690→11,729 | 4.4倍 |

- **完了条件の「5倍以上」には届いていない（約4.0〜4.4倍）。** 残りの手は、動かしたマスに関係する所だけ数え直す差分評価（指示書の4）。
- 案の質（必須違反・推奨未達・総合点）は、手数が増えても計測のぶれの範囲で変わらなかった（必須違反は0のまま悪くならない）。
  今の探索（よくなる手だけ採る）は早めに行き止まりに着いていると見られ、質を上げるには B3（作り直して良い方を残す）や
  B5（受け入れ方の改良）が効く見込み。速くなった分は、それらで使える持ち時間が増える。

## 23. 改善指示書 B3 時間いっぱい作り直して良い方を残す（2026-11-19 追加・ユーザー指示）

元の指示は `docs/改善指示書-2026-11-12.md` §2 B3。1案あたりの持ち時間の中で `generateOne` を何度か実行し、
**必須違反が少ない → 総合点が高い**（同じなら先に作った方）でいちばん良いものを残す（`src/domain/scheduler/generateBest.ts`）。

- 持ち時間: `config.engine.candidateTimeBudgetMs`（既定 5000ms。指示書の例どおり）。`settings/generationConfig` の
  `engine.candidateTimeBudgetMs` で施設ごとに上書きできる（未設定なら既定値。0 にすると従来どおり1回だけ作る）。
  データの形は変えない（設定に任意の項目が1つ増えるだけ。採択時の `generationConfigSnapshot` にもこの値が入る）。
- 打ち切り方: 最低1回は作る。1回終わるごとに「経過時間＋直前の1回の時間」が持ち時間を超えるなら止める（持ち時間を大きく超えないため）。
- 3案それぞれに持ち時間を使うので、生成全体は最大で約15秒になる（B1 で画面は固まらず、進み具合と中止がある）。
  進み具合は「案A … 作成中…（1/3・2回目）」のように何回目かも出す。
- 案の形（`Candidate`）・保存・採択は変えない。生成は採択まで勤務表を変えない（§0.5 の 11）。

結果（この PC。種10個。§20 の B0 基準値と比べる。持ち時間5秒で1案あたり約6回作り直し）:

| 施設の形 | 推奨未達 平均（B0→B3） | 推奨未達 最悪 | 総合点 平均 | 総合点 最低 | 必須違反 |
|---|---:|---:|---:|---:|---:|
| 夜勤→公休直行 | 13.5→13.2 | 17→16 | 81.6→82.9 | 74→79 | 0→0 |
| 明出→公休＋夜勤前日M3 | 10.9→7.6 | 15→10 | 85.3→86.8 | 83→86 | 0→0 |
| 明出→公休＋男女別 | 7.2→4.9 | 9→6 | 89.3→90.0 | 89→89 | 0→0 |
| 明休＋B1後回し | 0.8→0.1 | 2→1 | 83.7→84.9 | 82→84 | 0→0 |

- 4施設とも、推奨未達と総合点の平均・最悪値が良くなった（悪くなった値は無い）。特に最悪値（運の悪い回）が減った。
- 必須違反は B0 の時点で0のため、完了条件の「必須違反の平均・最悪値が改善」は確かめようが無い（0のまま悪くならない）。
- 生成全体の時間は約2.4秒 → 約14.5秒（3案×持ち時間5秒）。長いと感じる施設は `engine.candidateTimeBudgetMs` で短くできる。

## 24. 改善指示書 D1 配色と部品の土台（見た目は変えない下準備）（2026-11-19 追加・ユーザー指示）

元の指示は `docs/改善指示書-2026-11-12.md` §4 D1。**画面の見た目は1画素も変えない**ことを条件に、次の見た目の刷新（D2〜D6）の土台を作る。
保存処理・画面の動きには触らない（CSS と、TSX の色の直書き3か所だけ）。

- `src/styles/tokens.css`: 色・角の丸み・影を CSS 変数にまとめる（役割の名前。例: `--color-primary`、`--color-border`、`--radius-md`、`--shadow-modal`）。
  値は今の色と同じにする。`App.css`・`index.css` の色の直書きを変数に置き換え、変数の定義以外に色を書かない。
  - 勤務パターンの色（施設ごとに保存しているデータ・`lib/palette.ts` の選択肢）は対象外（データであってデザインの色ではない）。
  - 余白は値の種類が多く、置き換えると見た目が変わる危険が大きいので、変数（`--space-*`）は用意するが既存の置き換えはしない（D4 で整える）。
- ボタンの4種類（主＝緑の塗り／通常／文字だけ／危険）は `src/styles/components.css` に `.btn` `.btn-primary` `.btn-ghost` `.btn-danger` として用意する。
  今あるボタンは置き場所ごと（ツールバー・一覧・案のカードなど）に見た目が違い、付け替えると見た目が変わるため、
  付け替えは見た目を変える D4（と D5・D6）で画面ごとに行う。
- `App.css` を画面ごとのファイル（`src/styles/*.css`）に分け、`App.css` は読み込む順番だけを書く（順番は今の並びのまま。後の規則が勝つ仕組みを変えない）。
- 確かめ方: 置き換え後の CSS の変数を値に戻した文章が、置き換え前と**文字単位で同じ**こと、分けたファイルを順につないだものが
  置き換え後の App.css と同じことを、スクリプトで確かめる（ログイン後の画面はこちらで見られないため、見比べの代わり）。

結果（2026-11-19）:
- 色44種類・角の丸み6種類・影4種類を `tokens.css` の変数にした（余白の変数6つは定義だけ）。CSS の色の直書きは変数の定義以外に0件。
  TSX の直書き3か所（勤務パターンに色が無いときの既定の色）も変数にした。
- `App.css`（1,775行）を15のファイルに分けた（base / layout / masters / shift-grid / compatibility / rules / print / night-panel /
  shell / modal / violations / staff / generate / org-admin / misc）。`App.css` は読み込む順番だけ。
- 確かめたこと: ①置き換えた CSS の変数を値に戻すと置き換え前と文字単位で一致 ②分けたファイルをつなぐと置き換え後の App.css と一致
  ③直す前と後でビルドした CSS を規則ごとに突き合わせ、261規則すべてで宣言の中身が同じ（違いは縮小処理による並び順・表記だけで、
  `border`／`border-radius`、`outline`／`outline-offset` のように互いに上書きしない組み合わせ、
  斜線模様の `色 6px 7px` と `色 6px, 色 7px` の同じ意味の書き方）④ログイン画面の色・角丸の計算値が以前と同じ。
- ログイン後の画面は、こちらでは見ていない（③で全規則を確かめた代わり）。


## 25. 改善指示書 D2・D3 線のアイコンとサイドバーの整理（2026-11-19 追加・ユーザー了承）

完成イメージ（非公開の Design ページ。2026-11-19 にユーザーへ提示）のうち、**案1「今の方向を磨く」**でユーザーが了承した。
D2〜D4 はこの見た目で作る（余白をゆったり・枠線を減らして影と面で区切る・勤務記号は同じ色味の濃淡・日付は丸い札・今日は緑の札）。
D2・D3 を先に1つのフェーズとして行い、D4（シフト表）と D7（ファイルの分割）は次のフェーズで行う。

- **新しい依存 `lucide-react`（1.68.0 に固定）**: 線のアイコン集。理由: 絵文字は Windows で重く見え、大きさ・色が揃わないため（指示書 D2）。
  React の部品として読み込み、使うアイコンだけがビルドに入る。公開から2週間以上たった版を選んだ（1.68.0 は 2026-11-04 公開）。
- **D2**: サイドバー・シフト表のツールバーとメニュー・画面の見出しやボタンの絵文字を、線のアイコン（`aria-hidden`、文字のラベルはそのまま）に置き換える。
  勤務表のマスの中の印（違反の「!」・希望休の「★」など）と、印刷・出力の中身は変えない。
- **D3**: サイドバーを3つのまとまりに分ける（毎月の作業: シフト表・希望休・有給休暇／施設の設定: 職員・相性・条件・勤務パターン・職種・雇用区分・設定／
  データ: Excel入出力・旧データ取込）。幅を広げて「アイコン＋文字」を横並びにし、選択中は薄い緑の面＋濃い緑の文字。
  左上のボタンで折りたたむとアイコンだけ（マウスを乗せると名前）。広げた・たたんだは、その PC のブラウザに覚えておく（`localStorage`。読めなければ広げた状態）。
  **行き先・URL は今と同じ**。施設・ユーザー管理とログアウトは下段のまま。試験用（dev）のときのサイドバーの色は今のまま。
- 保存処理・データには触らない。

## 26. 改善指示書 D7 ShiftGridPage.tsx を分ける（2026-11-19 追加）

動きを変えずに、1,448行のファイルを次の6つに分けた（行の中身は変えずに移しただけ）。
- `useShiftGrid.ts`: 状態と処理（読み込み・1マスの保存・ロック・行事・月の上限・まとめて入力・生成・採択・表の高さ合わせ）。約760行
- `ShiftToolbar.tsx`: 見出しとツールバー・メニュー・週の切り替え
- `ShiftStatusArea.tsx`: 表の上の案内（編集ロック・生成の結果と案・プレビュー・夜勤回数・違反）
- `ShiftGridTable.tsx`: 表の本体
- `ShiftGridOverlays.tsx`: マスの選択パネル・各モーダル
- `ShiftGridPage.tsx`: 上の部品を並べるだけ（印刷用の表と表の下の説明）

確かめ方: 移す前のファイルと、フックの中身・画面の部分（774行）・週表示の部品が、順番も含めて1行も違わないことをスクリプトで確認。
保存処理の呼び方（1マスの入力・ロック・行事・月の上限・採択）は移す前と同じ（§0.5 の 19）。
目安の「1ファイル400行以内」は、`useShiftGrid.ts` だけ超えている（状態と処理が互いに参照し合っており、さらに分けると動きを変える危険があるため、今回は分けない）。

## 27. 改善指示書 D4 シフト表を読みやすくする（2026-11-19 追加・案1でユーザー了承）

- 土曜・日曜の**列全体**に薄い色（土＝青み、日＝赤み）。今日の列（表示中の月が今月のときだけ）は左右を緑の線で囲み、見出しは緑の札。
- 週の区切り（月曜の左）の線を少し濃く。罫線は少し薄く。
- マウスを乗せた行（CSS の `tr:hover`）と列（`data-day` を持つマスに色を付ける `<style>` の中身だけを書き換える。表は描き直さない）を薄い緑に。
- 名前の欄: 名前の右に「勤務日数/必要日数」（必要日数の無い人・シフト作成の対象外の人は「◯日」）、下に「雇用区分・職種」。足りない人は茶色。
- ツールバー: 「◀ 2026年11月 ▶」をひとまとまりに、見出しは「シフト表」。左に月・表示の切り替え、右にロック・出力・その他、右端に「パターン生成」（緑の主ボタン）。
- 表の下の長い説明をやめ、表の上に小さな凡例（違反・希望休・ロック・土曜・日曜・今日と「マスをクリックすると勤務を選べます」）。
- 希望休・有給休暇の画面の ◀ ▶ も線のアイコンに（D2 の続き）。
- **変えないもの**: 印刷（新しい CSS はすべて画面の表 `.grid-scroll` の中だけに効かせ、印刷用の表には効かない）、名前の列と日付の行の固定、
  横スクロールバー、「画面に収める」、マスのクリック・右クリック・保存処理の呼び方。
- 確かめ方: 架空のデータで表とツールバーの部品を実際に描き、土日・今日・週の区切り・名前の補足・凡例の表示、列を光らせて外すと消えることを確認。
  ログイン後の実際の画面は未確認（ユーザーに確認を依頼）。

## 28. 改善指示書 D5 3案の比較カードを見やすく（2026-11-19 追加）

- 6つの点数（公平・相性・希望休・推奨・休息・偏り）を数字の羅列から横棒にした。3案の中でいちばん高い項目は濃い緑（同点ならどれも濃い緑）。
- 「おすすめ」の案に理由を1行で出す（`candidateCompare.ts` の `recommendReason`。例: 「必須違反がない、ただ1つの案」
  「必須違反がいちばん少ない（1件）」「必須違反がなく、総合点がいちばん高い（81点）」）。おすすめの選び方は従来と同じ。
- 必須違反は「必須違反 ◯件（開いて全件を見る）」を押すと全件が出る（従来は1件目だけ）。
- カードは案1の見た目（白地・やわらかい影・おすすめは薄い緑の枠）。影は `tokens.css` の変数。
- 案の中身・採択・保存は変えない。

## 29. 改善指示書 D6 ログイン画面（2026-11-19 追加）

- 画面の中央に、ロゴ（緑の四角にカレンダーの線のアイコン＋「SHIFT MAKER」、下に小さく「介護シフト作成」）とログインの枠を置く（案1の見た目）。
  見出しを製品名にそろえる（ブラウザのタブの名前「SHIFT MAKER（介護シフト作成）」と同じ）。
- 「パスワードを忘れた方」: 押すとメールアドレスの入力と「再設定のメールを送る」に切り替わる（ログインの欄に入れたアドレスを引き継ぐ）。
  Firebase Authentication の `sendPasswordResetEmail` で、日本語（`languageCode = 'ja'`）のメールを送る（管理者の招待と同じ仕組み）。
  - 登録の有無を外から調べられないよう、送った後の案内は登録の有無にかかわらず同じ文言
    （「入力したメールアドレスが登録されていれば、…メールを送りました」）。形式が正しくないときと、通信などで送れなかったときだけ別の案内。
- ログインの処理（`signIn`）・行き先は変えない。データ・firestore.rules には触らない。

## 30. シフト表の集計の出し分け・集計を上へ・ツールバーを小さく（2026-12-09 追加・ユーザー要望）

ユーザー要望（2026-12-09）。他社の勤務表ソフトの画面を参考に示されたが、取り入れるのは作り（チェックボックスで集計を出し分ける・
アイコンの下に小さな文字のボタン）だけで、ロゴ・色・細かい見た目はまねない。
- **集計の出し分け**: ツールバーの2段目にチェックボックス「日ごとの集計（縦）」「期間の集計（横）」。チェックの入ったものだけ表示する。
  日ごとの集計＝勤務ごとの「◯ 計」の行、期間の集計＝右端の勤務ごとの回数と「換算」の列。
  最初は両方チェックあり（従来と同じ表示）。状態はその PC のブラウザに覚える（`localStorage`。読めなければチェックあり）。
- **日ごとの集計を表の上へ**: 日付の行のすぐ下（行事の行の上）に移し、表の見出し（`thead`）ごと縦にスクロールしても上に残す。
  印刷（`PrintableShiftGrid`）は従来どおり表の下のまま（印刷の見た目は変えない）。
- **「常勤換算」→「換算」**: 列の幅が狭く4文字が縦に折り返して、日付の見出しが縦に長くなっていたため。マウスを乗せたときの説明（正式名）は残す。
- **ツールバーを小さく**: 1段目に「シフト表」・月の切り替え・今月・月/週、右側に「画面に収める」「ロック」「出力」「その他」「パターン生成」を
  アイコンの下に小さな文字のボタンで並べる。2段目に集計のチェックボックス。ボタンの動き・メニューの中身は変えない。
- 保存処理・データ・印刷・名前の列と日付の行の固定・横スクロールバー・「画面に収める」の動きは変えない。
- 追加（同日のユーザー要望）: 折りたたんだサイドバーを細く（幅 68px → 52px、アイコンのボタン 44px → 38px）。広げた形は変えない。
- 確かめ方: 架空のデータでツールバーと表を実際の部品で描き、見出しの行の高さ（46px）・集計の行が縦にスクロールしても上に残ること・
  チェックを外すと集計の行と列が消え戻すと出ること・折りたたみのサイドバーの幅（52px）を確認。印刷用の表と印刷の CSS は変更なし。

