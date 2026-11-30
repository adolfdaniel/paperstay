export type Job =
  | { type: 'version' }
  | { type: 'inspect'; inputs: ArrayBuffer[] }
  | { type: 'merge'; inputs: ArrayBuffer[]; selections: number[][] }

export type WorkerRequest = {
  module: WebAssembly.Module
  bindingsUrl: string
  job: Job
}

export type JobResult =
  | { type: 'version'; version: string }
  | { type: 'inspect'; documents: { pages: number }[] }
  | { type: 'merge'; bytes: Uint8Array<ArrayBuffer> }

export type FailureCode =
  | 'invalid'
  | 'encrypted'
  | 'unsupported'
  | 'limit'
  | 'selection'
  | 'cancelled'
  | 'engine'
  | 'timeout'

export type WorkerReply =
  | { ok: true; result: JobResult }
  | { ok: false; code: FailureCode; inputIndex?: number }
