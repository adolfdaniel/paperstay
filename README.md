# Local PDF

A local-first, open-source PDF toolkit in development.

This repository contains an experimental local PDF merge workflow backed by
Rust/WASM. Add simple PDFs, select page ranges, change file order, and download
the merged result. It is not a general-purpose PDF editor and does **not** support
previews or offline installation yet. The product scope and privacy requirements are in
[SPEC.md](SPEC.md). The delivery sequence, acceptance gates, and independent
review disposition are in [PLAN.md](PLAN.md).

See [COMPATIBILITY.md](COMPATIBILITY.md) before using the prototype. Unsupported
features are rejected rather than silently flattened. Use copies, not your only
copy of an important document.

## Prerequisites

- Node.js compatible with the installed Vite release (22.12+ on the Node 22 line).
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
engine assets, merge fidelity, rejection, cancellation/retry, and the absence of
HTTP requests or persistent browser state during the exercised local workflow.
They run a merge with networking disabled after engine preparation. This is not
proof that future tools or untested documents have equivalent behavior.

`npm test` uses `.toolchains/pdf-tests/bin/python` when present. Override
`PDF_TEST_PYTHON` when using a different Python environment. Build before running
browser tests. CI installs its own dependencies and generates fixtures from
source; it does not depend on this machine's toolchain directory.

Deploy `dist/` as static files. Serve `.wasm` files as `application/wasm` and
JavaScript as JavaScript. The engine is downloaded from the same origin at startup,
before files can be selected. Workers are inline, generated bindings use a local
blob URL, and a compiled WASM module is passed to a fresh worker for every job;
document operations do not need to fetch their engine assets. Host CSP must permit
the required local blob workers/modules and WASM compilation. A reviewed deployment
header policy and subpath coverage are still pending. Generated
bindings in `public/wasm/` and compiled output are not committed.

## Project layout

```text
src/                  Browser application and worker
crates/pdf-core/      Rust crate exported to WebAssembly
public/wasm/          Generated bindings and WASM (ignored)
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

The broader fidelity corpus, previews, measured cross-browser resource budgets,
dependency-license review, other tools, and offline support remain pending as
described in the spec. No application license has been selected yet; do not assume
permission for redistribution until one is added.
