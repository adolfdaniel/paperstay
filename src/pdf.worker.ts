/// <reference lib="webworker" />

import type { FailureCode, WorkerReply, WorkerRequest } from './worker-messages'

type Engine = {
  default: (options: { module_or_path: WebAssembly.Module }) => Promise<unknown>
  engine_version: () => string
  inspect_pdf: (bytes: Uint8Array) => { pages: number }
  merge_pdfs: (inputs: Uint8Array[], selections: number[][]) => Uint8Array<ArrayBuffer>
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
      const bytes = engine.merge_pdfs(
        job.inputs.map((input) => new Uint8Array(input)),
        job.selections,
      )
      self.postMessage(
        { ok: true, result: { type: 'merge', bytes } } satisfies WorkerReply,
        [bytes.buffer],
      )
    }
  } catch (error) {
    self.postMessage(failure(error))
  }
}
