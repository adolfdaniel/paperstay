"""Independent output validation using QPDF (pikepdf) and PDFium."""

import sys
import re
import tempfile
import zipfile
from pathlib import Path

import pikepdf
import pypdfium2 as pdfium
from PIL import Image, ImageChops, ImageStat, ImageOps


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

def compare_preview(png, source, page_number):
    with pdfium.PdfDocument(source) as pdf:
        page = pdf[page_number]
        actual = Image.open(png).convert("RGB")
        scale = max(actual.size) / max(page.get_size())
        bitmap = page.render(scale=scale)
        expected = bitmap.to_pil().convert("RGB")
        assert all(abs(a - b) <= 1 for a, b in zip(actual.size, expected.size))
        expected = expected.resize(actual.size)
        difference = ImageStat.Stat(ImageChops.difference(actual, expected))
        assert max(difference.mean) < 6, f"Preview changed: {difference.mean}"
        ink = lambda image: image.convert("L").point(lambda value: 255 if value < 200 else 0).histogram()[255]
        assert 0.65 < ink(actual) / max(ink(expected), 1) < 1.5, "Blank or incomplete preview"
        bitmap.close()
        page.close()

def compare_organized(output, source, plan):
    with tempfile.TemporaryDirectory() as directory:
        expected = Path(directory) / "expected.pdf"
        with pikepdf.open(source) as original, pikepdf.Pdf.new() as pdf:
            for number, rotation in plan:
                pdf.pages.append(original.pages[number])
                page = pdf.pages[-1]
                page.obj.Rotate = (int(page.obj.get("/Rotate", 0)) + rotation) % 360
            pdf.save(expected)
        compare(output, [(expected, index) for index in range(len(plan))])

def compare_image_pdf(output, size, landscape, sources):
    assert validate(output) == len(sources)
    with pikepdf.open(output) as pdf:
        assert "/Info" not in pdf.trailer and "/Metadata" not in pdf.Root
        assert b"private-fixture-metadata" not in Path(output).read_bytes()
    with pdfium.PdfDocument(output) as pdf:
        for index, source in enumerate(sources):
            image = ImageOps.exif_transpose(Image.open(source)).convert("RGBA")
            white = Image.new("RGBA", image.size, "white")
            image = Image.alpha_composite(white, image).convert("RGB")
            width, height = image.size if size == "image" else ((595.2756, 841.8898) if size == "a4" else (612, 792))
            if size != "image" and landscape:
                width, height = height, width
            page = pdf[index]
            assert all(abs(a - b) < 0.02 for a, b in zip(page.get_size(), (width, height)))
            bitmap = page.render(scale=1)
            actual = bitmap.to_pil().convert("RGB")
            expected = Image.new("RGB", actual.size, "white")
            scale = min(width / image.width, height / image.height)
            rendered = image.resize((round(image.width * scale), round(image.height * scale)))
            expected.paste(rendered, (round((width - rendered.width) / 2), round((height - rendered.height) / 2)))
            mean = ImageStat.Stat(ImageChops.difference(actual, expected)).mean
            assert max(mean) < 6, f"Image PDF changed: {mean}"
            bitmap.close()
            page.close()

if __name__ == "__main__":
    if sys.argv[1] == "--organized":
        compare_organized(sys.argv[2], sys.argv[3], [
            tuple(map(int, item.split(":"))) for item in sys.argv[4:]
        ])
    elif sys.argv[1] == "--image-pdf":
        compare_image_pdf(sys.argv[2], sys.argv[3], sys.argv[4] == "landscape", sys.argv[5:])
    elif sys.argv[1] == "--raster":
        with Image.open(sys.argv[2]) as image, pdfium.PdfDocument(sys.argv[3]) as pdf:
            assert image.format == sys.argv[6]
            width, height = pdf[int(sys.argv[4])].get_size()
            assert all(abs(a - b * int(sys.argv[5]) / 72) <= 1 for a, b in zip(image.size, (width, height)))
        compare_preview(sys.argv[2], sys.argv[3], int(sys.argv[4]))
    elif sys.argv[1] == "--split":
        with zipfile.ZipFile(sys.argv[2]) as archive, tempfile.TemporaryDirectory() as directory:
            pages = list(map(int, sys.argv[4:]))
            assert archive.namelist() == [f"page-{number + 1:04}.pdf" for number in pages]
            for number, name in zip(pages, archive.namelist()):
                output = Path(directory) / name
                output.write_bytes(archive.read(name))
                compare(output, [(Path(sys.argv[3]), number)])
    elif sys.argv[1] == "--preview":
        compare_preview(sys.argv[2], sys.argv[3], int(sys.argv[4]))
    elif sys.argv[1] == "--fixtures":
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
