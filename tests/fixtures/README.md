# Synthetic PDF fixtures

Run `python tests/pdf_fixtures.py` with `tests/requirements.txt` installed.
Generated PDFs and `expected.json` are ignored, not committed.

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

`check_pdf.py` uses QPDF through pikepdf for syntax and PDFium for independent text,
geometry, and pixel comparisons. This is not a comprehensive compatibility corpus.
