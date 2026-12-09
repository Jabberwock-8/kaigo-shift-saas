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
  it('略称があれば略称（決まった略称より優先）', () => {
    expect(jobShort({ label: 'サービス管理責任者', shortLabel: 'サ管' })).toBe('サ管')
    expect(jobShort(undefined)).toBe('')
  })
  it('略称が空なら、よく使う職種名の決まった略称', () => {
    expect(jobShort({ label: 'サービス管理責任者' })).toBe('サビ管')
    expect(jobShort({ label: 'サービス管理責任者', shortLabel: '  ' })).toBe('サビ管')
    expect(jobShort({ label: '生活支援員' })).toBe('支援員')
    expect(jobShort({ label: '准看護師' })).toBe('准看')
    expect(jobShort({ label: '看護師' })).toBe('看護')
    expect(jobShort({ label: '児童発達支援管理責任者' })).toBe('児発管')
    expect(jobShort({ label: '常勤 看護師' })).toBe('看護')
  })
  it('どれにも当たらなければ表示名の頭の2文字', () => {
    expect(jobShort({ label: '送迎ドライバー' })).toBe('送迎')
  })
})
