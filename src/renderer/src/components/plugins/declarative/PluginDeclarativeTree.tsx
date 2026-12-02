import { useCallback, useContext, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useOsFileDropOwner } from '@/lib/files/drop/use-os-file-drop-owner'
import { useTranslate } from '@/i18n/use-translate'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import type { PluginDeclarativeProps } from '../../../../../shared/plugins/declarative/plugin-declarative-catalog'
import { usePluginDeclarativeHostValue } from './plugin-declarative-host-value'
import { usePluginDeclarativeActExpansion } from './plugin-declarative-act-targets'
import type { PluginDeclarativeEmit } from './PluginDeclarativeControls'
import { PluginDeclarativeIconGlyph } from './plugin-declarative-icons'
import {
  PluginDeclarativeGestureContext,
  pluginDeclarativeGestureId
} from './plugin-declarative-gesture-geometry'
import { visibleTreeRows, type PluginDeclarativeTreeRow } from './plugin-declarative-tree-rows'

type ItemRow = Extract<PluginDeclarativeTreeRow, { kind: 'item' }>

const TREE_ROW_KEY_ATTRIBUTE = 'data-plugin-tree-key'
const MAX_TREE_DROPPED_FILES = 32
const MAX_TREE_DROPPED_PATH_LENGTH = 4096
const MAX_TREE_DROPPED_NAME_LENGTH = 255

/** A WAI-ARIA tree: one tab stop, arrow keys move, expand and collapse, Enter acts. */
export function PluginDeclarativeTree({
  props,
  emit
}: {
  props: PluginDeclarativeProps<'Tree'>
  emit: PluginDeclarativeEmit
}): React.JSX.Element {
  const t = useTranslate()
  // `expanded` is the plugin's record; a toggle shows at once and a changed list replaces it.
  const controlled = props.expanded?.join('\u0000')
  const [openItems, setOpenItems] = useState(() => ({
    controlled,
    keys: new Set(props.expanded ?? props.defaultExpanded ?? [])
  }))
  let expanded: ReadonlySet<string> = openItems.keys
  if (props.expanded && openItems.controlled !== controlled) {
    const next = { controlled, keys: new Set(props.expanded) }
    setOpenItems(next)
    expanded = next.keys
  }
  const selection = usePluginDeclarativeHostValue({
    value: props.selected,
    defaultValue: props.defaultSelected,
    fallback: '',
    acked: props.$edit,
    actTarget: props,
    callback: props.onSelect?.$callback,
    send: (callback, key, edit) => emit(callback, [{ key }], { edit })
  })
  const [focused, setFocused] = useState<string | null>(null)
  const elements = useRef(new Map<string, HTMLElement>())
  const gestures = useContext(PluginDeclarativeGestureContext)
  const actionCallback = props.onAction?.$callback
  // One stable id per row, so a fast double click is judged on that row's placement alone.
  const actionGestureId = (key: string): string | null =>
    actionCallback ? `${pluginDeclarativeGestureId.callback(actionCallback)}:${key}` : null
  const trackActionGesture = (key: string): ((element: Element | null) => void) | undefined => {
    const id = actionGestureId(key)
    return id && gestures ? gestures.refFor(id) : undefined
  }
  const rows = visibleTreeRows(props.items, expanded)
  const items = rows.filter((row): row is ItemRow => row.kind === 'item')
  const tabStop = items.find((row) => row.item.key === (focused ?? selection.value)) ?? items[0]

  const menu = props.contextMenu
  const menuCallback = props.onContextAction?.$callback
  const menuGestureId =
    menuCallback === undefined ? null : pluginDeclarativeGestureId.callback(menuCallback)
  const trackMenuGesture =
    menuGestureId !== null && gestures ? gestures.refFor(menuGestureId) : undefined
  const dropCallback = props.onFilesDrop?.$callback
  const rootRef = useRef<HTMLElement | null>(null)
  const attachDropRoot = useOsFileDropOwner(rootRef, {
    kind: 'files',
    onFiles: (files, context) => {
      if (!dropCallback) {
        return
      }
      const fs = window.api?.fs
      const getPathForFile = fs && 'getPathForFile' in fs ? fs.getPathForFile : undefined
      if (!getPathForFile) {
        return
      }
      const row =
        context.target instanceof Element
          ? context.target.closest(`[${TREE_ROW_KEY_ATTRIBUTE}]`)
          : null
      const item =
        row && rootRef.current?.contains(row) ? row.getAttribute(TREE_ROW_KEY_ATTRIBUTE) : null
      const dropped: { path: string; name: string; size: number }[] = []
      for (const file of files.slice(0, MAX_TREE_DROPPED_FILES)) {
        try {
          const path = getPathForFile(file)
          if (!path || path.length > MAX_TREE_DROPPED_PATH_LENGTH) {
            continue
          }
          dropped.push({
            path,
            name: file.name.slice(0, MAX_TREE_DROPPED_NAME_LENGTH),
            size: file.size
          })
        } catch {
          // A virtual file has no local path.
        }
      }
      if (dropped.length > 0) {
        emit(dropCallback, [{ item, files: dropped }])
      }
    }
  })
  const attachRoot = useCallback(
    (element: HTMLDivElement | null): void => {
      // Without an onFilesDrop handler, the tree must not claim drops that belong to another owner.
      attachDropRoot(dropCallback ? element : null)
      trackMenuGesture?.(element)
    },
    [attachDropRoot, dropCallback, trackMenuGesture]
  )

  const focus = (row: ItemRow | undefined): void => {
    if (row) {
      setFocused(row.item.key)
      elements.current.get(row.item.key)?.focus()
    }
  }
  const setExpanded = (key: string, open: boolean): void => {
    setOpenItems((previous) => {
      const keys = new Set(previous.keys)
      if (open) {
        keys.add(key)
      } else {
        keys.delete(key)
      }
      return { ...previous, keys }
    })
    const callback = props.onToggle?.$callback
    if (callback) {
      emit(callback, [{ key, expanded: open }])
    }
  }
  usePluginDeclarativeActExpansion(props, { expanded: () => expanded, set: setExpanded })
  const toggle = (row: ItemRow, open: boolean): void => {
    if (row.expandable && row.expanded !== open) {
      setExpanded(row.item.key, open)
    }
  }
  const select = (row: ItemRow): void => {
    if (!row.item.disabled && selection.value !== row.item.key) {
      selection.change(row.item.key)
    }
  }
  const act = (row: ItemRow): void => {
    const callback = props.onAction?.$callback
    if (callback && !row.item.disabled) {
      const gestureId = actionGestureId(row.item.key)
      emit(
        callback,
        [{ key: row.item.key }],
        gestureId === null ? undefined : { press: { control: 'ListItem', gestureId, grants: true } }
      )
    }
  }
  const onKeyDown = (event: React.KeyboardEvent, row: ItemRow): void => {
    const index = items.indexOf(row)
    const handlers: Record<string, () => void> = {
      ArrowDown: () => focus(items[index + 1]),
      ArrowUp: () => focus(items[index - 1]),
      Home: () => focus(items[0]),
      End: () => focus(items.at(-1)),
      ArrowRight: () => (row.expanded ? focus(items[index + 1]) : toggle(row, true)),
      ArrowLeft: () =>
        row.expanded ? toggle(row, false) : focus(items.find((r) => r.item.key === row.parent)),
      Enter: () => act(row),
      ' ': () => select(row)
    }
    const handler = handlers[event.key]
    if (handler) {
      event.preventDefault()
      handler()
    }
  }

  const rowNode = (row: ItemRow): React.JSX.Element => (
    <div
      key={row.item.key}
      ref={(element) => {
        trackActionGesture(row.item.key)?.(element)
        if (element) {
          elements.current.set(row.item.key, element)
        } else {
          elements.current.delete(row.item.key)
        }
      }}
      role="treeitem"
      aria-level={row.level}
      aria-expanded={row.expandable ? row.expanded : undefined}
      aria-selected={selection.value === row.item.key}
      aria-disabled={row.item.disabled || undefined}
      tabIndex={row === tabStop ? 0 : -1}
      data-current={selection.value === row.item.key}
      {...{ [TREE_ROW_KEY_ATTRIBUTE]: row.item.key }}
      className="flex h-7 min-w-0 cursor-pointer items-center gap-1 rounded-md pr-2 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 data-[current=true]:bg-accent"
      style={{ paddingLeft: `${(row.level - 1) * 12 + 4}px` }}
      onFocus={() => setFocused(row.item.key)}
      onKeyDown={(event) => onKeyDown(event, row)}
      onClick={() => select(row)}
      onDoubleClick={() => act(row)}
      onContextMenu={() => select(row)}
    >
      <span
        aria-hidden
        className="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
        onClick={(event) => {
          if (row.expandable) {
            event.stopPropagation()
            toggle(row, !row.expanded)
          }
        }}
      >
        {row.expandable ? (
          <ChevronRight
            data-expanded={row.expanded}
            className="size-4 transition-transform data-[expanded=true]:rotate-90 motion-reduce:transition-none"
          />
        ) : null}
      </span>
      {row.item.icon ? (
        <PluginDeclarativeIconGlyph
          name={row.item.icon}
          className="size-4 shrink-0 text-muted-foreground"
        />
      ) : null}
      <span className="truncate text-foreground">{row.item.label}</span>
      {row.item.description ? (
        <span className="truncate text-xs text-muted-foreground">{row.item.description}</span>
      ) : null}
    </div>
  )

  return (
    <div
      ref={attachRoot}
      role="tree"
      aria-label={props.label}
      data-max-height={props.maxHeight ?? 'none'}
      className="scrollbar-sleek flex min-w-0 flex-col overflow-y-auto text-sm data-[max-height=lg]:max-h-[32rem] data-[max-height=md]:max-h-96 data-[max-height=sm]:max-h-64"
    >
      {rows.map((row) =>
        row.kind === 'loading' ? (
          <div
            key={row.key}
            role="none"
            data-level={Math.min(row.level, 8)}
            className="flex h-7 items-center gap-2 text-xs text-muted-foreground"
            style={{ paddingLeft: `${(row.level - 1) * 12 + 28}px` }}
          >
            <LoadingSpinner className="size-3.5" />
            {t('auto.components.plugins.declarative.Tree.loading', 'Loading…')}
          </div>
        ) : menu !== undefined && menuCallback !== undefined && !row.item.disabled ? (
          <ContextMenu key={row.item.key} modal={false}>
            <ContextMenuTrigger asChild>{rowNode(row)}</ContextMenuTrigger>
            <ContextMenuContent>
              {menu.map((entry) => (
                <ContextMenuItem
                  key={entry.key}
                  variant={entry.danger ? 'destructive' : undefined}
                  onSelect={() =>
                    emit(
                      menuCallback,
                      [{ item: row.item.key, action: entry.key }],
                      menuGestureId === null
                        ? undefined
                        : {
                            press: {
                              control: 'ContextMenuItem',
                              gestureId: menuGestureId,
                              grants: true
                            }
                          }
                    )
                  }
                >
                  {entry.icon ? (
                    <PluginDeclarativeIconGlyph name={entry.icon} className="size-4 shrink-0" />
                  ) : null}
                  {entry.label}
                </ContextMenuItem>
              ))}
            </ContextMenuContent>
          </ContextMenu>
        ) : (
          rowNode(row)
        )
      )}
    </div>
  )
}
