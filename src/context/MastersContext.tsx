import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { listEmploymentTypes, listJobTypes, listShiftPatterns } from '../lib/firestore'
import type { EmploymentType, JobType, ShiftPattern } from '../types/models'

type WithId<T> = T & { id: string }

interface MastersContextValue {
  jobTypes: WithId<JobType>[]
  employmentTypes: WithId<EmploymentType>[]
  shiftPatterns: WithId<ShiftPattern>[]
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
}

const MastersContext = createContext<MastersContextValue | null>(null)
const EMPTY_MASTERS: Omit<MastersContextValue, 'refresh'> = {
  jobTypes: [], employmentTypes: [], shiftPatterns: [], loading: true, error: null,
}

export function MastersProvider({
  facilityId,
  children,
}: {
  facilityId: string
  children: ReactNode
}) {
  // 同じ施設に戻った場合も、前回その施設を開いたときの取得とは区別する。
  const source = useMemo(() => ({ facilityId }), [facilityId])
  const activeSource = useRef<typeof source | null>(null)
  const latestRequest = useRef(0)
  const [snapshot, setSnapshot] = useState<{ source: typeof source; data: typeof EMPTY_MASTERS } | null>(null)

  const refresh = useCallback(async () => {
    if (activeSource.current !== source) return
    const request = ++latestRequest.current
    const isCurrent = () => activeSource.current === source && latestRequest.current === request
    setSnapshot((prev) => ({
      source,
      data: { ...(prev?.source === source ? prev.data : EMPTY_MASTERS), loading: true, error: null },
    }))
    try {
      const [jobTypes, employmentTypes, shiftPatterns] = await Promise.all([
        listJobTypes(source.facilityId),
        listEmploymentTypes(source.facilityId),
        listShiftPatterns(source.facilityId),
      ])
      if (isCurrent()) setSnapshot({ source, data: { jobTypes, employmentTypes, shiftPatterns, loading: false, error: null } })
    } catch (e) {
      if (!isCurrent()) return
      const error = e instanceof Error ? e.message : String(e)
      setSnapshot((prev) => ({
        source,
        data: { ...(prev?.source === source ? prev.data : EMPTY_MASTERS), loading: false, error },
      }))
    }
  }, [source])

  useEffect(() => {
    activeSource.current = source
    void refresh()
    return () => { activeSource.current = null }
  }, [source, refresh])

  const data = snapshot?.source === source ? snapshot.data : EMPTY_MASTERS
  return (
    <MastersContext.Provider value={{ ...data, refresh }}>
      {children}
    </MastersContext.Provider>
  )
}

export function useMasters() {
  const ctx = useContext(MastersContext)
  if (!ctx) throw new Error('useMasters は MastersProvider の内側で使ってください')
  return ctx
}
