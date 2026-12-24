import { useEffect, useRef, useState } from 'react'

import type {
  YunxiaoListWorkItemsResult,
  YunxiaoWorkItemCategory,
  YunxiaoWorkItemFacet
} from '../../../shared/types'
import {
  mergeYunxiaoFacetCatalog,
  recordYunxiaoWorkItemListSession,
  restoreYunxiaoWorkItemListSession,
  sameYunxiaoWorkItemFetchInputs,
  YUNXIAO_PAGE_SIZE,
  type YunxiaoWorkItemFetchInputs
} from './task-page-yunxiao-work-item-model'

type YunxiaoWorkItemListFetchArgs = YunxiaoWorkItemFetchInputs & {
  defaultStatusesPending: boolean
}

export function useYunxiaoWorkItemListFetch({
  appliedQuery,
  category,
  defaultStatusesPending,
  page,
  refreshNonce,
  relation,
  sprintId,
  statusIds
}: YunxiaoWorkItemListFetchArgs): {
  result: YunxiaoListWorkItemsResult | null
  sprints: YunxiaoWorkItemFacet[]
  statuses: YunxiaoWorkItemFacet[]
  loading: boolean
} {
  const [restoredSession] = useState(restoreYunxiaoWorkItemListSession)
  const [result, setResult] = useState<YunxiaoListWorkItemsResult | null>(
    restoredSession?.result ?? null
  )
  const [statuses, setStatuses] = useState<YunxiaoWorkItemFacet[]>(
    () =>
      restoredSession?.availableStatuses ??
      (restoredSession?.result?.ok ? restoredSession.result.statuses : [])
  )
  const [sprints, setSprints] = useState<YunxiaoWorkItemFacet[]>(
    () =>
      restoredSession?.availableSprints ??
      (restoredSession?.result?.ok ? restoredSession.result.sprints : [])
  )
  const [loading, setLoading] = useState(false)
  const lastFetchInputsRef = useRef<YunxiaoWorkItemFetchInputs | null>(
    restoredSession ? { ...restoredSession, refreshNonce: 0 } : null
  )
  const statusesCatalogRef = useRef<YunxiaoWorkItemFacet[]>(statuses)
  const sprintsCatalogRef = useRef<YunxiaoWorkItemFacet[]>(sprints)
  const lastCatalogCategoryRef = useRef<YunxiaoWorkItemCategory | 'all'>(
    restoredSession?.category ?? category
  )

  useEffect(() => {
    const fetchInputs: YunxiaoWorkItemFetchInputs = {
      appliedQuery,
      category,
      page,
      refreshNonce,
      relation,
      sprintId,
      statusIds
    }
    // Why: re-entering the page shows the restored list; only a refresh click or changed filters refetch.
    if (sameYunxiaoWorkItemFetchInputs(lastFetchInputsRef.current, fetchInputs)) {
      return
    }
    lastFetchInputsRef.current = fetchInputs
    let cancelled = false
    setLoading(true)
    void window.api.yunxiao
      .listWorkItems({
        filters: {
          category,
          sprintId: sprintId === 'all' ? null : sprintId,
          statusIds: statusIds.length > 0 ? statusIds : undefined,
          assigneeId: relation === 'assigned-self' ? 'self' : null,
          participantId: relation === 'participant-self' ? 'self' : null,
          query: appliedQuery,
          page,
          perPage: YUNXIAO_PAGE_SIZE
        }
      })
      .then((nextResult) => {
        if (!cancelled) {
          setResult(nextResult)
          if (nextResult.ok) {
            const categoryChanged = lastCatalogCategoryRef.current !== category
            lastCatalogCategoryRef.current = category
            // Why: filtered queries only return facets from matching rows; keep known options so
            // multi-selecting or switching statuses never collapses the dropdown mid-selection.
            const nextStatuses = mergeYunxiaoFacetCatalog(
              categoryChanged ? [] : statusesCatalogRef.current,
              nextResult.statuses,
              { filtered: statusIds.length > 0, selectedIds: statusIds }
            )
            const nextSprints = mergeYunxiaoFacetCatalog(
              sprintsCatalogRef.current,
              nextResult.sprints,
              {
                filtered: sprintId !== 'all' || statusIds.length > 0,
                selectedIds: sprintId === 'all' ? [] : [sprintId]
              }
            )
            statusesCatalogRef.current = nextStatuses
            sprintsCatalogRef.current = nextSprints
            setStatuses(nextStatuses)
            setSprints(nextSprints)
            recordYunxiaoWorkItemListSession({
              ...fetchInputs,
              defaultStatusesPending,
              result: nextResult,
              availableStatuses: nextStatuses,
              availableSprints: nextSprints
            })
          }
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setResult({ ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    appliedQuery,
    category,
    defaultStatusesPending,
    page,
    refreshNonce,
    relation,
    sprintId,
    statusIds
  ])

  return { result, sprints, statuses, loading }
}
