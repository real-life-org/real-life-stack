"use client"

import { type ReactNode, useCallback, useState } from "react"
import type { Item } from "@real-life/data-interface"
import { ItemDetailPanel } from "./item-detail-panel"
import { ItemDetailActions } from "./item-detail-actions"
import { ItemDetailSkeleton } from "./item-detail-skeleton"
import { DeleteConfirmDialog } from "./delete-confirm-dialog"
import { useItemPermissions } from "../../hooks/use-item-permissions"
import {
  type ContentComposerProps,
  type ContentTypeConfig,
  type WidgetData,
} from "../composer/content-composer"
import { ItemComposer } from "../composer/item-composer"
import { withEditGroup } from "../composer/composer-mapping"
import { useItemHasBindings } from "../composer/use-item-bindings"
import { itemBindingsReason } from "../../lib/item-bindings"
import type { ItemEditorMapper } from "../../hooks/use-item-editor"
import { useIsFrozen } from "../../hooks/use-item-frozen"
import { useItem } from "../../hooks/use-items"
import { useConnector } from "../../hooks/connector-context"
import { hasItemGroups, isWritable, normalizeItemType } from "@real-life/data-interface"
import { useI18n } from "@/i18n"

export interface ItemDetailViewProps {
  /** The item to show. The view subscribes via `useItem`, so it always renders
   *  the live item and reflects edits / external updates; a loading skeleton
   *  shows until it resolves. Key this component on `itemId` upstream so a
   *  different item starts fresh in read mode. */
  itemId: string
  /** Read-view body. Receives the live item plus the action menu (⋮ +
   *  „Bearbeiten") to embed in the card header (ItemPreview `actions` slot). */
  renderRead: (item: Item, actions: ReactNode) => ReactNode
  /** Composer config for editing (widget types + labels). Pass only the item's
   *  own type to avoid a type switcher. */
  contentTypes: ContentTypeConfig[]
  /** Edit-aware mapper (composer submission → item payload; uses `existingItem`). */
  mapper: ItemEditorMapper
  /** Pre-fill the composer from the (live) item. */
  editInitialData: (item: Item) => Partial<WidgetData>
  /** Extra ContentComposer props per module (people/tag suggestions, geocode,
   *  map-pick, liveUpdate, …). Core props (types/initialData/editMode/submit/
   *  cancel) stay owned here. */
  composerProps?: Partial<ContentComposerProps>
  /** Passthrough to ItemDetailPanel (reaction bars on comments). */
  renderCommentReactions?: (commentId: string) => ReactNode
  /** Cursor gleich ins Kommentarfeld — siehe {@link ItemDetailPanelProps}. */
  focusComposer?: boolean
  onComposerFocused?: () => void
  /** Close the panel — after a delete, or to clear the URL focus. */
  onClose: () => void
  /** Share/copy a link to the item. */
  onShare?: () => void
  /** Controlled read↔edit mode (e.g. URL-driven via `?edit`). When provided the
   *  view is controlled and reports transitions through {@link onModeChange};
   *  omit it to use internal state (the default). */
  mode?: "read" | "edit"
  onModeChange?: (mode: "read" | "edit") => void
}

/**
 * Shared item-detail body: a read view and an inline edit composer in the SAME
 * panel (read↔edit toggle), plus the permission-gated action menu (⋮ +
 * „Bearbeiten"). Owns its own `useItemEditor`, so a caller passes only
 * declarative config. Rendered by the app-level detail host above the outlet
 * (so it persists across module switches); the caller keys it on `itemId`.
 */
export function ItemDetailView({
  itemId,
  renderRead,
  contentTypes,
  mapper,
  editInitialData,
  composerProps,
  renderCommentReactions,
  focusComposer,
  onComposerFocused,
  onClose,
  onShare,
  mode: modeProp,
  onModeChange,
}: ItemDetailViewProps) {
  // Vor jedem frühen Rücksprung (Hook-Reihenfolge): Der Grund für den festen Space unten entsteht in
  // diesem Render und soll einem Sprachwechsel folgen.
  useI18n()
  const { data: item } = useItem(itemId)
  const connector = useConnector()
  // Spec 08 → Einfrieren: once another person bound a reference to the
  // content, its wording can no longer be edited — the edit entry disappears
  // (resonance.md, Wortlaut rule 3; the type offers a new version instead).
  const frozen = useIsFrozen(item)
  // Löschen in der Fußzeile des Formulars: dieselbe Regel wie im ⋮-Menü
  // (ItemDetailActions) — nur mit Recht, immer hinter der Bestätigung.
  const perms = useItemPermissions(item)
  const [confirmDelete, setConfirmDelete] = useState(false)
  // Uncontrolled by default; controlled when a `mode` prop is supplied (URL-driven).
  const [internalMode, setInternalMode] = useState<"read" | "edit">("read")
  const mode = modeProp ?? internalMode
  // Der Space des Items (Vorauswahl beim Bearbeiten, Space des Formulars
  // Regel 1) und ob es Beziehungen hat, die es dort halten (Regel 5) —
  // gelesen nur im Bearbeiten.
  const itemGroup = item && hasItemGroups(connector) ? connector.getItemGroupId(item.id) : null
  const hasBindings = useItemHasBindings(mode === "edit" && perms.canEdit ? (item ?? null) : null, itemGroup)
  const changeMode = useCallback(
    (next: "read" | "edit") => {
      onModeChange?.(next)
      if (modeProp === undefined) setInternalMode(next)
    },
    [onModeChange, modeProp],
  )

  if (!item) {
    return (
      <ItemDetailPanel itemId={itemId} renderCommentReactions={renderCommentReactions}>
        <ItemDetailSkeleton />
      </ItemDetailPanel>
    )
  }

  // Lock the edit composer to the item's own template (no type switcher in
  // phase 1): narrow the caller's full type list to the one matching class. NO
  // fallback to the full list — for an item none of whose classes has a
  // template, editing is simply not offered (a fallback would show a wrong
  // type switcher / form).
  const vorlage = editTemplateFor(item, contentTypes)
  // Der Space ist beim Bearbeiten nur wählbar, wenn der Connector Items
  // verschieben kann (moveItemToGroup); sonst steht er nicht zur Wahl.
  // Ohne Verschieben steht der bekannte Space fest im Kopf (Edit-Regeln 3).
  // Hat das Item Beziehungen — oder ist das noch nicht bekannt —, steht er
  // ebenfalls fest, mit Grund (Space des Formulars, Regel 5). Vorgabe ist
  // nur der Space des Items, nie die des Erstellens (Regel 1; Codex R1/5):
  // Ohne bekannten Space bleibt der Kopf leer, und Speichern verschiebt nicht.
  const canMove = hasItemGroups(connector)
  const composerTypes = withEditGroup(
    (vorlage ? contentTypes.filter((t) => t.id === vorlage) : []).map((t) => ({ ...t, defaultGroup: itemGroup ?? undefined })),
    canMove,
    hasBindings === false ? undefined : itemBindingsReason(),
  )
  const canEdit = composerTypes.length > 0 && !frozen && perms.canEdit
  // Der wirksame Modus: Bearbeiten nur, wenn es erlaubt und moeglich ist —
  // ein `?edit` in der URL allein oeffnet kein Formular (Spec 03, Regel 5:
  // `!isWritable()` ⇒ keine Edit-Rechte). Sonst die Leseansicht.
  const effectiveMode = mode === "edit" && canEdit ? "edit" : "read"

  // Pre-fill the group widget with the item's ACTUAL group/space (not just the
  // config's defaultGroup = current space) so editing in the aggregate view
  // shows where the item really lives. Persisted back via useItemEditor.
  const initialData = {
    ...editInitialData(item),
    ...(itemGroup ? { group: itemGroup } : {}),
  }

  const title = typeof item.data.title === "string" ? item.data.title : undefined
  const actions = (
    <ItemDetailActions
      item={item}
      title={title}
      onEdit={canEdit ? () => changeMode("edit") : undefined}
      onDeleted={onClose}
      onShare={onShare}
    />
  )

  return (
    <ItemDetailPanel
      itemId={item.id}
      editing={effectiveMode === "edit"}
      renderCommentReactions={renderCommentReactions}
      focusComposer={focusComposer}
      onComposerFocused={onComposerFocused}
    >
      {effectiveMode === "read" ? (
        renderRead(item, actions)
      ) : (
        <>
          <ItemComposer
            key={item.id}
            existingItem={item}
            contentTypes={composerTypes}
            initialContentType={vorlage}
            initialData={initialData}
            mapper={mapper}
            composerProps={{
              ...composerProps,
              ...(perms.canDelete ? { onDelete: () => setConfirmDelete(true) } : {}),
            }}
            onDone={() => changeMode("read")}
            onCancel={() => changeMode("read")}
          />
          {perms.canDelete && (
            <DeleteConfirmDialog
              open={confirmDelete}
              onOpenChange={setConfirmDelete}
              title={title}
              onConfirm={async () => {
                if (!isWritable(connector)) return
                await connector.deleteItem(item.id)
                onClose()
              }}
            />
          )}
        </>
      )}
    </ItemDetailPanel>
  )
}

/**
 * Welche Vorlage bearbeitet dieses Item? Die erste Klasse des Items, fuer die
 * es einen Inhaltstyp gibt — ueber die normalisierte Klassenmenge, nie ueber
 * den rohen String (Spec 06, Regeln 7 und 9). Ein Item `["post", "statement"]`
 * bearbeitet als Beitrag; ohne Treffer gibt es kein Bearbeiten (rls#417).
 */
export function editTemplateFor(item: Pick<Item, "type">, contentTypes: readonly { id: string }[]): string | undefined {
  const ids = new Set(contentTypes.map((t) => t.id))
  return normalizeItemType(item.type).find((k) => ids.has(k))
}
