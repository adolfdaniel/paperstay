import { PreviewDocument, PreviewError, preparePreviews } from './preview-engine'

type PreviewInput = { id: string; file: File; pages: number }
type PageEntry = { page: number; rotation: number }
export type PreviewEditing =
  | { kind: 'select'; selected: readonly number[] | undefined; change: (pages: number[]) => void }
  | { kind: 'organize'; pages: readonly PageEntry[]; change: (pages: PageEntry[]) => void }
type Assets = Awaited<ReturnType<typeof preparePreviews>>
const MAX_THUMBNAILS = 12

function release(canvas: HTMLCanvasElement): void {
  canvas.width = canvas.height = 0
  canvas.remove()
}

export class Previews {
  private readonly host: HTMLDivElement
  private readonly title: HTMLHeadingElement
  private readonly status: HTMLParagraphElement
  private readonly grid: HTMLDivElement
  private readonly help: HTMLParagraphElement
  private readonly editStatus: HTMLParagraphElement
  private readonly selectionActions: HTMLDivElement
  private readonly cards = new Map<number, HTMLDivElement>()
  private editing?: PreviewEditing
  private drag?: {
    page: number; pointer: number; handle: HTMLButtonElement
    x: number; y: number; startX: number; startY: number; moved: boolean; target?: number
  }
  private dragFrame?: number
  private readonly dialog: HTMLDialogElement
  private readonly pageTitle: HTMLHeadingElement
  private readonly pageStatus: HTMLParagraphElement
  private readonly pageSurface: HTMLDivElement
  private readonly thumbnails = new Map<number, HTMLCanvasElement>()
  private readonly visible = new Set<number>()
  private readonly queued = new Set<number>()
  private observer?: IntersectionObserver
  private document?: PreviewDocument
  private input?: PreviewInput
  private displayedId?: string
  private rendering?: AbortController
  private largePage?: number
  private largeCanvas?: HTMLCanvasElement
  private generation = 0
  private draining = false
  private closing: Promise<void> = Promise.resolve()
  private readonly assets: Assets
  private readonly onFailure: (id: string, message: string) => void

  constructor(host: HTMLDivElement, assets: Assets, onFailure: (id: string, message: string) => void) {
    this.host = host
    this.assets = assets
    this.onFailure = onFailure
    host.innerHTML = `
      <div class="preview-header">
        <h3 id="preview-heading">Page previews</h3>
        <button type="button" id="close-previews">Close previews</button>
      </div>
      <p class="note" id="preview-help"></p>
      <div id="preview-selection-actions" class="actions">
        <button type="button" id="select-all-pages">Select all pages</button>
        <button type="button" id="clear-page-selection">Clear page selection</button>
      </div>
      <p id="page-edit-status" role="status"></p>
      <p id="preview-status" role="status"></p>
      <div id="thumbnail-grid" class="thumbnail-grid" role="region"
        aria-label="Page thumbnails" tabindex="0"></div>
      <dialog id="page-preview" aria-labelledby="page-preview-heading">
        <h3 id="page-preview-heading"></h3>
        <button type="button" id="close-page-preview">Close page preview</button>
        <p id="page-preview-status" role="status"></p>
        <div id="page-preview-surface"></div>
      </dialog>
    `
    this.title = host.querySelector('#preview-heading')!
    this.status = host.querySelector('#preview-status')!
    this.grid = host.querySelector('#thumbnail-grid')!
    this.help = host.querySelector('#preview-help')!
    this.editStatus = host.querySelector('#page-edit-status')!
    this.selectionActions = host.querySelector('#preview-selection-actions')!
    this.dialog = host.querySelector('#page-preview')!
    this.pageTitle = host.querySelector('#page-preview-heading')!
    this.pageStatus = host.querySelector('#page-preview-status')!
    this.pageSurface = host.querySelector('#page-preview-surface')!
    host.querySelector('#close-previews')!.addEventListener('click', () => this.clear(true))
    host.querySelector('#close-page-preview')!.addEventListener('click', () => this.dialog.close())
    host.querySelector('#select-all-pages')!.addEventListener('click', () => {
      if (this.editing?.kind === 'select' && this.input) {
        this.editing.change(Array.from({ length: this.input.pages }, (_, index) => index + 1))
      }
    })
    host.querySelector('#clear-page-selection')!.addEventListener('click', () => {
      if (this.editing?.kind === 'select') this.editing.change([])
    })
    this.grid.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.drag) {
        event.preventDefault()
        this.cancelDrag()
        this.editStatus.textContent = 'Page order unchanged.'
      }
    })
    this.dialog.addEventListener('close', () => {
      if (!this.dialog.open) this.closeLargePage()
    })
  }

  get activeId(): string | undefined { return this.displayedId }

  async show(input: PreviewInput, editing: PreviewEditing): Promise<void> {
    this.clear()
    const generation = this.generation
    this.input = input
    this.editing = editing
    this.displayedId = input.id
    this.host.hidden = false
    this.title.textContent = `Pages: ${input.file.name}`
    this.status.textContent = 'Loading local page previews...'
    try {
      await this.closing
      if (generation !== this.generation) return
      const doc = this.document = new PreviewDocument()
      await doc.open(input.file, input.pages, this.assets)
      if (generation !== this.generation) return
      this.status.textContent = `${input.pages} pages. Scroll for thumbnails; open a page for a larger preview.`
      this.observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const number = Number((entry.target as HTMLElement).dataset.page)
          if (entry.isIntersecting) {
            this.visible.add(number)
            if (!this.thumbnails.has(number)) this.queued.add(number)
          } else {
            this.visible.delete(number)
            this.queued.delete(number)
          }
        }
        void this.drain(generation)
      }, { root: this.grid })
      for (let number = 1; number <= input.pages; number++) this.createCard(number)
      this.sync(input.id, this.editing!)
      this.grid.focus()
    } catch (error) {
      this.fail(error, generation)
    }
  }

  sync(id: string, editing: PreviewEditing): void {
    if (this.input?.id !== id) return
    this.cancelDrag()
    this.editing = editing
    const organizing = editing.kind === 'organize'
    this.selectionActions.hidden = organizing
    this.help.textContent = organizing
      ? 'Drag a page handle to its new position, or use Move earlier/later. Thumbnails reflect working rotations; opening a page shows the original source. Visual previews do not guarantee export compatibility.'
      : 'Check pages to include in this tool. Selection and page ranges stay in sync; opening a page does not select it. Visual previews do not guarantee export compatibility.'
    const order = organizing ? editing.pages.map((entry) => entry.page)
      : Array.from({ length: this.input.pages }, (_, index) => index + 1)
    const selected = new Set(editing.kind === 'select' ? editing.selected : [])
    this.editStatus.textContent = organizing
      ? `${order.length} pages in the working order.${order.length ? '' : ' Use Restore original pages to start again.'}`
      : editing.selected === undefined
        ? 'Enter valid page ranges or select thumbnails to replace the range.'
        : `${selected.size} of ${this.input.pages} pages selected.${selected.size ? '' : ' Select at least one page to export.'}`
    if (!this.cards.size) return
    const focused = this.grid.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined
    const included = new Set(order)
    for (const [number, card] of this.cards) {
      if (!included.has(number)) {
        this.observer?.unobserve(card)
        this.visible.delete(number)
        this.queued.delete(number)
        this.releaseThumbnail(number)
        card.remove()
      }
    }
    order.forEach((number, index) => {
      const card = this.cards.get(number)!
      const entry = organizing ? editing.pages[index] : undefined
      card.classList.toggle('is-selected', !organizing && selected.has(number))
      card.querySelector<HTMLInputElement>('input')!.checked = selected.has(number)
      card.querySelector<HTMLElement>('.page-selection')!.hidden = organizing
      card.querySelector<HTMLElement>('.page-arrangement')!.hidden = !organizing
      card.querySelector<HTMLElement>('.page-caption')!.textContent = entry
        ? `Page ${number} / position ${index + 1} (+${entry.rotation} degrees)` : `Page ${number}`
      card.querySelector<HTMLButtonElement>('[data-move="-1"]')!.disabled = index === 0
      card.querySelector<HTMLButtonElement>('[data-move="1"]')!.disabled = index === order.length - 1
      const image = card.querySelector<HTMLElement>('.thumbnail-image')
      if (image) image.style.transform = `rotate(${entry?.rotation ?? 0}deg)`
    })
    if (order.some((number, index) => this.grid.children[index] !== this.cards.get(number))) {
      this.grid.replaceChildren(...order.map((number) => this.cards.get(number)!))
    }
    if (focused) {
      if (focused.isConnected && !focused.matches(':disabled')) focused.focus({ preventScroll: true })
      else {
        const card = focused.closest('.page-card')
        const next = card?.isConnected ? card.querySelector<HTMLButtonElement>(
          '.page-arrangement button[data-move]:not(:disabled)',
        ) ?? card.querySelector<HTMLButtonElement>('.thumbnail') : undefined
        ;(next ?? this.grid).focus({ preventScroll: true })
      }
    }
    for (const number of order) this.observer?.observe(this.cards.get(number)!)
  }

  private createCard(number: number): void {
    const card = document.createElement('div')
    card.className = 'page-card'
    card.dataset.page = String(number)
    const label = document.createElement('label')
    label.className = 'page-selection'
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.setAttribute('aria-label', `Select page ${number}`)
    checkbox.addEventListener('change', () => {
      if (this.editing?.kind !== 'select') return
      const selected = new Set(this.editing.selected)
      if (checkbox.checked) selected.add(number)
      else selected.delete(number)
      this.editing.change([...selected].sort((a, b) => a - b))
    })
    label.append(checkbox, 'Include page')
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'thumbnail'
    button.setAttribute('aria-label', `Preview page ${number}`)
    const surface = document.createElement('span')
    surface.className = 'thumbnail-surface'
    surface.textContent = 'Thumbnail not loaded'
    const caption = document.createElement('span')
    caption.className = 'page-caption'
    button.append(surface, caption)
    button.addEventListener('click', () => this.openLargePage(number))
    const controls = document.createElement('div')
    controls.className = 'page-arrangement'
    const handle = document.createElement('button')
    handle.type = 'button'
    handle.className = 'page-drag-handle'
    handle.textContent = 'Drag'
    handle.setAttribute('aria-label', `Drag to reorder page ${number}`)
    handle.setAttribute('aria-describedby', 'preview-help')
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !event.isPrimary || this.editing?.kind !== 'organize') return
      event.preventDefault()
      this.cancelDrag()
      handle.focus({ preventScroll: true })
      this.drag = { page: number, pointer: event.pointerId, handle,
        x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, moved: false }
      handle.setPointerCapture(event.pointerId)
    })
    handle.addEventListener('pointermove', (event) => {
      const drag = this.drag
      if (!drag || drag.pointer !== event.pointerId) return
      drag.x = event.clientX
      drag.y = event.clientY
      if (!drag.moved && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 6) {
        drag.moved = true
        card.classList.add('is-dragging')
        this.trackDrag()
      }
    })
    handle.addEventListener('pointerup', (event) => {
      const drag = this.drag
      if (!drag || drag.pointer !== event.pointerId) return
      const target = drag.moved ? this.dropTarget(event.clientX, event.clientY) : undefined
      this.cancelDrag()
      if (target !== undefined) this.movePage(number, target)
    })
    handle.addEventListener('pointercancel', () => this.cancelDrag())
    handle.addEventListener('lostpointercapture', () => this.cancelDrag())
    controls.append(handle)
    for (const [text, action, offset] of [
      ['Move earlier', () => this.moveBy(number, -1), -1],
      ['Move later', () => this.moveBy(number, 1), 1],
      ['Rotate clockwise', () => this.changePage(number, false), undefined],
      ['Delete', () => this.changePage(number, true), undefined],
    ] as const) {
      const control = document.createElement('button')
      control.type = 'button'
      control.textContent = text
      control.setAttribute('aria-label', `${text}: page ${number}`)
      if (offset !== undefined) control.dataset.move = String(offset)
      control.addEventListener('click', action)
      controls.append(control)
    }
    card.append(label, button, controls)
    this.cards.set(number, card)
  }

  private moveBy(page: number, offset: number): void {
    if (this.editing?.kind !== 'organize') return
    const index = this.editing.pages.findIndex((entry) => entry.page === page)
    const target = this.editing.pages[index + offset]
    if (target) this.movePage(page, target.page)
  }

  private movePage(page: number, target: number): void {
    if (this.editing?.kind !== 'organize' || page === target) return
    const pages = [...this.editing.pages]
    const from = pages.findIndex((entry) => entry.page === page)
    const to = pages.findIndex((entry) => entry.page === target)
    if (from < 0 || to < 0) return
    pages.splice(to, 0, ...pages.splice(from, 1))
    this.editing.change(pages)
    this.editStatus.textContent = `Moved page ${page} to position ${to + 1}.`
  }

  private changePage(page: number, remove: boolean): void {
    if (this.editing?.kind !== 'organize') return
    this.editing.change(remove ? this.editing.pages.filter((entry) => entry.page !== page)
      : this.editing.pages.map((entry) => entry.page === page
        ? { page, rotation: (entry.rotation + 90) % 360 } : entry))
  }

  private dropTarget(x: number, y: number): number | undefined {
    const card = document.elementFromPoint(x, y)?.closest<HTMLElement>('.page-card')
    return card && this.grid.contains(card) ? Number(card.dataset.page) : undefined
  }

  private trackDrag(): void {
    const drag = this.drag
    if (!drag?.moved) return
    const rect = this.grid.getBoundingClientRect()
    if (drag.x >= rect.left && drag.x <= rect.right) {
      if (drag.y < rect.top + 32) this.grid.scrollTop -= 10
      else if (drag.y > rect.bottom - 32) this.grid.scrollTop += 10
    }
    const target = this.dropTarget(drag.x, drag.y)
    if (drag.target !== target) {
      if (drag.target !== undefined) this.cards.get(drag.target)?.classList.remove('is-drop-target')
      drag.target = target
      if (target !== undefined) {
        this.cards.get(target)?.classList.add('is-drop-target')
        this.editStatus.textContent = `Reordering page ${drag.page}. Release over this page to place it; Escape cancels.`
      }
    }
    this.dragFrame = requestAnimationFrame(() => this.trackDrag())
  }

  private cancelDrag(): void {
    const drag = this.drag
    this.drag = undefined
    if (this.dragFrame !== undefined) cancelAnimationFrame(this.dragFrame)
    this.dragFrame = undefined
    if (!drag) return
    this.cards.get(drag.page)?.classList.remove('is-dragging')
    if (drag.target !== undefined) this.cards.get(drag.target)?.classList.remove('is-drop-target')
    if (drag.handle.hasPointerCapture(drag.pointer)) drag.handle.releasePointerCapture(drag.pointer)
  }

  private openLargePage(number: number): void {
    if (!this.document || !this.input) return
    this.rendering?.abort()
    this.largePage = number
    if (this.largeCanvas) release(this.largeCanvas)
    this.largeCanvas = undefined
    this.pageSurface.replaceChildren()
    this.pageTitle.textContent = `Page ${number}: ${this.input.file.name}`
    this.pageStatus.textContent = 'Rendering page...'
    this.dialog.showModal()
    void this.drain(this.generation)
  }

  private closeLargePage(): void {
    const number = this.largePage
    this.largePage = undefined
    this.rendering?.abort()
    if (this.largeCanvas) release(this.largeCanvas)
    this.largeCanvas = undefined
    this.pageSurface.replaceChildren()
    if (number !== undefined) this.cards.get(number)?.querySelector<HTMLButtonElement>('.thumbnail')?.focus()
    void this.drain(this.generation)
  }

  private async drain(generation: number): Promise<void> {
    if (this.draining || !this.document || generation !== this.generation) return
    this.draining = true
    const doc = this.document
    try {
      while (generation === this.generation) {
        const large = this.largePage !== undefined && !this.largeCanvas
        if (this.dialog.open && !large) break
        const number = large ? this.largePage! : this.queued.values().next().value
        if (number === undefined) break
        this.queued.delete(number)
        if (!large && this.thumbnails.has(number)) continue
        const controller = this.rendering = new AbortController()
        try {
          const canvas = await doc.render(number, large, controller.signal)
          if (generation !== this.generation || controller.signal.aborted) {
            release(canvas)
            continue
          }
          canvas.setAttribute('aria-hidden', 'true')
          if (large) {
            if (this.largePage !== number || !this.dialog.open) {
              release(canvas)
              continue
            }
            this.largeCanvas = canvas
            this.pageSurface.replaceChildren(canvas)
            this.pageStatus.textContent = 'Page preview ready.'
          } else {
            const surface = this.grid.querySelector(`[data-page="${number}"] .thumbnail-surface`)
            if (!surface) {
              release(canvas)
              continue
            }
            const image = document.createElement('span')
            image.className = 'thumbnail-image'
            const rotation = this.editing?.kind === 'organize'
              ? this.editing.pages.find((entry) => entry.page === number)?.rotation ?? 0 : 0
            image.style.transform = `rotate(${rotation}deg)`
            image.append(canvas)
            surface.replaceChildren(image)
            this.thumbnails.set(number, canvas)
            this.evict()
          }
        } catch (error) {
          if (!controller.signal.aborted) throw error
          if (!large && generation === this.generation && this.visible.has(number)) {
            this.queued.add(number)
          }
        } finally {
          if (this.rendering === controller) this.rendering = undefined
        }
      }
    } catch (error) {
      this.fail(error, generation)
    } finally {
      this.draining = false
      // A new document may have become ready while the old render unwound.
      if (generation !== this.generation && this.document) void this.drain(this.generation)
    }
  }

  private evict(): void {
    while (this.thumbnails.size > MAX_THUMBNAILS) {
      const number = [...this.thumbnails.keys()].find((key) => !this.visible.has(key))
        ?? this.thumbnails.keys().next().value!
      this.releaseThumbnail(number)
    }
  }

  private releaseThumbnail(number: number): void {
    const canvas = this.thumbnails.get(number)
    if (!canvas) return
    const surface = canvas.closest('.thumbnail-surface')
    release(canvas)
    if (surface) surface.textContent = 'Thumbnail not loaded'
    this.thumbnails.delete(number)
  }

  private fail(error: unknown, generation: number): void {
    if (generation !== this.generation || !this.input) return
    const id = this.input.id
    const message = error instanceof PreviewError ? error.message
      : 'This PDF could not be previewed. Remove it and add it again to retry.'
    this.clear()
    this.displayedId = id
    this.host.hidden = false
    this.status.textContent = message
    this.onFailure(id, message)
  }

  clear(restoreFocus = false): void {
    const id = this.displayedId
    this.generation++
    this.cancelDrag()
    this.editing = undefined
    this.input = undefined
    this.displayedId = undefined
    this.observer?.disconnect()
    this.observer = undefined
    this.visible.clear()
    this.queued.clear()
    this.rendering?.abort()
    this.rendering = undefined
    this.largePage = undefined
    if (this.dialog.open) this.dialog.close()
    if (this.largeCanvas) release(this.largeCanvas)
    this.largeCanvas = undefined
    this.pageSurface.replaceChildren()
    for (const canvas of this.thumbnails.values()) release(canvas)
    this.thumbnails.clear()
    this.grid.replaceChildren()
    this.cards.clear()
    this.editStatus.textContent = ''
    if (this.document) this.closing = this.document.close()
    this.document = undefined
    this.host.hidden = true
    if (restoreFocus && id) document.getElementById(`preview-${id}`)?.focus()
  }
}
