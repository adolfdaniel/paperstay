export type Job =
  | { type: 'version' }
  | { type: 'inspect'; inputs: ArrayBuffer[] }
  | { type: 'merge'; inputs: ArrayBuffer[]; selections: number[][] }
  | { type: 'extract'; inputs: [ArrayBuffer]; selections: [number[]] }
  | { type: 'split'; inputs: [ArrayBuffer]; selections: [number[]] }
  | { type: 'organize'; inputs: [ArrayBuffer]; pages: { page: number; rotation: number }[] }
  | { type: 'images'; inputs: ArrayBuffer[]; dimensions: { width: number; height: number }[];
      options: { size: 'image' | 'a4' | 'letter'; landscape: boolean } }
  | { type: 'archive'; inputs: ArrayBuffer[]; names: string[] }

export type WorkerRequest = {
  module: WebAssembly.Module
  bindingsUrl: string
  job: Job
}

export type JobResult =
  | { type: 'version'; version: string }
  | { type: 'inspect'; documents: { pages: number }[] }
  | { type: 'merge' | 'extract' | 'split' | 'organize' | 'images' | 'archive'; bytes: Uint8Array<ArrayBuffer> }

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
