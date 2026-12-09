import { useEffect, useState } from 'react'
import { useFacility } from '../../context/FacilityContext'
import { useMasters } from '../../context/MastersContext'
import { deleteJobType, upsertJobType } from '../../lib/firestore'
import type { JobType } from '../../types/models'

type Row = JobType & { id: string | null }

export default function JobTypesPage() {
  const { appUser, selectedFacilityId } = useFacility()
  const { jobTypes, loading, error, refresh } = useMasters()
  const [rows, setRows] = useState<Row[]>([])
  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState<string | null>(null)
  const isAdmin = appUser?.role === 'admin'

  useEffect(() => {
    setRows(jobTypes.map((j) => ({ ...j })))
  }, [jobTypes])

  if (!selectedFacilityId) return null

  function updateRow(index: number, patch: Partial<Row>) {
    setRows((rs) => rs.map((r, i) => (i === index ? { ...r, ...patch } : r)))
    setSaveMessage(null)
  }

  /** 表示名が入力済みの行をまとめて1回で保存する（未入力の行はスキップ） */
  async function saveAll() {
    const validRows = rows.filter((r) => r.label.trim())
    const skipped = rows.length - validRows.length
    setSaving(true)
    setSaveMessage(null)
    try {
      await Promise.all(
        validRows.map((row) => {
          const { id, ...data } = row
          return upsertJobType(selectedFacilityId!, id, data)
        }),
      )
      await refresh()
      setSaveMessage(skipped > 0 ? `保存しました（表示名が未入力の${skipped}行はスキップしました）` : '保存しました')
    } finally {
      setSaving(false)
    }
  }

  async function removeRow(index: number) {
    const row = rows[index]
    if (row.id) {
      if (!confirm(`「${row.label}」を削除しますか？`)) return
      await deleteJobType(selectedFacilityId!, row.id)
      await refresh()
    } else {
      setRows((rs) => rs.filter((_, i) => i !== index))
    }
  }

  function addRow() {
    const nextOrder =
      rows.reduce((max, r) => Math.max(max, r.order ?? 0), 0) + 1
    setRows((rs) => [...rs, { id: null, label: '', order: nextOrder }])
  }

  return (
    <section className="card">
      <h2>職種</h2>
      <p className="muted" style={{ marginTop: -4 }}>
        「略称」はシフト表の名前の欄に出す短い名前です（例: サービス管理責任者 → サビ管）。空欄なら、よく使う職種名（サービス管理責任者・生活支援員・看護師など）は決まった略称を、それ以外は表示名の頭の2文字を出します。
      </p>
      {loading && <p className="muted">読み込み中…</p>}
      {error && <p className="warn">{error}</p>}
      <table className="master-table">
        <thead>
          <tr>
            <th>表示名</th>
            <th title="シフト表の名前の欄に出す短い名前。空欄なら、よく使う職種名は決まった略称、それ以外は表示名の頭の2文字">略称（シフト表）</th>
            <th>並び順</th>
            {isAdmin && <th></th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row.id ?? `new-${i}`}>
              <td>
                <input
                  value={row.label}
                  disabled={!isAdmin}
                  onChange={(e) => updateRow(i, { label: e.target.value })}
                />
              </td>
              <td>
                <input
                  value={row.shortLabel ?? ''}
                  disabled={!isAdmin}
                  maxLength={4}
                  placeholder={row.label.trim().slice(0, 2)}
                  onChange={(e) => updateRow(i, { shortLabel: e.target.value })}
                  style={{ width: 72 }}
                  aria-label={`${row.label || '職種'}の略称`}
                />
              </td>
              <td>
                <input
                  type="number"
                  value={row.order ?? 0}
                  disabled={!isAdmin}
                  onChange={(e) => updateRow(i, { order: Number(e.target.value) })}
                  style={{ width: 64 }}
                />
              </td>
              {isAdmin && (
                <td className="row-actions">
                  <button type="button" className="ghost" onClick={() => void removeRow(i)}>
                    削除
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {isAdmin && (
        <div className="row" style={{ marginTop: 10, gap: 10 }}>
          <button type="button" onClick={addRow}>
            ＋ 職種を追加
          </button>
          <button type="button" onClick={() => void saveAll()} disabled={saving}>
            {saving ? '保存中…' : 'まとめて保存'}
          </button>
          {saveMessage && <span className="ok">{saveMessage}</span>}
        </div>
      )}
    </section>
  )
}
