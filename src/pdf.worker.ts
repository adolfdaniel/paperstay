/// <reference lib="webworker" />

import type { FailureCode, WorkerReply, WorkerRequest } from './worker-messages'
import { zipSync } from 'fflate'

type Engine = {
  default: (options: { module_or_path: WebAssembly.Module }) => Promise<unknown>
  engine_version: () => string
  inspect_pdf: (bytes: Uint8Array) => { pages: number }
  merge_pdfs: (inputs: Uint8Array[], selections: number[][]) => Uint8Array<ArrayBuffer>
  split_pdf: (bytes: Uint8Array, pages: number[]) => Uint8Array<ArrayBuffer>[]
  organize_pdf: (bytes: Uint8Array, pages: { page: number; rotation: number }[]) => Uint8Array<ArrayBuffer>
  images_to_pdf: (images: { width: number; height: number; pixels: Uint8Array }[],
    options: { size: string; landscape: boolean }) => Uint8Array<ArrayBuffer>
}

function archive(inputs: Uint8Array[], names: string[]): Uint8Array<ArrayBuffer> {
  if (!inputs.length || inputs.length > 200 || inputs.length !== names.length ||
    new Set(names).size !== names.length || names.some((name) => !/^[a-z0-9_-]+\.(pdf|png|jpg)$/.test(name))) {
    throw 'selection'
  }
  if (inputs.reduce((sum, bytes) => sum + bytes.length, 0) > 40 * 1024 * 1024) throw 'limit'
  const zipped = zipSync(Object.fromEntries(inputs.map((bytes, index) => [names[index], bytes])), { level: 0 })
  if (zipped.length > 40 * 1024 * 1024) throw 'limit'
  return zipped as Uint8Array<ArrayBuffer>
}

function failure(error: unknown, inputIndex?: number): WorkerReply {
  const codes: FailureCode[] = ['invalid', 'encrypted', 'unsupported', 'limit', 'selection']
  const detail = typeof error === 'object' && error !== null && 'code' in error
    ? error as { code: unknown; inputIndex?: number }
    : { code: error, inputIndex }
  return {
    ok: false,
    code: codes.includes(detail.code as FailureCode) ? (detail.code as FailureCode) : 'engine',
    inputIndex: detail.inputIndex ?? inputIndex,
  }
}

self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  try {
    const engine = (await import(/* @vite-ignore */ data.bindingsUrl)) as Engine
    await engine.default({ module_or_path: data.module })
    const { job } = data
    if (job.type === 'version') {
      self.postMessage({
        ok: true,
        result: { type: 'version', version: engine.engine_version() },
      } satisfies WorkerReply)
    } else if (job.type === 'inspect') {
      const documents = []
      for (const [index, bytes] of job.inputs.entries()) {
        try {
          documents.push(engine.inspect_pdf(new Uint8Array(bytes)))
        } catch (error) {
          self.postMessage(failure(error, index))
          return
        }
      }
      self.postMessage({
        ok: true,
        result: { type: 'inspect', documents },
      } satisfies WorkerReply)
    } else {
      if ((job.type === 'extract' || job.type === 'split') &&
        (job.inputs.length !== 1 || job.selections.length !== 1)) {
        self.postMessage(failure('selection'))
        return
      }
      let bytes: Uint8Array<ArrayBuffer>
      const inputs = job.inputs.map((input) => new Uint8Array(input))
      if (job.type === 'archive') {
        bytes = archive(inputs, job.names)
      } else if (job.type === 'images') {
        if (inputs.length !== job.dimensions.length) throw 'invalid'
        bytes = engine.images_to_pdf(inputs.map((pixels, index) => ({ ...job.dimensions[index], pixels })), job.options)
      } else if (job.type === 'organize') {
        if (inputs.length !== 1) throw 'selection'
        bytes = engine.organize_pdf(inputs[0], job.pages)
      } else if (job.type === 'split') {
        const pages = job.selections[0]
        if (!pages.length || pages.length > 200 || new Set(pages).size !== pages.length) throw 'selection'
        const parts = engine.split_pdf(inputs[0], pages)
        bytes = archive(parts, pages.map((page) => `page-${String(page).padStart(4, '0')}.pdf`))
      } else {
        bytes = engine.merge_pdfs(inputs, job.selections)
      }
      self.postMessage(
        { ok: true, result: { type: job.type, bytes } } satisfies WorkerReply,
        [bytes.buffer],
      )
    }
  } catch (error) {
    self.postMessage(failure(error))
  }
}
