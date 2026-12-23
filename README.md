# Paperstay

A local-first, open-source PDF toolkit in development.

This repository contains an experimental local PDF toolkit. Select a tool, add
supported files, configure the working plan, and download the result.

**Website:** [adolfdaniel.github.io/paperstay](https://adolfdaniel.github.io/paperstay/).
This is a public experimental preview, not a compatibility or stable-release guarantee.

| Tool | Output |
| --- | --- |
| Merge | One PDF in the visible file order |
| Extract | Selected pages in one PDF |
| Split | Selected pages as individual PDFs in one ZIP |
| Organize | One PDF with reordered, deleted, or relatively rotated pages |
| Images to PDF | JPEG/PNG images fitted to image-sized, A4, or Letter pages |
| PDF to images | PNG/JPEG at 72, 150, or 300 DPI; multiple pages in one ZIP |
| Recognize text (OCR) | English scanned-PDF pages as UTF-8 plain text |

Ranges deduplicate overlaps and retain source page order. Open **Preview pages**
to check pages for Merge, Extract, Split, or PDF-to-images; checkboxes and range
fields stay in sync. **Select all pages** and **Clear page selection** help with
longer files. In **Organize**, drag thumbnail handles with a mouse or touch to
reorder, or use keyboard-accessible move buttons. Rotate or delete pages directly
on their cards; restore the original plan from the file list.

Switch tools without adding the same source files again. After exporting a PDF,
**Use this result in** and **Continue with this PDF** carry its edits into the next
tool, replacing the active inputs only after the result passes local inspection.
**Back to previous step** restores the prior inputs, tool, filename, and page edits.
Only one previous step is retained in memory, not a full undo history. Clear session
releases it along with the active files. PDF results above the 20 MiB input limit
and ZIP/image results are download-only.

Adding a file shows its loading progress beside the picker, with **Cancel loading**.
Browsers do not report iCloud Drive or other cloud-folder download progress, so the
page says it is waiting until file data arrives. Loading stops only after 5 minutes
without new data; if that happens, download the file to your device and add it again.

**Appearance** follows the system by default, with explicit Light and Dark options.
Only an explicit appearance preference is saved in local storage; choosing System
removes it. Document contents, names, edits, and results are never saved there.
PDF preview colors are unchanged in dark mode.

OCR uses a self-hosted Tesseract WASM worker and English model, prepared in memory
at startup without blocking the other tools. Recognition is enabled only after
the assets pass integrity checks. This adds about 9.8 MB to application/offline downloads.
No CDN, document upload, worker network fallback, or Tesseract IndexedDB cache is
used during recognition. Missing OCR assets disable only OCR, not the other tools.
Select up to five pages per job; recognition uses 150 DPI, a two-minute deadline,
and a 2 MiB text limit. Pages are rendered and recognized one at a time. Review the
text for mistakes: English upright printed scans work best; handwriting, tables,
layout, and other languages are not guaranteed. Output is plain text, **not a
searchable PDF**. For image files, use Images to PDF, then continue its result
into OCR. OCR has higher CPU/memory needs and remains experimental.

Thumbnails reflect working rotations in Organize. Opening a larger view shows the
original **source** page, not an exported result, and does not change selection.
Offline installation is explicit; see below.
The product scope and privacy requirements are in
[SPEC.md](SPEC.md). The delivery sequence, acceptance gates, and independent
review disposition are in [PLAN.md](PLAN.md).

See [COMPATIBILITY.md](COMPATIBILITY.md) before using the prototype. Unsupported
features are rejected rather than silently flattened. Use copies, not your only
copy of an important document.

## Prerequisites

- Node.js compatible with Vite and PDF.js (22.13+ on the Node 22 line).
- npm.
- Rust installed using [rustup](https://rustup.rs/). The repository toolchain file
  requests stable Rust, the WASM target, rustfmt, and Clippy.
- [wasm-pack](https://rustwasm.github.io/wasm-pack/installer/), for example
  `cargo install wasm-pack --locked`.

## Development

On this machine, Rust and wasm-pack were installed into the ignored
`.toolchains/` directory without changing the shell configuration. Activate them
in each terminal before running Rust or WASM commands:

```sh
export CARGO_HOME="$PWD/.toolchains/cargo"
export RUSTUP_HOME="$PWD/.toolchains/rustup"
export PATH="$CARGO_HOME/bin:$PATH"
```

Run those commands from the repository root. Other checkouts can use a standard
Rust/wasm-pack installation instead and skip this activation.

```sh
npm ci
npm run build:wasm
npm run dev
```

Open the local address printed by Vite. The page reports when the worker loads
the compiled Rust engine.

Frontend-only development works with `npm run dev` before building WASM, but the
page will report that the engine is unavailable. Rebuild WASM after Rust changes;
the Vite development server does not compile Rust.

## Checks and production build

```sh
npm run check
npm run check:rust
python3 -m venv .toolchains/pdf-tests
.toolchains/pdf-tests/bin/pip install -r tests/requirements.txt
.toolchains/pdf-tests/bin/python tests/pdf_fixtures.py
.toolchains/pdf-tests/bin/python tests/check_pdf.py --fixtures
cargo test --workspace --locked
npm run build
npx playwright install chromium
npm test
npm run preview
```

`npm run build` compiles Rust/WASM before building the frontend. `npm run build:web`
only builds the frontend and is not sufficient for a working engine.
Generate fixtures before native/browser tests. Python dependencies are
development-only: QPDF through pikepdf checks structure, and PDFium independently
compares output text, geometry, and pixels to the selected source pages.

The browser tests use the production build and cover worker startup, missing
engine assets, merge/extraction fidelity, rejection, cancellation/retry, lazy thumbnails,
preview appearance, rendering limits, image conversions, archives, and cleanup.
Offline tests prepare the application, reload without networking, complete every
tool, and compare the application-cache inventory before/after document work.
They also check interrupted installation, eviction/repair, cache integrity, and
waiting replacement workers with two active tabs. This is not proof
that future tools or untested documents have equivalent behavior.

`npm test` uses `.toolchains/pdf-tests/bin/python` when present. Override
`PDF_TEST_PYTHON` when using a different Python environment. Build before running
browser tests. CI installs its own dependencies and generates fixtures from
source; it does not depend on this machine's toolchain directory.

If your own preview occupies port 4173, use `PDF_TEST_PORT=4187 npm test`; tests
start their own production server rather than taking over an existing process.
The subpath-specific check runs separately against its matching build:

```sh
LOCAL_PDF_BASE=/tools/pdf/ npm run build:web
LOCAL_PDF_BASE=/tools/pdf/ PDF_TEST_PORT=4187 npm test -- tests/deployment.spec.ts -g 'configured subpath'
npm run build:web
```

## Offline installation and deployment

Use the production build (`npm run build`, then `npm run preview`), on localhost
or HTTPS. Before adding files, choose **Prepare offline**, wait for verification,
then reload once to enable offline navigation. Development mode does not install
a service worker. Where supported, **Install app** opens the browser's installation
prompt after preparation. Other browsers can use their menu: Safari offers
Add to Dock on desktop or Add to Home Screen on iOS.

Installed launcher icons can remain cached after a site update. If an icon stays
outdated after updating the app, remove and reinstall the installed app from your
browser. Download any current work before closing or reinstalling.

Only the immutable application allowlist is cached, including WASM, PDF.js auxiliary
assets, icons, and license notices. Every entry is SHA-256 verified before a version
becomes ready; partial installations are discarded. Document bytes, names, page
plans, thumbnails, and results are never added to application caches. Required
assets are checked locally before document jobs; missing/corrupt caches block
the operation without a network fallback.

Clear the session and choose **Prepare offline** to explicitly check/download
updates or repair evicted assets. Updates wait until all old-version tabs close;
the app never forces a reload or worker takeover during a session. If the entire
cache has gone, navigation shows an explicit **Repair offline application**
action, which needs connectivity. Browser-initiated worker update checks can also
discover and stage a complete application update automatically; activation still
waits for old tabs to close. These requests contain no document-derived data.

Deploy `dist/` as static files. Serve `.wasm` files as `application/wasm` and
JavaScript as JavaScript. The engine is downloaded from the same origin at startup,
before files can be selected. Workers are inline, generated bindings use a local
blob URL, and a compiled WASM module is passed to a fresh worker for every job.
PDF.js and its parser worker are bundled; versioned CMaps, standard fonts, and
image decoder binaries are copied from the installed package before `dev` or
`build:web` and prepared in memory before file selection is enabled. Its binary
data factory reads that memory rather than fetching resources during rendering.
This intentionally increases the initial download; there is no document-operation
asset-download fallback.

Host CSP must permit the required local blob workers/modules and WASM compilation.
Use [the header example](scripts/static-headers.example), adapted to your host.
The policy is exercised in browser automation. For a subpath, build with
`LOCAL_PDF_BASE=/tools/pdf/ npm run build` and serve `dist/` at that exact path.
Root and subpath offline deployment are covered separately. Serve `sw.js` with
`Cache-Control: no-cache`, and never rewrite missing assets to HTML. Generated
bindings in `public/wasm/`, PDF.js assets, and compiled output are not committed.

### GitHub Pages

The **Check and publish** workflow builds the real Rust/WASM engine, generates
dependency notices, and runs native/browser checks before deployment. Pushes to
`main` publish the verified `/paperstay/` build to GitHub Pages; pull requests run
checks without deployment. The repository's Pages source must be **GitHub Actions**.
Deployment can also be requested using the workflow's manual trigger.

GitHub Pages does not support this project's custom response-header example.
Production HTML therefore includes the matching supported Content Security Policy
and no-referrer metadata. Header-only protections such as `frame-ancestors`,
Permissions-Policy, and custom cache headers require a host that supports them.
Worker registration bypasses its HTTP update cache, but host/browser caching can
still delay update discovery. Existing sessions are never forcibly reloaded.

### License and notices

Paperstay is [MIT licensed](LICENSE). Dependencies retain their own licenses.
`npm run build:wasm` generates `public/notices/THIRD-PARTY-NOTICES.txt`, a versioned
dependency inventory, and the current Rust standard-library copyright notices.
The inventory includes build-only Rust dependencies as well as shipped code;
PDF.js auxiliary font/CMap/decoder notices are included too. A pinned upstream
notice supplies the license omitted from the published `alloc-stdlib` crate.
These notices and the application license ship in `dist/` and are available from
the app footer. Rebuild the full application when dependencies change.

## Privacy and limitations

No document-processing server, upload fallback, account system, telemetry, or
third-party runtime scripts are included. Your hosting provider can still log
ordinary asset requests, IP addresses, and request metadata. Hosted use requires
trust in delivered code; self-hosting an independently built copy is an alternative.
Browser storage may be evicted. Clearing a session releases references, canvases,
workers, and output URLs; it does not guarantee physical memory erasure.

Image input accepts 8-bit non-interlaced PNG and baseline/progressive grayscale/RGB
JPEG. CMYK, ICC profiles, animated PNG, PNG EXIF, and unsupported variants are
rejected. Browser decoding honors JPEG EXIF orientation; conversion to RGB
composites transparency on white and strips source metadata. Color conversion or
JPEG decoding can affect appearance. Image-sized pages use **1 pixel = 1 PDF point**,
not guessed print DPI. PDF-to-image export loses searchable text/accessibility
structure, and is not color proofing or a sanitization tool.
Conversion checks for blocked or altered canvas readback and fails with an
actionable message when detected. These checks do not detect every possible
browser modification to document pixels.

## Project layout

```text
src/                  Browser application and worker
crates/pdf-core/      Rust crate exported to WebAssembly
public/wasm/          Generated bindings and WASM (ignored)
public/pdfjs/         Versioned PDF.js assets and notices (generated, ignored)
public/notices/       Application/dependency licenses and inventory (generated, ignored)
scripts/              Build-time preparation of local assets
tests/                Browser tests, fixture generator, independent validation
COMPATIBILITY.md      Prototype support matrix and outstanding engine gates
SPEC.md               Product and technical specification
```

The starter's Rust crate forbids unsafe code in its own source. This does not
make guarantees about dependencies or future PDF engines.

## Project status

The first Rust candidate, lopdf, compiles for the browser and passes the initial
synthetic merge corpus. It provides low-level PDF objects, not a complete
graph-aware page importer; this project owns the limited copier and inspector.
This is screening evidence, not the final engine decision.

Opening a larger source preview does not change page selection. Selection or
working-plan edits discard stale output and require acknowledgment again.
A preview failure blocks export of that input until it is removed and
added again; preview success does not imply support for every document feature.
Closing previews, switching inputs, removing a file, or clearing the session
cancels rendering and releases its worker and canvas surfaces.

Tool changes keep inputs and working plans but discard the previous output and
require a fresh acknowledgment. Extract, Split, Organize, and PDF-to-images need
exactly one PDF: remove extra/incompatible inputs explicitly. PDF-to-PDF work and
image-PDF assembly use Rust; PDF rendering/browser image decoding and ZIP packaging
use JavaScript. No new native PDF engine or silent rasterizing fallback is used.

The broader fidelity corpus, measured cross-browser resource budgets,
manual accessibility/browser checks, native/unsafe dependency screening, and
stable-release evidence remain pending as described in the spec.
