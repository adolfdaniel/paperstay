# Prototype compatibility and engine screening

All scoped tool workflows and explicit offline installation are implemented for
the experimental supported subset, not a release support guarantee. See
[PLAN.md](PLAN.md). The broad
feature corpus, measured budgets, and final engine decision remain open.
The application is MIT licensed; third-party licenses remain separate.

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
that guarantee. Builds now distribute the resolved Rust/JavaScript dependency
license inventory, packaged notices, PDF.js auxiliary notices, and Rust standard
library notices. This does not complete the native/unsafe-code audit or guarantee
that future dependency changes have identical obligations.

An independent implementation review used `claude-opus-5.5`. Its findings led to
an unflattened inheritance fixture with raw-object assertions, bulk typed-byte
deserialization into Rust, corrected depth accounting, and input-indexed error
reporting. The corrected fixtures and code are covered by regression checks.

## Current PDF-to-PDF matrix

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

Extraction uses the same Rust page importer with exactly one input, not a new
engine or a rasterizing fallback. Its one-based ranges use the shared selection
rules: reject invalid/out-of-bounds ranges, deduplicate overlaps, and retain
source page order. Browser checks independently compare extracted text, geometry,
and pixels for cropped/rotated, inherited-resource, and object-stream fixtures.
The same feature rejections and metadata acknowledgment apply to both tools.
Switching tools retains original File references and ranges but releases the
generated output and invalidates acknowledgment. Multiple merge inputs are kept;
extraction is disabled until all but one are explicitly removed.

Split uses that same importer and exposes a ZIP only when every PDF succeeds.
The source is parsed/validated once per split job and reused for independent page
outputs. Archive members are generated unique `page-0001.pdf` names,
not paths derived from user filenames. Organize has a non-destructive working
plan; its Rust importer composes relative quarter-turns with effective inherited
rotation, preserves source crop/geometry, and validates unique selected pages.
Deleting every page disables export; Restore original pages resets the plan.

## Image tools

Images-to-PDF uses browser decoding followed by white-composited RGB pixels;
Rust writes fresh image streams and page dictionaries with no source metadata.
JPEG EXIF orientation and PNG transparency are independently compared against
Pillow/PDFium output. Image-sized pages use one pixel per PDF point; A4 and Letter
portrait/landscape fit and center images without cropping.

Supported input is restricted to 8-bit non-interlaced PNG and baseline/progressive
grayscale/RGB JPEG. ICC-profile images, CMYK JPEG, non-8-bit/interlaced/animated
PNG, and PNG EXIF are rejected. Header dimensions are checked before browser
decoding. Aggregate image input is capped at 16 million pixels, with an
8192-pixel maximum dimension. Decoding/white compositing strips EXIF/text metadata;
it can change color and is not a guarantee of sanitizer behavior. Conversion
first checks a known pattern through canvas readback and PNG encode/decode.
Detected altered or blocked readback (including common browser fingerprinting
protection) produces an actionable failure. This does not detect every possible
browser modification to document pixels.

PDF-to-images uses the same local PDF.js module and conservative PDF admission as
previews, at 72/150/300 DPI (default PNG/150). PNG or lossy JPEG with explicit quality
is produced on a white canvas using visible crop and rotation. Each rendered page
is capped at 16 million pixels and 8192 per dimension; only one full page surface
is retained at a time. Multiple outputs form an atomic ZIP; a single image downloads
directly. Output/archive bytes are capped at 40 MiB. Searchable text and PDF
accessibility structure are lost. Complex color-profile fidelity remains unproven.

ZIP generation uses fflate 0.8.3 (MIT), with stored entries to avoid recompressing
already compressed content. Its license notice is copied into static output.
This dependency is not used to open user archives.

## Provisional guards

The browser permits at most 20 inputs and 20 MiB combined. Rust bounds the output
to 200 pages, input page trees to 200 pages per file, loaded/copied object counts,
traversal depth, object traversal work, and individual decoded parser streams.
An output-size check rejects results above 40 MiB after serialization. That check
is not an allocation ceiling. Image dictionaries with dimensions above 16 million
pixels are rejected before preview decoding, including during ordinary inspection.
Inline images inside content streams are instead checked by PDF.js's matching
image-size cap. The preview module also observes worker stream errors: this pinned
PDF.js version can otherwise resolve a partially rendered page after a stream
error, even with strict error handling enabled.

Each PDF/image processing job has a 30-second deadline. Initial loading of chosen
files is separate, because cloud folders can be slow: it stops after 5 minutes
without new file data. Success, failure, cancellation, and
timeout terminate its worker, discarding the WASM high-water allocation. Original
File references remain in the page for retry until the session is cleared.
Only one inspection/export job runs at a time.

English OCR is an explicit later extension. It uses pinned Tesseract.js/core 7.0.0
with the portable LSTM core and the English integer model, not the Rust engine.
Up to five selected PDF pages are rendered sequentially at 150 DPI and recognized
in a dedicated disposable worker. OCR has a two-minute overall deadline and
2 MiB text limit; existing input, PDF rendering, and canvas limits still apply.
All worker/core/model requests start independently at application startup;
the existing tools do not wait for them. Bytes are self-hosted and SHA-256-checked
before recognition. Workers receive WASM and language bytes from memory, cannot fetch
HTTP assets, and use no IndexedDB language cache. Results are approximate plain
text, not searchable PDFs. This does not establish accuracy on arbitrary scans
or safe mobile/browser-process memory ceilings; the native OCR core is compiled
C/C++, not memory-safe Rust.

The English model is [upstream-integerized tessdata_best](https://github.com/naptha/tessdata/commit/b86746569320a6103cea84cc2b8d9ee74f0f45d3)
under [Apache-2.0](https://github.com/tesseract-ocr/tessdata_best/blob/e9f15884bc503cf905c8a1dbbc9cb14458152628/LICENSE).
Paperstay copies the compressed model bytes unchanged. Model provenance and
native/runtime license notices are included in the distributed third-party notices.

These are provisional development guards, not measured safe desktop/mobile
budgets. The parser can allocate before object-count checks, per-stream bounds
do not bound aggregate decompression, and workers cannot guarantee survival of
browser-wide memory exhaustion. Measure those risks before calling P1 complete.

## Local previews

PDF.js 6.5.438 (Apache-2.0) provides previews, not PDF manipulation. Its matching
parser worker is bundled inline. Build preparation copies the versioned CMaps,
standard fonts, JPEG2000/JBIG2 decoder binaries, and their license notices into
static output. Those assets are prepared in memory before file selection; a
memory-backed binary data factory serves document-time requests. Worker fetching
is disabled, and decoder fallback imports cannot resolve to HTTP locations.

The additional PDF.js image decoders are library-provided WASM, not safe Rust.
Their bundled notices are distributed with their assets. This does not change
the Rust merge implementation or complete the transitive dependency review.

Only one document is open in the preview module at a time, with one render in
flight. The grid observes visible page cards, keeps at most 12 thumbnail canvases
(160 pixels on their longest edge), and releases evicted surfaces. Opening a page
uses a separate surface capped at 1400 pixels on the longest edge and 2 million
pixels total. Opening that larger source view does not change page selection.

Thumbnail checkboxes edit the shared one-based range selection for merge,
extraction, splitting, and raster export. Organize thumbnails follow the working
plan, show its relative rotations, and provide pointer/touch drag handles plus
keyboard-accessible move, rotate, and delete buttons. Larger views remain original
source views. Edits invalidate stale downloads and acknowledgments; deleted
thumbnail surfaces are released, and restoring pages preserves lazy rendering.

An interactive-preview review used `claude-opus-5.5` and found no blockers. Its
usability recommendations led to a viewport-relative grid height, drag
autoscrolling beyond grid edges, same-card keyboard focus after boundary moves,
and compact range text. Focused Chromium/WebKit checks cover selection/range
sync, independent extracted/organized PDF comparisons, drag cancellation,
deletion/restoration, and dialog focus return. Chromium touch-protocol checks
also exercise narrow-screen autoscroll; these are not physical-device certification.

Internal scratch canvases have an aggregate 24-million-pixel budget and bounded
dimensions, allowing a supported source image and its downscaling intermediates.
These guards are not a cap on all PDF.js decoded images, font data,
parser objects, browser allocations, or total process memory. Image stream
metadata checks cannot establish the safety of every codec payload.

Loading/rendering have 30-second deadlines. Closing, switching, removal, clear,
or starting another processing operation cancels previews. Cleanup first requests
normal PDF.js destruction, with a 250 ms worker-termination fallback if it cannot
finish; retained canvas surfaces are cleared immediately. Font outlines are
rendered without installing document fonts into the page.

Known preview failures block export of that input until removal/re-addition.
An image that needs an unsupported scratch surface is an error, not a knowingly
blank "successful" preview. Success still does not prove universal fidelity.
ICC color management follows PDF.js's non-worker-fetch fallback behavior; visual
previews are not a color-proofing tool. No interactive viewer, PDF scripting,
annotation links, or sandbox scripting engine is enabled.

Chromium checks compare rendered previews against independent PDFium output for
rotation/crop, inheritance, embedded fonts, standard fonts, RGB images, and a
JPEG2000 image. Appearance comparisons allow small renderer/antialiasing
differences and reject blank output. Privacy checks exercise these paths with
network access disabled after preparation. JBIG2, complex color/transparency,
and cross-browser visual coverage remain incomplete.

A complementary preview review used `claude-opus-5.5`. Its findings led to live
scratch accounting for reused stencil masks, enough scratch space for supported
scans, and the inline-image cap. Regression work also exposed the PDF.js partial
render error behavior described above. Checks now cover repeated mask renders,
a nine-megapixel scan, oversized inline images, render deadlines, stalled worker
destruction, and assets absent from the prepared in-memory map.

## Evidence and remaining gates

Native tests and real browser-worker tests exercise the initial synthetic
corpus. The browser test downloads actual WASM output and checks it with QPDF
through pikepdf and PDFium, not the writer/parser that produced it. It also checks
every tool after an offline reload and unchanged application-cache inventory.
Offline installation verifies a complete versioned SHA-256 asset allowlist,
waits for old tabs to close before activating updates, and provides explicit
repair after eviction; no document assets are cached. Root/subpath deployment,
restrictive CSP, interrupted installs, corrupt/missing entries, whole-cache loss,
and two-tab waiting-worker lifecycles have focused browser coverage.

A complementary remaining-feature review used `claude-opus-5.5` and reported no
blocking findings. Its recommendations led to isolating root-scope navigation
from unrelated pages, documenting browser-managed update staging, parsing a split
source once per job, and checking canvas readback before conversion. Regressions
also cover unrelated pages' scripts and ignoring unrelated worker installations.
The install-prompt check simulates the browser event; actual OS installation and
standalone launching remain manual verification gates.

The remaining-tool corpus passes Chromium and automated WebKit; WebKit automation
is not Safari certification. Firefox automation could not launch on this machine
("Could not find profile folder") even with a project-local temporary directory;
Firefox and manual desktop browser/accessibility verification remain release gates.

The public experimental preview uses a responsive Paperstay workspace with native
font stacks and no third-party runtime UI assets. Tool navigation and the compact
picker share the same session state. Organize's text controls are collapsible,
retain their open state across edits, and remain a keyboard alternative to the
thumbnail grid. Focused Chromium/WebKit checks cover navigation, retained files
and filenames, narrow layouts, reduced motion, and the existing PDF workflows.
GitHub Pages publication follows the build/check workflow; it is not stable-release
certification. Production HTML carries CSP/referrer metadata because Pages cannot
apply custom response headers; header-only protections require another host.
A complementary public-workspace review used `claude-opus-5.5`. Its blocking
finding was fixed: choosing the already-active tool is now a no-op, preserving
previews, acknowledgment, and completed downloads. Subpath deployment checks also
verify that both footer notice files remain readable after an offline reload.

Before passing the engine gate: complete the feature corpus (especially forms,
signatures, layers, tags, attachments, images and complex fonts), evaluate losses
per operation, measure browser resources, and resolve dependency
obligations. If the owned copier would require broad PDF semantics to meet the
contract, stop expanding it and evaluate the approved JavaScript fallback.
