import PdfWorker from './pdf.worker?worker&inline'
import type { FailureCode, Job, JobResult, WorkerReply } from './worker-messages'

export const MAX_INPUT_BYTES = 20 * 1024 * 1024
export const MAX_FILES = 20
const TIMEOUT_MS = 30_000

export class ProcessingError extends Error {
  readonly code: FailureCode
  readonly inputIndex?: number

  constructor(code: FailureCode, inputIndex?: number) {
    super(code)
    this.code = code
    this.inputIndex = inputIndex
  }
}

export class Processor {
  private active?: () => void
  private readonly module: WebAssembly.Module
  private readonly bindingsUrl: string

  constructor(module: WebAssembly.Module, bindingsUrl: string) {
    this.module = module
    this.bindingsUrl = bindingsUrl
  }

  async run(job: Job, signal: AbortSignal): Promise<JobResult> {
    if (signal.aborted) throw new ProcessingError('cancelled')
    if (this.active) throw new ProcessingError('engine')
    return new Promise((resolve, reject) => {
      const worker = new PdfWorker()
      let settled = false
      const finish = (result?: JobResult, error?: ProcessingError) => {
        if (settled) return
        settled = true
        worker.terminate()
        window.clearTimeout(timeout)
        signal.removeEventListener('abort', cancel)
        this.active = undefined
        if (error) reject(error)
        else resolve(result!)
      }
      const cancel = () => finish(undefined, new ProcessingError('cancelled'))
      const timeout = window.setTimeout(
        () => finish(undefined, new ProcessingError('timeout')),
        TIMEOUT_MS,
      )
      this.active = cancel
      signal.addEventListener('abort', cancel, { once: true })
      worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
        if (data.ok) finish(data.result)
        else finish(undefined, new ProcessingError(data.code, data.inputIndex))
      }
      worker.onerror = () => finish(undefined, new ProcessingError('engine'))
      worker.onmessageerror = () => finish(undefined, new ProcessingError('engine'))
      try {
        worker.postMessage(
          { module: this.module, bindingsUrl: this.bindingsUrl, job },
          job.type === 'version' ? [] : job.inputs,
        )
      } catch {
        finish(undefined, new ProcessingError('engine'))
      }
    })
  }

  dispose(): void {
    this.active?.()
    URL.revokeObjectURL(this.bindingsUrl)
  }
}

export async function prepareProcessor(): Promise<Processor> {
  const base = import.meta.env.BASE_URL
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), TIMEOUT_MS)
  let bindingsUrl: string | undefined
  try {
    const [bindings, binary] = await Promise.all(
      ['pdf_core.js', 'pdf_core_bg.wasm'].map(async (name) => {
        const response = await fetch(`${base}wasm/${name}`, { signal: controller.signal })
        if (!response.ok) throw new ProcessingError('engine')
        return response
      }),
    )
    const [source, bytes] = await Promise.all([bindings.text(), binary.arrayBuffer()])
    const module = await WebAssembly.compile(bytes)
    bindingsUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    return new Processor(module, bindingsUrl)
  } catch {
    if (bindingsUrl) URL.revokeObjectURL(bindingsUrl)
    throw new ProcessingError('engine')
  } finally {
    controller.abort()
    window.clearTimeout(timeout)
  }
}

export async function readInputs(
  files: File[], signal: AbortSignal, onProgress?: (index: number, loaded: number) => void,
): Promise<ArrayBuffer[]> {
  if (
    files.length === 0 ||
    files.length > MAX_FILES ||
    files.reduce((total, file) => total + file.size, 0) > MAX_INPUT_BYTES
  ) {
    throw new ProcessingError('limit')
  }
  const inputs = []
  for (const [index, file] of files.entries()) {
    if (signal.aborted) throw new ProcessingError('cancelled')
    if (file.size === 0) throw new ProcessingError('invalid', index)
    onProgress?.(index, 0)
    inputs.push(await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      const cleanup = () => signal.removeEventListener('abort', abort)
      const abort = () => reader.abort()
      reader.onprogress = (event) => onProgress?.(index, event.loaded)
      reader.onload = () => {
        cleanup()
        resolve(reader.result as ArrayBuffer)
      }
      reader.onerror = () => {
        cleanup()
        reject(new ProcessingError('invalid', index))
      }
      reader.onabort = () => {
        cleanup()
        reject(new ProcessingError('cancelled'))
      }
      signal.addEventListener('abort', abort, { once: true })
      reader.readAsArrayBuffer(file)
    }))
  }
  if (signal.aborted) throw new ProcessingError('cancelled')
  return inputs
}

export function selectPages(value: string, count: number): number[] {
  const selected = new Set<number>()
  for (const part of value.split(',')) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part)
    if (!match) throw new ProcessingError('selection')
    const first = Number(match[1])
    const last = Number(match[2] ?? match[1])
    if (!Number.isSafeInteger(first) || first < 1 || last < first || last > count) {
      throw new ProcessingError('selection')
    }
    for (let page = first; page <= last; page++) selected.add(page)
  }
  return [...selected].sort((a, b) => a - b)
}

export function outputName(value: string, fallback = 'merged'): string {
  const cleaned = value.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .replace(/\.pdf$/i, '')
    .slice(0, 100)
  return `${cleaned || fallback}.pdf`
}
