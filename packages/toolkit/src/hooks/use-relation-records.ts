import { useMemo } from "react"
import type {
  RelationRecord,
  RelationRecordFilter,
} from "@real-life/data-interface"
import { hasRelationRecords } from "@real-life/data-interface"
import { useConnector } from "./connector-context"
import { useObservableSnapshot } from "./use-observable-snapshot"

const EMPTY_RECORDS: RelationRecord[] = []

/**
 * Which signed relation records match?
 *
 * @answers `{data, supported}`
 * @without empty — `supported: false`
 * @group relations
 * @see story rls-foundations-hooks--relations
 * @see spec docs/spec/08-relation-records.md
 */
export function useRelationRecords(filter?: RelationRecordFilter) {
  const connector = useConnector()
  const supported = hasRelationRecords(connector)
  const filterKey = JSON.stringify(filter ?? {})
  const observable = useMemo(
    () => supported ? connector.observeRelationRecords(filter) : null,
    // `filterKey` gives value semantics to the small filter object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [connector, supported, filterKey],
  )
  const snapshot = useObservableSnapshot(observable, EMPTY_RECORDS)

  return { ...snapshot, supported }
}
