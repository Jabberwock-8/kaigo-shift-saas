import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { checkMonth } from '../../domain/scheduler/check'
import { makeCheckInput } from '../../domain/scheduler/gridUtils'
import { fulfillmentRate, scoreGrid, scoreTotalExact } from '../../domain/scheduler/score'
import { swapFixture, trySwap } from '../../domain/scheduler/__tests__/fixtures/typeSwap'
import type { AssignmentGrid, Candidate } from '../../domain/scheduler/types'
import CandidatesPanel from './CandidatesPanel'

/** 1枚のカードの詳細欄から、表に表示された職員・勤務・回数を行単位で読む。 */
function detailRows(cardHtml: string) {
  const rows: string[][] = []
  for (const [, detail] of cardHtml.matchAll(/<details\b[^>]*>([\s\S]*?)<\/details>/g)) {
    for (const [, row] of detail.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
      if (!row.includes('<td')) continue
      rows.push(Array.from(row.matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/g), ([, , cell]) =>
        cell.replace(/<[^>]+>/g, '').replace(/\s+/g, '').replace(/^(\d+)回$/, '$1'),
      ))
    }
  }
  return rows
}

it('§34の13日・18日交換で同点のまま改善した前後半回数を、2案のカードにそれぞれ表示する', () => {
  // DBのIDと表示コードを区別し、職員名と勤務コードが正しい行に結びつくことも確認する。
  const { input, profile, biased, balanced } = swapFixture('early-pattern-id', 'late-pattern-id')
  const improved = structuredClone(biased)
  trySwap(improved, input, 13, 18)
  expect(improved).toEqual(balanced)
  expect(scoreTotalExact(input, improved, profile)).toBe(scoreTotalExact(input, biased, profile))

  function candidate(id: string, label: string, assignments: AssignmentGrid): Candidate & { id: string } {
    const check = checkMonth(makeCheckInput(assignments, input))
    expect(check.hardCount).toBe(0)
    return {
      id, label, assignments, weights: profile.weights, profileKey: profile.key,
      hardCount: check.hardCount, softCount: check.softCount,
      hardViolations: check.hard, softViolations: check.soft,
      scores: scoreGrid(input, assignments, profile), fulfillmentRate: fulfillmentRate(input, assignments),
    }
  }

  const html = renderToStaticMarkup(<CandidatesPanel
    candidates={[candidate('before', '交換前', biased), candidate('after', '交換後', improved)]}
    staff={input.staff} shiftPatterns={input.shiftPatterns} daysInMonth={input.daysInMonth}
    previewId={null} adoptingId={null} onPreview={vi.fn()} onAdopt={vi.fn()}
  />)
  const cards = html.split(/<div\b[^>]*\bclass="candidate-card(?:\s[^"]*)?"[^>]*>/).slice(1)
  expect(cards).toHaveLength(2)
  const before = cards.find((card) => card.includes('>交換前<'))
  const after = cards.find((card) => card.includes('>交換後<'))
  expect(detailRows(before ?? '').sort()).toEqual([
    ['職員あお', 'B1', '4', '2'], ['職員あお', 'M1', '2', '4'],
    ['職員みどり', 'B1', '2', '4'], ['職員みどり', 'M1', '4', '2'],
  ].sort())
  expect(detailRows(after ?? '').sort()).toEqual([
    ['職員あお', 'B1', '3', '3'], ['職員あお', 'M1', '3', '3'],
    ['職員みどり', 'B1', '3', '3'], ['職員みどり', 'M1', '3', '3'],
  ].sort())
})
