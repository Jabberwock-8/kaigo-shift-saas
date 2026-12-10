import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import ShiftToolbar from '../../src/features/shift/ShiftToolbar'
import ShiftGridOverlays from '../../src/features/shift/ShiftGridOverlays'
import { isAdoptedSchedule } from '../../src/lib/firestore'

const day = 10
const duty = (pattern) => ({ staff: { [day]: pattern } })
const patterns = ['B1', 'D1', 'M1', '未保存'].map(id => ({ id, code: id, isWork: true }))
const mapping = Object.fromEntries(patterns.map(({ id }) => [id, { kotai: id + '勤怠', shift: id }]))
const adopted = { source: 'auto', candidateId: 'a' }
const preview = { id: 'candidate-m', label: '未採択案', assignments: duty('M1') }
const root = createRoot(document.getElementById('root'))
const pasted = []
Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: { writeText: async text => { pasted.push(text) } },
})

let menu = null
let open = false
let candidate = null
let schedule = { assignments: duty('B1') }
let source = { assignments: duty('B1'), loading: false }
function render() {
  // hookの非同期読込は別試験。画面に渡る判定結果・データを指定し、実メニューからモーダルを操作する。
  const grid = {
    yearMonth: '2026-12', days: 31, monthKey: 'test/2026-12', selectedFacilityId: 'test',
    schedule, previewCandidate: candidate, effectiveAssignments: candidate?.assignments ?? schedule.assignments,
    canOpenTimepro: !candidate && isAdoptedSchedule(schedule), showTimeproModal: open, timeproSource: source,
    setShowTimeproModal(value) { open = value; render() },
    openMenu: menu, setOpenMenu(value) { menu = typeof value === 'function' ? value(menu) : value; render() },
    staffList: [{ id: 'staff', name: '架空職員' }], shiftPatterns: patterns, timeproPatternMap: mapping,
  }
  root.render(<><ShiftToolbar g={grid} /><ShiftGridOverlays g={grid} /></>)
}

function assert(ok, message) { if (!ok) throw new Error(message) }
const checks = []
const button = (label) => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === label)
function timeproItem(disabled) {
  if (menu !== 'export') flushSync(() => button('出力').click())
  const item = [...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.trim().startsWith('TimePro貼付用'))
  assert(item && item.disabled === disabled, 'TimeProメニューの有効状態')
  flushSync(() => item.click())
}
function checkCannotOpen(label) {
  timeproItem(true)
  assert(!open && !button('勤怠区分をコピー'), label + 'で開きました')
  open = true
  flushSync(render)
  assert(!button('勤怠区分をコピー') && !button('シフト区分をコピー'), label + 'で強制表示されました')
  open = false
  flushSync(render)
  checks.push(label)
}
function checkCopy(label, pattern) {
  assert(![...document.querySelectorAll('select')].some(s =>
    [...s.labels].some(l => l.textContent.includes('コピー元')) ||
    [...s.options].some(o => o.textContent.includes('未採択'))), '未採択案の選択肢があります')
  const table = [...document.querySelectorAll('table')].find(t => t.tHead?.textContent.includes('処理日'))
  const rows = table?.tBodies[0].rows
  for (const [i, name] of ['勤怠区分', 'シフト区分'].entries()) {
    const copy = button(name + 'をコピー')
    assert(copy && copy.disabled === !pattern, label + 'の' + name + 'ボタン')
    const before = pasted.length
    flushSync(() => copy.click())
    if (!pattern) {
      assert(pasted.length === before, label + 'なのにコピーされました')
      continue
    }
    const value = i === 0 ? pattern + '勤怠' : pattern
    const column = Array.from({ length: 31 }, (_, d) => d + 1 === day ? value : '').join('\n')
    assert(rows.length === 31 && rows[day - 1].cells[i + 2].textContent === value, label + 'の表示')
    assert(pasted.length === before + 1 && pasted.at(-1) === column, label + 'の31日分の' + name)
  }
  checks.push(label)
}

const result = document.getElementById('result')
try {
  flushSync(render)
  checkCannotOpen('保存済みB1でも採択履歴のない月は使えない')
  schedule = { ...schedule, generationMeta: adopted }
  candidate = preview
  flushSync(render)
  checkCannotOpen('採択履歴があっても未採択案のプレビュー中は使えない')

  candidate = null
  schedule = { ...schedule, assignments: duty('未保存') }
  flushSync(render)
  timeproItem(false)
  checkCopy('画面の未保存値は使わず、採択済みB1をコピー', 'B1')
  flushSync(() => document.querySelector('button[aria-label="閉じる"]').click())
  assert(!open, 'モーダルが閉じません')
  source = { assignments: duty('D1'), loading: false }
  timeproItem(false)
  checkCopy('採択後の保存済み手直しD1をコピー', 'D1')

  source = { assignments: duty('B1'), loading: true }
  flushSync(render)
  assert(document.querySelector('[role="status"]')?.textContent.includes('読み込'), '読込中の案内')
  checkCopy('読込中は直前の取得値があってもコピーできない', null)
  for (const detail of ['通信エラー', 'この月の勤務表に採択記録がありません。']) {
    source = { assignments: duty('B1'), loading: false, error: detail }
    flushSync(render)
    assert(document.querySelector('[role="alert"]')?.textContent.includes(detail), 'エラーの案内')
    checkCopy(detail + 'の場合はコピーできない', null)
  }
  source = { assignments: {}, loading: false }
  flushSync(render)
  checkCopy('採択履歴があっても職員の主勤務が空ならコピーできない', null)
  result.textContent = 'PASS\n' + checks.join('\n')
} catch (error) {
  result.textContent = 'FAIL\n' + String(error.stack ?? error)
}
