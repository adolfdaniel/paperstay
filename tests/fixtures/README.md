# Synthetic PDF fixtures

Run `python tests/pdf_fixtures.py` with `tests/requirements.txt` installed.
Generated PDFs and `expected.json` are ignored, not committed.
Generated PNG/JPEG images are ignored as well.

The generator authors its own text and vector shapes. The non-Latin fixture embeds
Bitstream Vera from the ReportLab installation; its license is supplied with
ReportLab (`fonts/bitstream-vera-license.txt`). No user documents or network
downloads are used as fixture content.

`mixed.pdf` has selectable Greek text, embedded/shared font resources, different
page dimensions, a crop box, and an existing rotation. `inherited.pdf` adds page
inheritance and an indirect resource cycle, using a direct fixture writer to
avoid QPDF's inheritance flattening. `object-streams.pdf` tests object/xref streams
separately. `large.pdf` has a 19 MiB comment in a content stream, exercising bulk
input transfer without a large image allocation. `page-reference.pdf` contains
a page reference in its resource graph; the copier must reject it and identify
the failing input instead of copying an old page tree. `linked.pdf`
contains a cross-page link and must be rejected by the initial conservative
implementation, not silently lose its annotation.

Encrypted files cover both nonempty and empty user passwords. `actions.pdf`
contains a scripted open action and `malformed.pdf` is intentionally invalid.

`many-pages.pdf` repeats a synthetic page 45 times to exercise lazy thumbnails and
bounded retention. `images.pdf` combines an authored solid-color bitmap and a
standard font. `jpeg2000.pdf` encodes that bitmap with Pillow's JPEG2000 encoder
to exercise the prepared WASM decoder. `wide-image.pdf` uses a 9000-by-2 image
to exercise scratch-surface rejection without a large allocation.
`huge-image.pdf` changes its image dimensions beyond the decoding
guard; its short image payload is intentional and must never reach a decoder.
`scan.pdf` contains a nine-megapixel RGB bitmap within the supported image cap.
`repeated-mask.pdf` paints the same stencil mask twice to exercise PDF.js's
cached-mask canvas lifecycle. `huge-inline-image.pdf` puts an authored compressed
RGB image just above 16 million pixels inside its content stream; PDF.js must
reject it before decoding instead of returning a blank successful preview.

`late-page-reference.pdf` fails copying the second page, verifying atomic split
archives rather than exposing the first successful result. `large-page.pdf`
exercises a DPI pixel-limit error and recovery at a lower resolution.
`transparent.png` and `oriented.jpg` are authored colored shapes with deliberately
identifiable text/EXIF metadata; independent checks verify white compositing,
EXIF rotation, dimensions, ordering, and metadata exclusion in image PDFs.
`progressive.jpg`, `cmyk.jpg`, `sixteen-bit.png`, and `oversized.png` exercise the
documented image subset and dimension guards; the oversized PNG changes only its
header and checksum so rejection happens without allocating its declared pixels.

`check_pdf.py` uses QPDF through pikepdf for syntax and PDFium for independent text,
geometry, and pixel comparisons. This is not a comprehensive compatibility corpus.
The preview comparison tolerates rendering/antialiasing differences while
rejecting blank or substantially changed output.
