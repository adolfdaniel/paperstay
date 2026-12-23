import { ProcessingError, readInputs } from './processing'
import { PreviewDocument, PreviewError, preparePreviews } from './preview-engine'

const MAX_PIXELS = 16_000_000
export type ImageOptions = { size: 'image' | 'a4' | 'letter'; landscape: boolean }
export type RasterOptions = { format: 'png' | 'jpeg'; dpi: 72 | 150 | 300; quality: number }
type Assets = Awaited<ReturnType<typeof preparePreviews>>

function dimensions(bytes: ArrayBuffer): { width: number; height: number } {
  const data = new Uint8Array(bytes), view = new DataView(bytes)
  let width = 0, height = 0
  if (data.length >= 33 && [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => data[i] === n)) {
    if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) throw new ProcessingError('invalid')
    width = view.getUint32(16)
    height = view.getUint32(20)
    if (data[24] !== 8 || ![0, 2, 3, 4, 6].includes(data[25]) || data[28] !== 0) {
      throw new ProcessingError('unsupported')
    }
    for (let offset = 8; offset + 12 <= data.length;) {
      const length = view.getUint32(offset)
      if (length > data.length - offset - 12) throw new ProcessingError('invalid')
      const kind = view.getUint32(offset + 4)
      if ([0x69434350, 0x6163544c, 0x65584966].includes(kind)) throw new ProcessingError('unsupported')
      offset += length + 12
    }
  } else if (data.length >= 4 && data[0] === 255 && data[1] === 216) {
    for (let offset = 2; offset + 4 <= data.length;) {
      if (data[offset++] !== 255) throw new ProcessingError('invalid')
      while (data[offset] === 255) offset++
      const marker = data[offset++]
      if (marker === 0xda || marker === 0xd9) break
      if (offset + 2 > data.length) throw new ProcessingError('invalid')
      const length = view.getUint16(offset)
      if (length < 2 || offset + length > data.length) throw new ProcessingError('invalid')
      if (marker === 0xe2 && String.fromCharCode(...data.slice(offset + 2, offset + 13)) === 'ICC_PROFILE') {
        throw new ProcessingError('unsupported')
      }
      if ([0xc0, 0xc2].includes(marker)) {
        if (length < 8 || data[offset + 2] !== 8 || ![1, 3].includes(data[offset + 7])) {
          throw new ProcessingError('unsupported')
        }
        height = view.getUint16(offset + 3)
        width = view.getUint16(offset + 5)
      } else if ([0xc1, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        throw new ProcessingError('unsupported')
      }
      offset += length
    }
  } else {
    throw new ProcessingError('invalid')
  }
  if (!width || !height) throw new ProcessingError('invalid')
  if (width > 8192 || height > 8192 || width * height > MAX_PIXELS) throw new ProcessingError('limit')
  return { width, height }
}

async function decode(file: Blob, signal: AbortSignal): Promise<ImageBitmap> {
  if (signal.aborted) throw new ProcessingError('cancelled')
  return new Promise((resolve, reject) => {
    const abort = () => reject(new ProcessingError('cancelled'))
    signal.addEventListener('abort', abort, { once: true })
    void createImageBitmap(file, { imageOrientation: 'from-image' }).then((bitmap) => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) {
        bitmap.close()
        reject(new ProcessingError('cancelled'))
      } else {
        resolve(bitmap)
      }
    }, () => {
      signal.removeEventListener('abort', abort)
      reject(new ProcessingError('invalid'))
    })
  })
}

export function encodeRaster(canvas: HTMLCanvasElement, type: string, quality: number, signal: AbortSignal): Promise<Blob> {
  if (signal.aborted) return Promise.reject(new ProcessingError('cancelled'))
  return new Promise((resolve, reject) => {
    const abort = () => reject(new ProcessingError('cancelled'))
    signal.addEventListener('abort', abort, { once: true })
    try {
      canvas.toBlob((blob) => {
        signal.removeEventListener('abort', abort)
        if (signal.aborted) reject(new ProcessingError('cancelled'))
        else if (blob) resolve(blob)
        else reject(new ProcessingError('engine'))
      }, type, quality)
    } catch (error) {
      signal.removeEventListener('abort', abort)
      reject(error)
    }
  })
}

async function verifyReadback(signal: AbortSignal): Promise<void> {
  const canvas = document.createElement('canvas'), check = document.createElement('canvas')
  let bitmap: ImageBitmap | undefined
  const message = 'Canvas readback is blocked or altered by browser privacy protection. Allow unmodified canvas access for this app to convert images.'
  try {
    canvas.width = canvas.height = check.width = check.height = 8
    const pattern = new ImageData(8, 8)
    for (let index = 0; index < pattern.data.length; index += 4) {
      pattern.data[index] = (index * 17) % 256
      pattern.data[index + 1] = (index * 31 + 23) % 256
      pattern.data[index + 2] = (index * 7 + 41) % 256
      pattern.data[index + 3] = 255
    }
    const context = canvas.getContext('2d')!
    context.putImageData(pattern, 0, 0)
    const matches = (data: Uint8ClampedArray) => pattern.data.every((byte, index) => byte === data[index])
    if (!matches(context.getImageData(0, 0, 8, 8).data)) throw new PreviewError(message)
    bitmap = await decode(await encodeRaster(canvas, 'image/png', 1, signal), signal)
    const target = check.getContext('2d')!
    target.drawImage(bitmap, 0, 0)
    if (!matches(target.getImageData(0, 0, 8, 8).data)) throw new PreviewError(message)
  } catch (error) {
    if (signal.aborted) throw new ProcessingError('cancelled')
    throw new PreviewError(message)
  } finally {
    bitmap?.close()
    canvas.width = canvas.height = check.width = check.height = 0
  }
}

export async function inspectImages(
  files: File[], signal: AbortSignal, loaded?: ReadonlyMap<File, ArrayBuffer>,
): Promise<{ width: number; height: number }[]> {
  const result = []
  let total = 0
  for (const [index, file] of files.entries()) {
    try {
      const known = loaded?.get(file)
      const bytes = known ?? (await readInputs([file], signal))[0]
      const size = dimensions(bytes)
      total += size.width * size.height
      if (total > MAX_PIXELS) throw new ProcessingError('limit')
      // Decoding the File itself would read it from disk or cloud storage again.
      const bitmap = await decode(known ? new Blob([known], { type: file.type }) : file, signal)
      try {
        if (bitmap.width * bitmap.height !== size.width * size.height) throw new ProcessingError('invalid')
        result.push({ width: bitmap.width, height: bitmap.height })
      } finally {
        bitmap.close()
      }
    } catch (error) {
      if (error instanceof ProcessingError) throw new ProcessingError(error.code, index)
      throw error
    }
  }
  return result
}

export async function imagePixels(files: File[], signal: AbortSignal) {
  await verifyReadback(signal)
  await inspectImages(files, signal)
  const inputs: ArrayBuffer[] = []
  const sizes: { width: number; height: number }[] = []
  for (const file of files) {
    const bitmap = await decode(file, signal)
    const canvas = document.createElement('canvas')
    try {
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(bitmap, 0, 0)
      const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data
      const rgb = new Uint8Array(canvas.width * canvas.height * 3)
      for (let source = 0, target = 0; source < rgba.length; source += 4) {
        rgb[target++] = rgba[source]
        rgb[target++] = rgba[source + 1]
        rgb[target++] = rgba[source + 2]
      }
      if (signal.aborted) throw new ProcessingError('cancelled')
      sizes.push({ width: canvas.width, height: canvas.height })
      inputs.push(rgb.buffer)
    } finally {
      bitmap.close()
      canvas.width = canvas.height = 0
    }
  }
  return { inputs, dimensions: sizes }
}

export async function renderPages(
  file: File, count: number, pages: number[], assets: Assets, dpi: 72 | 150 | 300,
  signal: AbortSignal, visit: (canvas: HTMLCanvasElement, page: number) => Promise<void>,
): Promise<void> {
  await verifyReadback(signal)
  const doc = new PreviewDocument()
  const abort = () => { void doc.close() }
  signal.addEventListener('abort', abort, { once: true })
  try {
    if (signal.aborted) throw new ProcessingError('cancelled')
    await doc.open(file, count, assets)
    for (const page of pages) {
      if (signal.aborted) throw new ProcessingError('cancelled')
      const canvas = await doc.render(page, { dpi }, signal)
      try {
        await visit(canvas, page)
      } finally {
        canvas.width = canvas.height = 0
      }
    }
  } finally {
    signal.removeEventListener('abort', abort)
    await doc.close()
  }
}

export async function rasterize(
  file: File, count: number, pages: number[], assets: Assets, options: RasterOptions, signal: AbortSignal,
): Promise<{ inputs: ArrayBuffer[]; names: string[] }> {
  const inputs: ArrayBuffer[] = [], names: string[] = []
  let total = 0
  await renderPages(file, count, pages, assets, options.dpi, signal, async (canvas, page) => {
    const blob = await encodeRaster(canvas, `image/${options.format}`, options.quality, signal)
    if (signal.aborted) throw new ProcessingError('cancelled')
    total += blob.size
    if (total > 40 * 1024 * 1024) throw new ProcessingError('limit')
    inputs.push(await blob.arrayBuffer())
    names.push(`page-${String(page).padStart(4, '0')}.${options.format === 'png' ? 'png' : 'jpg'}`)
  })
  return { inputs, names }
}
