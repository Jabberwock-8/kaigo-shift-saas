import { describe, expect, it } from 'vitest'
import { employmentShort, jobShort } from './staffBadges'

describe('employmentShort', () => {
  it('非常勤・パート・アルバイトは「非」、常勤は「常」', () => {
    expect(employmentShort('常勤')).toBe('常')
    expect(employmentShort('非常勤')).toBe('非')
    expect(employmentShort('パート')).toBe('非')
    expect(employmentShort('アルバイト（夜間）')).toBe('非')
    expect(employmentShort('常勤（夜勤専従）')).toBe('常')
  })
  it('どちらでもない名前は頭の1文字。空・未設定は空', () => {
    expect(employmentShort('嘱託')).toBe('嘱')
    expect(employmentShort('')).toBe('')
    expect(employmentShort(undefined)).toBe('')
  })
})

describe('jobShort', () => {
  it('略称があれば略称、無ければ表示名の頭の2文字（略称が空白だけのときも頭の2文字）', () => {
    expect(jobShort({ label: 'サービス管理責任者', shortLabel: 'サビ管' })).toBe('サビ管')
    expect(jobShort({ label: '生活支援員' })).toBe('生活')
    expect(jobShort({ label: '生活支援員', shortLabel: '  ' })).toBe('生活')
    expect(jobShort(undefined)).toBe('')
  })
})
