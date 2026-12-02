import type { ComponentChildren } from 'preact'
import { createPortal } from 'preact/compat'
import { useLayoutEffect, useRef } from 'preact/hooks'

export type ContextMenuItem = {
  label: string
  icon?: ComponentChildren
  onSelect: () => void
  disabled?: boolean
  danger?: boolean
  separator?: false
} | { separator: true }

type MenuPosition = { clientX: number; clientY: number }

export function ContextMenu(props: {
  position: MenuPosition
  items: ContextMenuItem[]
  onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(props.onClose)
  closeRef.current = props.onClose

  function enabledItems() {
    return Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? [])
  }

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const { width, height } = menu.getBoundingClientRect()
    const { left, top } = clampContextMenuPosition(props.position, { width, height }, {
      width: document.documentElement.clientWidth,
      height: document.documentElement.clientHeight,
    })
    menu.style.left = `${left}px`
    menu.style.top = `${top}px`
  }, [props.position, props.items])

  useLayoutEffect(() => {
    const previousFocus = document.activeElement
    const focusTarget = enabledItems()[0] ?? menuRef.current
    focusTarget?.focus()

    const close = () => closeRef.current()
    const closeOutside = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return
      close()
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close()
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true })
    }
    window.addEventListener('pointerdown', closeOutside, true)
    window.addEventListener('scroll', closeOutside, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      window.removeEventListener('pointerdown', closeOutside, true)
      window.removeEventListener('scroll', closeOutside, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [props.position])

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === 'Tab') {
      props.onClose()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = enabledItems()
    if (items.length === 0) return
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'ArrowDown'
      ? (index + 1) % items.length
      : (index < 0 ? items.length - 1 : (index + items.length - 1) % items.length)
    items[next]?.focus()
  }

  return createPortal(
    <div class="context-menu" ref={menuRef} role="menu" aria-label="Context menu" tabIndex={-1} onContextMenu={(event) => event.preventDefault()} onKeyDown={handleKeyDown}>
      {props.items.map((item, index) => item.separator ? (
        <div class="context-menu-separator" role="separator" key={index} />
      ) : (
        <button
          type="button"
          role="menuitem"
          class={item.danger ? 'danger' : ''}
          tabIndex={-1}
          disabled={item.disabled}
          onClick={() => {
            props.onClose()
            item.onSelect()
          }}
          key={index}
        >
          {item.icon}
          <span>{item.label}</span>
        </button>
      ))}
    </div>,
    document.body,
  )
}

export function clampContextMenuPosition(
  position: MenuPosition,
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
) {
  const margin = 8
  return {
    left: Math.min(Math.max(margin, position.clientX), Math.max(margin, viewport.width - menu.width - margin)),
    top: Math.min(Math.max(margin, position.clientY), Math.max(margin, viewport.height - menu.height - margin)),
  }
}
