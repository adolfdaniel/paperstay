# Paperstay: local-first PDF toolkit

Status: Draft product and technical specification

## 1. Product

An open-source website for everyday PDF work that processes documents on the
user's device. No account, document upload, or document-processing server is
required.

The primary promise is: **Your documents are processed locally and are not
uploaded.**

The project is named Paperstay. The application is MIT licensed; third-party
components retain their own licenses. A public experimental preview is permitted,
with compatibility disclosures; it is not certification of the stable-release
acceptance criteria below.

## 2. Decisions

- Prefer Rust compiled to WebAssembly for document processing.
- Allow JavaScript libraries where they provide necessary capabilities.
- Evaluate non-Rust processing engines separately; do not assume approval.
- Use PDF.js for previews and PDF-to-image rendering.
- Deliver a static website with an installable, offline-capable application.
- Ship core document organization and image conversion before advanced tools.
- Select libraries through a compatibility and licensing evaluation, not language
  preference alone.

Rust reduces memory-safety risks in safe Rust code. It does not eliminate risks
from `unsafe` code, C/C++ dependencies, malformed documents, resource exhaustion,
or application logic. WASM provides additional isolation, not a privacy guarantee.

## 3. Users and goals

The initial audience is individuals handling personal or sensitive documents who
want a convenient browser workflow without sending documents to a processor.

Users must be able to:

- Open the website, select local files, perform a task, and download the result.
- Understand which operations change document fidelity or discard features.
- Use installed tools offline after their assets have been downloaded.
- Self-host the same application without configuring a processing backend.
- Inspect the source and build a version independent of the hosted deployment.

## 4. First-release scope

| Tool | Required behavior |
| --- | --- |
| Merge | Combine selected PDF pages in an explicit user-defined order. |
| Split/extract | Export a selected page range as one PDF, or selected pages as separate PDFs in a ZIP. |
| Organize | Reorder, rotate in 90-degree increments, and delete pages before exporting one PDF. |
| Images to PDF | Convert JPEG and PNG files into a PDF in a user-defined order. |
| PDF to images | Export selected pages as PNG or JPEG files, packaged in a ZIP when multiple images are produced. |

Shared behavior:

- Local file picker and drag-and-drop input.
- Page thumbnails with accessible selection and reordering controls.
- Page ranges displayed and entered using one-based page numbers.
- Range selection rejects invalid or out-of-bounds entries; overlapping ranges
  select a page once and retain document order.
- Merge input order follows the visible list, never asynchronous load order.
- Rotation is relative to the page's existing rotation.
- Deleting or deselecting every page prevents export with a clear explanation.
- Changes remain a non-destructive working plan until export.
- Originals are never overwritten.
- Output names are editable, sanitized, and made unique inside ZIP archives.
- Progress, cancellation, actionable errors, and a clear-session action.

Images-to-PDF options:

- Default to one image per page, fitted without cropping.
- Support image-sized pages and A4/Letter portrait or landscape pages.
- Respect supported image orientation metadata.
- Composite transparency onto white when the output representation requires it.
- Do not silently embed original image metadata; re-encode or strip supported
  metadata before embedding and verify that behavior.

PDF-to-image options:

- Default to PNG at 150 DPI; offer 72, 150, and 300 DPI subject to resource limits.
- Expose a JPEG quality option and explain that JPEG is lossy.
- Render the visible page using its effective crop and rotation.
- Rasterize to a white background for JPEG.
- State that exported images do not retain selectable text or PDF accessibility
  structure.

OCR extension (explicitly requested after the initial six tools):

- Recognize upright English scanned-PDF pages into UTF-8 plain text, not a
  searchable PDF or guaranteed transcription.
- Reuse strict PDF admission, one-based range selection, and result continuation.
- Render and recognize sequentially at 150 DPI; at most five selected pages,
  two minutes per OCR job, and 2 MiB of text.
- Self-host pinned worker, portable LSTM WASM, and English model assets, prepare
  and verify them before recognition, and disable worker HTTP fallback
  and language-data persistence. Start static downloads at application startup,
  independently of document operations and without blocking the existing tools.
- Cancellation, failure, or timeout must terminate OCR/PDF workers and discard
  partial text. Surface uncertainty and require review of recognition results.
- Failure to prepare OCR must not disable the existing PDF tools.

## 5. Explicit non-goals

The first release does not provide:

- Compression, true redaction, or sanitization guarantees.
- Password protection, password removal, or encrypted-document processing.
- Editing existing text as in a word processor.
- Office document conversions.
- Digital signing or signature-preserving modifications.
- Cloud storage integrations, accounts, collaboration, or server fallbacks.
- Guaranteed preservation of PDF/A, PDF/UA, tags, or every interactive feature.
- Unlimited document sizes or guaranteed secure erasure from a user's device.

Advanced features require separate specifications and compatibility evaluations.
A black rectangle or overlay must never be presented as redaction.

## 6. Main workflow

1. Select a tool and local files.
2. Validate inputs and inspect supported document features.
3. Show thumbnails, file order, and any compatibility warnings.
4. Configure the operation using a visible working plan.
5. Explicitly acknowledge any supported but lossy behavior.
6. Process locally, with progress and a cancel action.
7. Download the result; keep the session available until cleared or closed.

Reject encrypted documents in the first release, even if a preview engine can
open them. Never silently flatten a PDF to images to make an operation succeed.

For malformed or unsupported files, identify the affected file and offer removal
or cancellation. Do not silently omit pages or return a partial result as success.

Warn that modifications generally invalidate digital signatures. Add a specific
warning when supported inspection detects signatures; do not claim that absence
of a warning proves a document is unsigned.

## 7. Architecture

```text
Static application
  |
  +-- Session and working-plan module
  |
  +-- Preview module --> PDF.js worker
  |
  +-- Processing module --> dedicated worker
                             |
                             +-- Rust/WASM operations
                             +-- approved JavaScript operations
  |
  +-- Local downloads
```

Use TypeScript and Vite for the browser application, Cargo for Rust, and
wasm-bindgen-compatible browser bindings. The UI framework is an implementation
choice, not a dependency of the processing module.

### Processing interface and seam

The seam between the UI and processing is a job interface: input files, an
operation-specific working plan, cancellation, progress, and a result containing
output files and structured warnings.

Keep parsing, engine selection, worker communication, resource cleanup, and error
translation inside the processing module. Callers must not manage engine
document handles or WASM memory directly.

Use a discriminated request type for the supported operations rather than a
generic command string with arbitrary options. Errors distinguish invalid input,
unsupported features, resource limits, cancellation, and processing failures.
Never include document content or passwords in diagnostic output.

Select one documented implementation per operation. Do not add a generic
swappable-engine framework before multiple implementations actually exist.
Never silently retry with an engine that changes fidelity or licensing behavior.

### Worker and memory lifecycle

- Process one export job at a time in the first release.
- Render thumbnails lazily and retain a bounded cache.
- Bound preview concurrency independently of export processing.
- Transfer buffers where ownership allows; avoid base64 document representations.
- Account for copies between browser memory and WASM linear memory.
- Keep original local File references available for retries.
- Support cancelling loading, rendering, and exporting.
- Terminate a processing worker when cooperative cancellation cannot interrupt
  synchronous work; recreate it before the next job.
- Release engine handles and object URLs when no longer needed.
- Clearing a session cancels its jobs, clears previews and references, and
  terminates its workers.

Cleanup reduces retention but is not a guarantee of physical memory erasure.

## 8. Engine feasibility gate

Before building the full toolset, prove a vertical slice: load two PDFs, preview
them, merge selected pages in Rust/WASM, and download a valid result.

Evaluate Rust candidates for:

- Browser/WASM support without server or filesystem assumptions.
- Coverage of page copying, inherited page properties, rotation, and image input.
- Handling of fonts, images, annotations, links, forms, and document-level objects.
- Maintenance, dependency licenses, `unsafe` usage, and native dependencies.
- Output validity, fidelity, time, peak memory, and cancellation behavior.

Use pdf-lib as a possible JavaScript implementation where Rust candidates do not
meet the release criteria. Adopt it explicitly per operation, with the same
compatibility requirements.

MuPDF or another C/C++ WASM engine requires a separate decision recording its
capability benefit, memory-safety tradeoffs, download cost, and licensing impact.
A Rust wrapper does not remove the native engine's memory-safety risks.

Deliverables from this gate are an engine decision, a capability matrix, measured
resource limits, and a small set of working compatibility fixtures.

## 9. Document fidelity contract

For supported PDF-to-PDF operations:

- Preserve vector content, selectable text, fonts, visible images, page geometry,
  and effective rotation.
- Do not rasterize pages as an undocumented fallback.
- Support mixed page sizes and non-default crop boxes.
- Preserve supported annotations and interactive features, remapping page
  references where necessary.
- Document behavior for bookmarks, links, forms, attachments, layers, metadata,
  accessibility tags, and signatures.

The engine evaluation must classify each feature as preserved, rejected, or
discarded with an explicit warning. Unknown or untested complex features are not
advertised as supported. Known unsupported features that could change visible
content or produce misleading output block the operation.

Do not silently remove interactive features. Where a deliberate loss is allowed,
explain it before export and require acknowledgment.

This toolkit is not a document sanitizer. Rewriting or merging does not prove
that hidden data, attachments, metadata, or previous sensitive content is absent.

## 10. Privacy and deployment requirements

- No document-processing backend, upload endpoint, telemetry, ads, session replay,
  or third-party runtime scripts.
- Self-host JavaScript, WASM, workers, fonts, icons, and other runtime assets.
- Do not place document bytes, extracted text, filenames, thumbnails, passwords,
  or job details in URLs, analytics, logs, or crash reports.
- Do not persist documents, working plans, previews, or results in browser storage
  by default.
- Application caches contain application assets only.
- Local document operations must not trigger network requests; application
  installation, updates, and explicit offline-tool downloads are separate.
- Use restrictive Content Security Policy and relevant response headers,
  permitting only the capabilities required by the selected engines.
- Do not execute PDF scripts, launch actions, or automatically fetch embedded
  external resources. Open supported links only on explicit user action.

Host privacy documentation must distinguish document processing from ordinary
hosting access logs, which may contain IP addresses and request metadata.

Publish versioned releases, dependency lockfiles, license notices, and documented
build/self-hosting instructions. Build reproducibility is a goal to measure, not a
claim to make without verification.

A hosted application still requires trust in delivered code. Self-hosting and
independently built releases offer alternatives; open source alone does not prove
that a hosted deployment matches its source.

## 11. Offline behavior

Show whether the core application and its required engines are ready offline.
Provide an explicit action to download missing offline assets.

After successful preparation, all first-release workflows must work with network
access disabled. A missing asset must produce an actionable message, never an
upload fallback.

Version application assets and engines together. Activate updates between
sessions, not during active jobs; do not force reloads while documents are open.
Explain that browser storage eviction may require downloading application assets
again.

## 12. Resource limits and browser support

Enforce limits for input bytes, page count, decoded image pixels, concurrent
renders, output size, and job duration. Exact defaults are release blockers to be
set from the engine feasibility measurements, not arbitrary promises.

Validate dimensions before allocating large render surfaces where possible.
Resource failures must leave the application usable and must not silently produce
incomplete output. Workers improve responsiveness but do not guarantee isolation
from browser-wide out-of-memory termination.

Target current desktop Chrome, Edge, Firefox, and Safari. Record the exact tested
versions in each release. Mobile support is best-effort until separately measured;
do not market desktop document-size limits as safe on mobile.

Core processing must not require SharedArrayBuffer or WASM threads. If a later
optimization needs cross-origin isolation, retain a supported single-threaded
path or revise the deployment requirements explicitly.

All primary workflows must support keyboard use, visible focus, meaningful labels,
screen-reader status announcements, and non-drag alternatives to page reordering.
Target WCAG 2.2 AA for the application interface.

## 13. Licensing

Select the application license before publishing the repository. Prefer a
permissive license if all required dependencies permit that distribution.

Record licenses for direct and transitive dependencies, WASM engines, fonts, and
other bundled assets. Shipping a dependency as a worker or loading it dynamically
does not automatically avoid its license obligations.

An AGPL engine requires an explicitly compatible distribution decision or an
appropriate commercial agreement. Do not describe the complete application as
permissively licensed until the dependency review supports that claim.

## 14. Acceptance criteria

The first release is ready only when:

1. Every scoped tool completes its workflow with supported fixtures and produces
   files readable by independent PDF software or image decoders.
2. Page selection, order, rotation, geometry, and visible content match the user's
   working plan, including mixed page sizes and overlapping range input.
3. Representative non-Latin text, embedded fonts, images, annotations, forms, and
   document-level features follow the published fidelity contract.
4. Malformed files, encrypted files, unsupported features, empty selections, and
   resource-limit failures produce clear errors without silent data loss.
5. Cancellation works during heavy processing, subsequent jobs still work, and
   repeated jobs do not retain session resources without bound.
6. Every first-release tool works offline after preparation.
7. Browser automation observes no network requests during document operations,
   including rendering, cancellation, errors, and export. Storage inspection
   confirms that document-derived data is not persisted.
8. Keyboard-only operation and screen-reader status reporting cover all primary
   workflows.
9. The documented static self-hosted build works without third-party runtime
   dependencies.
10. Dependency licensing, browser compatibility, resource limits, and known
    document limitations are published.

Use synthetic or explicitly redistributable fixtures, never real sensitive
documents. Combine Rust tests, browser integration tests, independent output
inspection, and visual comparisons with tolerances for rendering differences.
Test user-visible behavior through the processing interface rather than private
engine details.

## 15. Delivery sequence

1. Feasibility: prove the Rust/WASM vertical slice, evaluate fidelity and licenses,
   and establish resource budgets.
2. Core: implement merge, split/extract, and organize with shared working-plan UX.
3. Images: add both conversion directions with explicit fidelity controls.
4. Release hardening: complete offline installation, privacy checks, accessibility,
   browser compatibility, and self-hosting documentation.

No phase adds compression, OCR, redaction, or a server fallback implicitly.
