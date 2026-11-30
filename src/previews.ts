import { PreviewDocument, PreviewError, preparePreviews } from './preview-engine'

type PreviewInput = { id: string; file: File; pages: number }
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
      <p class="note">Visual previews are not a guarantee of export compatibility.
        Choose page ranges in the file list; opening a page does not select it.</p>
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
    this.dialog = host.querySelector('#page-preview')!
    this.pageTitle = host.querySelector('#page-preview-heading')!
    this.pageStatus = host.querySelector('#page-preview-status')!
    this.pageSurface = host.querySelector('#page-preview-surface')!
    host.querySelector('#close-previews')!.addEventListener('click', () => this.clear(true))
    host.querySelector('#close-page-preview')!.addEventListener('click', () => this.dialog.close())
    this.dialog.addEventListener('close', () => {
      if (!this.dialog.open) this.closeLargePage()
    })
  }

  get activeId(): string | undefined { return this.displayedId }

  async show(input: PreviewInput): Promise<void> {
    this.clear()
    const generation = this.generation
    this.input = input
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
      for (let number = 1; number <= input.pages; number++) {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'thumbnail'
        button.dataset.page = String(number)
        button.setAttribute('aria-label', `Preview page ${number}`)
        const surface = document.createElement('span')
        surface.className = 'thumbnail-surface'
        surface.textContent = 'Thumbnail not loaded'
        const label = document.createElement('span')
        label.textContent = `Page ${number}`
        button.append(surface, label)
        button.addEventListener('click', () => this.openLargePage(number))
        this.grid.append(button)
        this.observer.observe(button)
      }
      this.grid.focus()
    } catch (error) {
      this.fail(error, generation)
    }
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
    this.largePage = undefined
    this.rendering?.abort()
    if (this.largeCanvas) release(this.largeCanvas)
    this.largeCanvas = undefined
    this.pageSurface.replaceChildren()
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
            surface.replaceChildren(canvas)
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
      const canvas = this.thumbnails.get(number)!
      const surface = canvas.parentElement
      release(canvas)
      if (surface) surface.textContent = 'Thumbnail not loaded'
      this.thumbnails.delete(number)
    }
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
    if (this.document) this.closing = this.document.close()
    this.document = undefined
    this.host.hidden = true
    if (restoreFocus && id) document.getElementById(`preview-${id}`)?.focus()
  }
}
