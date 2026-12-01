# Implementation plan

Status: Experimental workflows implemented through P3/P4 and P5 offline installation; see
[COMPATIBILITY.md](COMPATIBILITY.md) for evidence and outstanding gates.

Source of truth: [SPEC.md](SPEC.md). This plan sequences implementation without
expanding first-release scope. A failed gate changes the plan explicitly; it does
not authorize a server fallback, silent rasterization, or a new native engine.

## Starting point

The repository has a TypeScript/Vite application, a Rust crate compiled with
wasm-pack, a worker that checks the engine version, and two browser smoke tests.
There is no PDF engine, session model, document tool, or offline installation yet.

That paragraph describes the original planning baseline. Implementation now adds
a conservative lopdf-backed merge workflow, synthetic fixtures, CI configuration,
and worker/browser checks. Local PDF.js previews, lazy thumbnails, and bounded
canvas/worker cleanup have since been added. This does not close the complete
engine decision gate.

Merge, Extract, Split-to-ZIP, Organize, both image conversion directions, and explicit
verified offline installation now have end-to-end workflows. PDF-to-PDF and image
PDF assembly reuse Rust; local browser decoding/rendering and JavaScript ZIP
packaging are explicit. The PWA includes an install manifest, icons, and a
browser installation prompt where supported. Root/subpath offline deployment and restrictive headers
have focused automation. This is an experimental supported-document implementation,
not closure of P0/P1/P2's pending fidelity, licensing, or measured-resource gates.
The user approved MIT licensing and a public experimental preview. Builds now
include dependency inventories/notices and CI-gated GitHub Pages publication.
This explicitly permits preview publication without claiming the stable-release
gate is closed. P6's manual accessibility, full browser corpus, native/unsafe
screening, measured budgets, and stable-release evidence remain open.

Keep the current vanilla TypeScript UI for the first working workflow. Revisit
that choice only if concrete UI complexity justifies a framework migration.
Do not introduce a plugin system, interchangeable-engine framework, or a second
application shell.

## Delivery order

```text
P0 Fixtures and build baseline
  |
P1a Bounded browser-worker engine spike [technical screening]
  |
P1b Real merge workflow and measurements [engine decision gate]
  |
P2 Session, jobs, inspection, and lifecycle
  |
P3 Complete PDF organization tools [core preview release]
  |
P4 Image conversions
  |
P5 Offline installation and deployment
  |
P6 Compatibility, accessibility, and release evidence [public release gate]
```

Privacy, licensing, resource limits, accessibility, and fidelity start in P0/P1;
P6 verifies them rather than introducing them at the end.
P4's two conversion directions may be implemented independently after P3.
Do not parallelize engine selection and engine-dependent tool implementation.

## P0. Establish the evidence baseline

Dependencies: existing scaffold only.

Work:

- Add CI for TypeScript checking, Rust formatting/Clippy, Rust tests, a complete
  Rust/WASM production build, and the existing browser smoke tests.
- Build from a clean checkout with npm and Cargo lockfiles enforced. Do not rely
  on this machine's ignored `.toolchains/`, generated bindings, or build output.
- Create synthetic or redistributable fixtures with provenance and expected page
  content, text, dimensions, crop boxes, and rotation.
- Include mixed page sizes; shared/inherited resources; non-Latin embedded fonts;
  vector and image content; annotations; links; forms; bookmarks; layers;
  attachments; tags; metadata; signed and encrypted examples; malformed input.
- Choose an independent output checker, initially qpdf for structural checks,
  plus independent rendering spot checks outside PDF.js. These are development
  tools, not runtime dependencies.
- Define the feature disposition matrix: operation, detected feature, preserve /
  reject / warn-and-discard, detection limitations, fixture, expected result.
- Bootstrap a production-build network/storage observation harness now. Extend
  its coverage with each tool instead of discovering privacy regressions in P6.

Acceptance:

- A clean CI build loads the real compiled WASM engine in a browser worker.
- The fixture set has documented provenance and machine-checkable expectations.
- Structural checking can distinguish a valid output from a deliberately broken
  fixture. A structural pass alone is not treated as proof of fidelity.

Deliverable: baseline CI, fixtures, and an initially incomplete compatibility
matrix. Missing matrix entries remain release blockers, not implied support.

P0 is incremental: the first spike needs only mixed-size/rotated pages, inherited
and shared resources, an annotation with an internal link, embedded non-Latin
text, one encrypted file, and one malformed file. Complete the remaining feature
fixtures before closing P1b; do not make a comprehensive corpus a prerequisite
for trying the engine.

## P1a. Screen engine feasibility in a browser worker

Dependencies: P0.

Work:

- Evaluate at most two maintained Rust candidates, beginning with a page-copying
  candidate such as lopdf. Candidate names are investigation targets, not claims
  of browser compatibility or feature support.
- Classify each candidate as graph-aware page import or low-level object access.
  If it is only object access, the graph copier is application-owned work, not a
  feature the engine already provides.
- Check WASM compilation, transitive licenses, unsafe/native dependencies,
  malformed-input handling, and page/resource copying before building wrappers.
- Implement a narrow Rust/WASM merge prototype exercised through the processing
  module in a real browser worker. A minimal browser test is enough at this stage;
  no dashboard, preview UI, or broad abstraction is required.
- For an application-owned copier, explicitly handle inherited page properties,
  object-ID remapping, transitive resource imports, cycles, and shared objects.
  Rebuild page-tree relationships rather than traversing old page parents;
  remap annotation page references and destinations. Handle references to removed
  pages according to the matrix, with warnings or rejection rather than dangling
  references or indiscriminate removal of unrelated `/Parent` entries.
- Put minimal inspection inside the processing module now, before P1 exports.
  Use structural parsing that supports xref/object streams and authoritative
  encryption reporting, not byte searches or PDF.js preview success.
- Inspect supported signatures, forms, annotations/actions, outlines, optional
  content, attachments, tags, and other matrix features. Record how each is
  detected and what cannot be detected reliably. Reject known unsupported
  appearance-changing content; do not treat an unknown result as "feature absent."
  The inspector is not a sanitizer or a proof that a document is safe.
- Check independent validity, text, geometry, and baseline rendered output.
  Use P0's minimum fixtures plus an intentionally cyclic/shared object graph.

Screening exit:

- Bound investigation to two candidate evaluations and at most one minimal
  application-owned copier prototype, not an open-ended PDF engine rewrite.
- If that prototype cannot meet the minimum fixtures without implementing broad
  document semantics, reject that route and evaluate pdf-lib against the same
  fixtures. Record why a second Rust candidate is or is not worth trying.
- Passing P1a only earns a place in P1b. It does not settle the engine decision,
  compatibility claims, browser resource limits, or the public release contract.

## P1b. Complete the merge workflow and engine decision

Dependencies: P1a technical screening.

Work:

- Add self-hosted PDF.js and its matching worker, fonts, CMaps, and other required
  assets; preview local files without URL-based document loading.
- Expose a temporary complete workflow: select two PDFs, preview, choose/order
  pages, merge in a worker, and download the result.
- Reject encrypted documents; block or warn for detected unsupported features
  according to the matrix before processing.
- Confirm independent output validity, text retention, effective geometry,
  rotation, and rendered appearance. Test repeated imports with shared resources
  and references into removed pages.
- Measure input/output bytes, page counts, decoded pixels, WASM memory growth,
  export duration, and observable browser memory on named reference machines.
  Record where browser memory metrics are unavailable; do not equate WASM memory
  alone with total memory.
- Exercise cancellation by terminating a worker running synchronous WASM and
  starting a fresh job afterward.
- Start with one processing worker per export job and terminate it after success,
  failure, cancellation, or timeout. This releases the worker's WASM high-water
  allocation; freeing individual Rust values does not shrink linear memory.
  Revisit reuse only when measurements justify a bounded recycling policy.
- Measure a clean asset download and test restrictive browser policies against
  actual WASM/worker loading. Record the required `script-src` WASM permissions,
  `worker-src`, and image/font/connect policies; do not broadly allow `eval` or
  external origins to make an engine work.

Engine decision gate:

1. Select one implementation per operation, with capability evidence and an
   explicit list of unsupported or lossy cases.
2. Prefer Rust for PDF-to-PDF processing where it passes the matrix.
3. If Rust merge fails required core fidelity, evaluate pdf-lib against the same
   fixtures and explicitly record the affected operations as JavaScript-backed.
   The Rust-first preference is not a reason to ship incorrect output.
4. If neither candidate nor pdf-lib can satisfy the release contract, stop
   engine-dependent milestones. Propose a narrower supported-document contract
   or a separately approved engine decision; do not silently change the spec.
5. Record an application-license recommendation and compatible dependency set.
   Inventory transitive npm/Cargo licenses before P2. Incompatible, unknown, or
   copyleft obligations require resolution or an explicit compatible distribution
   decision, not an automatic ban on all GPL/AGPL software. Confirm the actual
   application license before making the repository public.
6. Publish initial measured limits for input bytes, pages, render pixels,
   output size, concurrency, and duration. Tighten them later if browser results
   require it.

Acceptance:

- A browser test completes the real two-document workflow with selected,
  reordered pages and a downloaded output checked independently.
- Fidelity failures produce an explicit reject/warn decision, not a silent pass.
- Cancellation, retry, and resource-limit errors leave the application usable.
- The decision records evidence, failure cases, reference hardware, and remaining
  compatibility work. Native C/C++ engines remain unapproved by default.

## P2. Build the reusable session and processing modules

Dependencies: P1's engine and limit decisions.

Work:

- Replace the version-check worker's startup-and-exit behavior with a module that
  spawns a worker per job. Reuse P1 inspection and processing, rather than building
  a parallel path; worker startup must not end the worker before its job completes.
- Define operation-specific requests and a small processing interface containing
  inputs, working plan, cancellation, progress, and structured results/errors.
  Use the same interface from UI workflows and integration tests.
- Keep engine handles, WASM allocation, worker transport, inspection, and engine
  selection inside the processing module.
- Model local input IDs, retained File references, page IDs, and a non-destructive
  working plan independently of array indices or display filenames.
- Treat inspection and parsing as untrusted work: enforce byte limits before
  reading, parse away from the UI thread, cap inspection time, and reject
  unsupported/encrypted inputs before enabling export.
- Associate inspection results with the exact input and operation. Associate
  loss acknowledgments with the current plan; invalidate stale acknowledgments
  when the relevant inputs/options change.
- Support one active export; define honest progress stages when the engine
  cannot report a meaningful percentage.
- Correlate job messages with IDs; ignore messages from cancelled/replaced jobs.
  Retain retryable File inputs when transferable buffers become detached.
- On cancellation or deadline expiry, terminate uninterruptible work, release
  resources, and create a fresh worker for a subsequent job. Apply the same
  worker-disposal policy after successful exports and failures.
- Implement clear-session cleanup for preview tasks, workers, object URLs,
  generated outputs, selection state, and retained document references.
- Add lazy thumbnails with bounded cache/concurrency and full-size rendering only
  when explicitly requested. Do not render every page at full resolution.
- Add local output naming and download handling; sanitize names, resolve ZIP name
  collisions, and avoid using filenames as paths.

Acceptance:

- Integration tests cover cancel/retry, clear during loading/export, stale
  messages, deadlines, and repeated jobs without unbounded retained resources.
- Inputs are never overwritten and no document-derived state is persisted.
- Unsupported inputs cannot bypass inspection through a different entry point.
- Keyboard controls, focus management, and status announcements work in the
  first shared workflow, before adding more tools.

## P3. Complete the PDF organization workflows

Dependencies: P2.

Implement as small end-to-end increments:

| Increment | Behavior | Required evidence |
| --- | --- | --- |
| Merge | Visible file and selected-page order determines output. | Reversed asynchronous loading does not change order; shared resources remain valid. |
| Extract | Export selected pages into one PDF. | One-based ranges reject invalid/out-of-bounds input; overlaps deduplicate in document order. |
| Split | Export selected pages individually into a ZIP. | Each PDF has the expected page; names are safe and unique; no successful partial archive. |
| Organize | Reorder, delete, and rotate pages in a working plan. | Existing rotations compose correctly; deleting every page disables export. |

For each increment:

- Add focused Rust tests when Rust owns the behavior and browser tests through
  the processing interface for the actual implementation.
- Check independent validity, page geometry, text, visual fidelity, supported
  annotations, and the operation-specific document-feature matrix.
- Keep warnings, acknowledgments, naming, cancellation, and errors consistent
  through the shared modules.
- Add non-drag ordering controls; test keyboard-only selection and reordering.
- Do not expose an output until the full requested job succeeds. Archive
  cancellation/failure discards partial results.

Core preview gate:

- All four PDF workflows work for the documented supported-document subset.
- Known fidelity limitations are visible before export.
- Preview availability is not mistaken for processing support.
- Assets are already first-party and no document operation uploads data.
- This is a developer/preview milestone, not an offline-capable public release.

## P4. Add image conversions

Dependencies: P3; the two directions have no mutual dependency.

### Images to PDF

- Accept supported JPEG/PNG content, not just matching filename extensions.
- Preserve visible image orientation and fit without cropping.
- Support image-sized pages and A4/Letter portrait/landscape. Document a fixed
  pixel-to-point convention for image-sized pages rather than guessing print DPI.
- Strip supported metadata before embedding; verify with EXIF-bearing fixtures.
  Choose and record a strategy per format: validated metadata-segment/chunk
  removal when supported, otherwise decode and re-encode. Preserve color
  information needed for visual fidelity or warn/reject unsupported cases.
  Account for quality, size, transparency, and color effects of re-encoding.
- Test transparency, portrait/landscape images, orientation metadata, large image
  dimensions, malformed inputs, ordering, and Unicode filenames. Classify ICC,
  CMYK/progressive JPEG, and 16-bit/interlaced PNG as supported or explicitly
  rejected based on fixtures, rather than promising every variant.
- Validate dimensions before large allocations where supported; cap decode work
  and clean up decoded surfaces/bitmaps.

### PDF to images

- Render selected pages through PDF.js using effective crop and rotation.
- Rendering failures block that image export, even if the PDF manipulation engine
  can parse the file. A PDF.js preview is not a fidelity oracle for PDF-to-PDF
  output: independent output validation still determines support. If the required
  preview or processing inspection fails, show the limitation and block the
  affected workflow rather than silently bypassing its checks.
- Support PNG and JPEG, 72/150/300 DPI, default PNG/150 DPI, explicit JPEG quality,
  and a white background where required.
- Check pixel limits before allocating surfaces. Process one full-size page at a
  time and enforce aggregate output/archive limits.
- Download one image directly or a complete multi-image ZIP.
- Explain the loss of searchable text and PDF accessibility structure.
- Do not imply that rendering and re-encoding is a sanitizer.

Acceptance:

- Decode output images independently and verify dimensions, format, orientation,
  selected-page order, and expected appearance.
- Independently inspect generated PDFs for correct page sizes and content.
- Test resource-limit failures, cancellation, metadata removal, and archive
  naming; never retain all full-resolution page surfaces simultaneously.

## P5. Deliver offline installation and static deployment

Dependencies: P3 and P4; asset inventory and policy experiments start in P1.

Work:

- Inventory and self-host every runtime asset, including PDF.js auxiliary assets,
  WASM bindings/binaries, and application icons/fonts.
- Add install metadata and a service worker with an explicit immutable
  application-asset allowlist. Cache no user-generated requests or blob URLs.
- Download/verify the full required asset manifest on explicit preparation.
  Mark offline readiness only when one complete application/engine version is
  present; partial installations remain not ready.
- Stage each full version in its own cache and publish a ready marker only after
  every required entry passes verification. Do not mix old and new manifests.
- Do not fetch missing tool assets during document operations. Require tool
  preparation first, or fail with an actionable local error.
- Schedule application-initiated update checks between sessions. Browsers can
  initiate their own service-worker update checks; the app cannot promise their
  complete suppression. Those checks must never contain document-derived data.
  The zero-request operation contract concerns document-triggered work, not a
  guarantee that an entire browser makes no autonomous network requests.
- Stage application/engine updates together. Activate after the session is
  cleared or closed; never force reload or activate incompatible code mid-job.
  Keep new workers waiting rather than using unconditional `skipWaiting` or
  `clients.claim`; account for active sessions across all tabs. If a safe
  coordinated handover is not available, require closing old-version tabs.
- On load and before a job, verify required manifest entries before claiming
  offline readiness. Handle missing/evicted caches and mid-operation asset
  failures with a clear error; availability can change after any check.
  Optionally request persistent storage, but do not assume it is granted or
  prevents all eviction. Explain how to prepare again when connectivity returns.
- Document root-path and subpath deployment, WASM/JavaScript MIME types, HTTPS
  requirements, cache behavior, and required host response headers.
- Verify restrictive CSP with required WASM execution permissions and workers;
  disable PDF scripts/actions and external resource retrieval.
- Publish accurate privacy wording, including hosting logs, code-delivery trust,
  local cleanup limitations, and the absence of document-storage guarantees.

Acceptance:

- After preparation, reload offline and complete every scoped workflow.
- Fresh unprepared sessions fail clearly offline; partial preparation, cache
  eviction, and an interrupted update cannot falsely report readiness.
- Interrupt installation mid-download; the last complete version remains usable
  and the partial version never becomes active/ready. Test active jobs in two tabs
  while installing a new version.
- Keeping documents open while a new release is available does not reload the UI,
  activate mismatched assets, or discard the working plan.
- A static deployment works at both `/` and a configured subpath with no runtime
  third-party requests.

## P6. Assemble release evidence

Dependencies: all previous acceptance gates.

Work:

- Run the fidelity corpus across all operations, including explicit feature-loss
  acknowledgments and unsupported-document rejection.
- Run production browser automation on Chromium, Firefox, and WebKit; perform
  manual checks on current desktop Chrome, Edge, Firefox, and Safari. WebKit
  automation alone is not proof of Safari compatibility.
- Re-measure conservative resource limits across the target browsers. Record
  versions, hardware, unsupported measurements, and browser termination risks.
- Audit keyboard operation, focus, accessible names, errors, status announcements,
  and contrast; combine automated checks with manual screen-reader use.
- Capture network activity from the production deployment during import, preview,
  export, cancellation, failures, downloads, and session clearing. Prepare assets
  first, then assert no operation-triggered requests, including same-origin
  telemetry or asset fetches. Exercise service-worker-controlled sessions.
- Observe browser-context and service-worker network activity, not just page
  requests. Cross-check browser-specific tooling where the automation cannot
  observe a channel, and explicitly cover fetch/XHR, beacon, WebSocket, external
  PDF resources, and navigation/download paths. Page-level spies alone are not
  sufficient. Separate recorded browser-managed update checks from requests
  caused by document operations.
- Inspect localStorage, sessionStorage, IndexedDB, Cache Storage, and relevant
  service-worker messages for document-derived data; compare before/after
  processing and after clearing.
- Test a clean static self-hosted release with no access to the developer's
  workspace or third-party assets.
- Complete license/notice review and select the application license before
  public repository publication.
- Publish known limitations, the operation-feature matrix, resource limits,
  reproducible build instructions, and versioned release artifacts.

Stable release gate:

- Every acceptance criterion in SPEC.md section 14 has named evidence.
- The scope checklist below has no unverified requirement.
- There are no unsupported privacy, sanitization, memory-safety, fidelity,
  accessibility, or reproducibility claims.

## Spec coverage checklist

| Spec requirement | Implementation milestone | Release evidence |
| --- | --- | --- |
| Merge, split/extract, organize | P1-P3 | Downloaded outputs, independent checking, fidelity corpus |
| Both image conversion directions | P4 | PDF/image inspection and appearance checks |
| Selection, naming, non-destructive plans | P2-P4 | Workflow and range-parser tests |
| Unsupported/encrypted input and signature warnings | P1-P3 | Feature matrix, rejection/warning fixtures |
| Cancellation, cleanup, deadlines, resource limits | P1-P4 | Worker lifecycle tests and measurements |
| No uploads, persistence, or external runtime dependencies | P1-P6 | Production network/storage observations |
| Complete offline operation and safe updates | P5 | Offline, eviction, and update scenarios |
| Desktop browsers and accessible workflows | P2-P6 | Automated and manual browser/accessibility records |
| License, self-hosting, privacy documentation | P1, P5-P6 | Dependency notices and clean deployment |

## Suggested first implementation batch

Implement the incremental P0 baseline, then P1a's browser-worker merge spike.
If it passes, finish P0's remaining corpus and P1b's two-document workflow before
closing the engine gate. Do not start a broad tool-dashboard UI or promise engine
features before that gate passes.

That batch should produce a concrete answer to the highest-risk question:
can the selected Rust engine preserve the required PDF content in a real browser
within measured resource limits?

## Independent review and disposition

An independent rubber-duck reviewer challenged the initial draft against the
spec and scaffold. This section records reconciliation, not approval of unbuilt
features or a second review of the revised document.

| Finding | Disposition |
| --- | --- |
| A low-level Rust library may require an owned PDF graph copier. | Accepted: P1a classifies capabilities, specifies graph/reference handling, and bounds the investigation before fallback. |
| Feature inspection had no explicit implementation owner before merge. | Accepted: P1a implements structural inspection inside the processing module, including detection limitations. |
| The initial feasibility batch was too broad. | Accepted with adjustment: split P1a/P1b and reduce initial fixtures; keep the spike in a real browser worker rather than relying on a Node-only result. |
| WASM high-water memory can survive between jobs. | Accepted: use a fresh processing worker per export and terminate it on every completion path. |
| Browser memory measurements are not portable. | Clarified: measure available metrics and record gaps; neither Chromium-only memory tools nor cross-origin isolation becomes a requirement. |
| Service-worker update checks cannot all be prevented. | Accepted: distinguish checks from activation, stage complete caches, coordinate tabs, and test interrupted installs and eviction. |
| Page-only observations miss some network activity. | Accepted: begin the harness in P0, cover worker-controlled sessions and additional channels, and document observation limitations. |
| Image metadata and format variants needed explicit handling. | Accepted: choose strategies per format, preserve visual color behavior, and classify difficult variants through fixtures. |
| Licensing could be resolved too late. | Accepted with adjustment: resolve dependency obligations before P2; do not blanket-ban copyleft or select the application license without approval. |

Review assertions were checked against the spec rather than copied as engine
facts. No candidate's capabilities, portable memory measurement, or hosted
privacy guarantee is claimed on the strength of the review alone.
