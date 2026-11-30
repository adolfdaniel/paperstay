# Prototype compatibility and engine screening

This is an experimental merge slice, not a release support guarantee. It covers
part of P0/P1a in [PLAN.md](PLAN.md). P1b's previews, broad feature corpus, measured
budgets, and final engine/license decisions remain open.

## Engine evidence

The first candidate is lopdf 0.47 (MIT), with its default threading/clock features
disabled and `wasm_js` enabled. It compiles for wasm32-unknown-unknown and runs in a
dedicated browser worker without SharedArrayBuffer.

lopdf supplies parsing and object access. The project owns the page importer:
walk/validate the page tree, materialize inherited attributes, import referenced
objects with new IDs, preserve shared/cyclic resources, rebuild the page tree,
and write a new PDF. It copies only selected page graphs, not entire source files.
It rejects page references within those graphs instead of guessing destination
semantics. No second Rust engine or pdf-lib fallback has been adopted.

The crate forbids unsafe code in its own source. Its dependencies do not inherit
that guarantee. Full transitive license, native-code, and unsafe-code inventories
are still pending; the MIT license of lopdf is not a license for the whole app.

An independent implementation review used `claude-opus-5.5`. Its findings led to
an unflattened inheritance fixture with raw-object assertions, bulk typed-byte
deserialization into Rust, corrected depth accounting, and input-indexed error
reporting. The corrected fixtures and code are covered by regression checks.

## Current merge matrix

| Feature | Behavior | Initial evidence / limitation |
| --- | --- | --- |
| Embedded fonts, selectable text, vector shapes | Preserve on supported inputs | QPDF syntax and independent PDFium text/pixel comparisons |
| Greek symbols in an embedded font | Preserve in fixture | Ωπ; not evidence for every script or shaping case |
| Page size, crop, effective rotation | Preserve | Mixed dimensions, cropped and rotated page |
| Inherited/shared resources and indirect resource cycles | Materialize/import/remap | Object/xref-stream fixture and repeated imports |
| Page ranges and file order | Explicit selection | Ranges deduplicate in document order; files follow visible order |
| Encryption, including empty user passwords | Reject | Parser encryption state, both generated fixtures |
| Annotations, including cross-page links | Reject nonempty arrays | Link fixture; no annotation destination remapping yet |
| Forms, outlines/bookmarks, layers, tags, attachments | Reject known structural markers or unsupported catalog/page keys | Broader fixtures and comprehensive detection still pending |
| Signature dictionaries, scripted/open actions | Reject known markers | Scripted-action fixture; signature fixture still pending |
| Document-level metadata | Not retained; acknowledgment required | Fresh output catalog/trailer; not a sanitization guarantee |
| Malformed PDF or invalid page tree/selection | Reject | Strict parsing, validation, malformed fixture |
| Unrecognized catalog/page keys | Reject conservatively | May reject ordinary files which a mature engine supports |
| Other document semantics and image variants | Not established | Do not infer general compatibility from a successful import |

Inspection is conservative but not complete. Scanning PDF object dictionaries is
not equivalent to understanding every PDF extension or content-stream behavior.
No sanitizer, hostile-document safety, or universal fidelity claim is made.

## Provisional guards

The browser permits at most 20 inputs and 20 MiB combined. Rust bounds the output
to 200 pages, input page trees to 200 pages per file, loaded/copied object counts,
traversal depth, object traversal work, and individual decoded parser streams.
An output-size check rejects results above 40 MiB after serialization. That check
is not an allocation ceiling.

Each processing job has a 30-second deadline. Success, failure, cancellation, and
timeout terminate its worker, discarding the WASM high-water allocation. Original
File references remain in the page for retry until the session is cleared.
Only one inspection/export job runs at a time.

These are provisional development guards, not measured safe desktop/mobile
budgets. The parser can allocate before object-count checks, per-stream bounds
do not bound aggregate decompression, and workers cannot guarantee survival of
browser-wide memory exhaustion. Measure those risks before calling P1 complete.

## Evidence and remaining gates

Native tests and real Chromium-worker tests exercise the initial synthetic
corpus. The browser test downloads actual WASM output and checks it with QPDF
through pikepdf and PDFium, not the writer/parser that produced it. It also checks
one offline-after-preparation operation and browser storage/network behavior.
That is not an installable offline app or cross-browser release certification.

Before passing the engine gate: complete the feature corpus (especially forms,
signatures, layers, tags, attachments, images and complex fonts), evaluate losses
per operation, add previews, measure browser resources, and resolve dependency
obligations. If the owned copier would require broad PDF semantics to meet the
contract, stop expanding it and evaluate the approved JavaScript fallback.
