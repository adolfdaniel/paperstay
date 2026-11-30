"""Independent output validation using QPDF (pikepdf) and PDFium."""

import sys
import re
from pathlib import Path

import pikepdf
import pypdfium2 as pdfium


def validate(path):
    with pikepdf.open(path) as pdf:
        problems = pdf.check_pdf_syntax()
        if problems:
            raise AssertionError(problems)
        return len(pdf.pages)


def compare(output, references):
    assert validate(output) == len(references)
    with pdfium.PdfDocument(output) as merged:
        for index, (source, page_number) in enumerate(references):
            with pdfium.PdfDocument(source) as original:
                before, after = original[page_number], merged[index]
                assert before.get_size() == after.get_size(), "Changed page geometry"
                assert before.get_textpage().get_text_range() == after.get_textpage().get_text_range(), "Changed text"
                a, b = before.render(scale=1), after.render(scale=1)
                assert (a.width, a.height) == (b.width, b.height)
                assert bytes(a.buffer) == bytes(b.buffer), "Changed rendered appearance"
                a.close()
                b.close()
                before.close()
                after.close()


if __name__ == "__main__":
    if sys.argv[1] == "--fixtures":
        root = Path(__file__).parent / "fixtures"
        for name in ["mixed.pdf", "inherited.pdf", "object-streams.pdf", "linked.pdf", "actions.pdf"]:
            assert validate(root / name) == 2
        # QPDF materializes inheritance even on open. Check the fixture writer's
        # single-line raw dictionaries, not QPDF's normalized in-memory view.
        dictionaries = re.findall(
            rb"(?m)^\d+ 0 obj\n(<<[^\r\n]*>>)\nendobj",
            (root / "inherited.pdf").read_bytes(),
        )
        parent = next(obj for obj in dictionaries if b"/Type /Pages " in obj)
        child = next(obj for obj in dictionaries if b"/Type /Page " in obj)
        for key in [b"/Resources", b"/MediaBox", b"/Rotate", b"/CropBox"]:
            assert key in parent and key not in child, f"Fixture lost inheritance: {key}"
        try:
            validate(root / "malformed.pdf")
        except pikepdf.PdfError:
            pass
        else:
            raise AssertionError("Checker accepted malformed fixture")
        with pdfium.PdfDocument(root / "mixed.pdf") as doc:
            assert "Ωπ" in doc[0].get_textpage().get_text_range()
    else:
        refs = [(Path(name), int(page)) for name, page in (arg.rsplit(":", 1) for arg in sys.argv[2:])]
        compare(Path(sys.argv[1]), refs)
    print("Independent QPDF/PDFium validation passed.")
