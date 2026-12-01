"""Synthetic, redistributable fixtures; generated locally, never downloaded."""

import io
import json
import zlib
from pathlib import Path

import pikepdf
import reportlab
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader
from PIL import Image, ImageDraw, ImageFont, PngImagePlugin

ROOT = Path(__file__).parent / "fixtures"

def save_without_flattening(pdf, path):
    """Write fixture objects directly; QPDF's normal save flattens inheritance."""
    data = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
    offsets = {}
    for obj in pdf.objects:
        number, generation = obj.objgen
        assert generation == 0
        offsets[number] = len(data)
        data.extend(f"{number} 0 obj\n".encode())
        if isinstance(obj, pikepdf.Stream):
            raw = obj.read_raw_bytes()
            obj.stream_dict.Length = len(raw)
            data.extend(obj.stream_dict.unparse(resolved=True))
            data.extend(b"\nstream\n" + raw + b"\nendstream")
        else:
            data.extend(obj.unparse(resolved=True))
        data.extend(b"\nendobj\n")
    start = len(data)
    size = max(offsets) + 1
    data.extend(f"xref\n0 {size}\n0000000000 65535 f \n".encode())
    for number in range(1, size):
        if number in offsets:
            data.extend(f"{offsets[number]:010} 00000 n \n".encode())
        else:
            data.extend(b"0000000000 00000 f \n")
    pdf.trailer.Size = size
    data.extend(b"trailer\n" + pdf.trailer.unparse(resolved=True))
    data.extend(f"\nstartxref\n{start}\n%%EOF\n".encode())
    path.write_bytes(data)


def main():
    ROOT.mkdir(exist_ok=True)
    sample = Image.new("RGBA", (60, 40), (255, 0, 0, 128))
    ImageDraw.Draw(sample).rectangle((30, 0, 59, 39), fill=(0, 80, 200, 255))
    metadata = PngImagePlugin.PngInfo()
    metadata.add_text("Comment", "private-fixture-metadata")
    sample.save(ROOT / "transparent.png", pnginfo=metadata)
    oriented = Image.new("RGB", (20, 40), (20, 160, 80))
    ImageDraw.Draw(oriented).rectangle((0, 0, 9, 19), fill=(200, 30, 70))
    exif = Image.Exif()
    exif[274] = 6
    exif[271] = "private-fixture-metadata"
    oriented.save(ROOT / "oriented.jpg", exif=exif, quality=95)
    oriented.save(ROOT / "progressive.jpg", progressive=True, quality=95)
    Image.new("CMYK", (10, 10)).save(ROOT / "cmyk.jpg")
    Image.new("I;16", (10, 10)).save(ROOT / "sixteen-bit.png")
    oversized = bytearray((ROOT / "transparent.png").read_bytes())
    oversized[16:24] = (20_000).to_bytes(4, "big") * 2
    oversized[29:33] = zlib.crc32(oversized[12:29]).to_bytes(4, "big")
    (ROOT / "oversized.png").write_bytes(oversized)
    font = Path(reportlab.__file__).parent / "fonts" / "Vera.ttf"
    pdfmetrics.registerFont(TTFont("FixtureVera", str(font)))
    scanned = canvas.Canvas(str(ROOT / "ocr-scanned.pdf"), invariant=True, pagesize=(612, 792))
    for title, line in [
        ("PAPERSTAY PRIVATE OCR", "Invoice total 12345"),
        ("SECOND SCANNED PAGE", "Keep this text local"),
    ]:
        image = Image.new("RGB", (1275, 1650), "white")
        pen = ImageDraw.Draw(image)
        pen.text((100, 160), title, font=ImageFont.truetype(str(font), 48), fill="black")
        pen.text((100, 260), line, font=ImageFont.truetype(str(font), 40), fill="black")
        scanned.drawImage(ImageReader(image), 0, 0, width=612, height=792)
        scanned.showPage()
    scanned.save()
    blank = canvas.Canvas(str(ROOT / "ocr-blank.pdf"), invariant=True, pagesize=(612, 792))
    blank.showPage()
    blank.save()
    raw = io.BytesIO()
    drawing = canvas.Canvas(raw, invariant=True, pageCompression=1)
    expected = []
    for label, size in [
        ("First page: café Ωπ", (400, 600)),
        ("Second page: shared font", (600, 400)),
    ]:
        drawing.setPageSize(size)
        drawing.setFont("FixtureVera", 16)
        drawing.drawString(40, 100, label)
        drawing.setFillColorRGB(0.1, 0.6, 0.3)
        drawing.rect(40, 140, 120, 80, fill=1)
        drawing.showPage()
        expected.append(label)
    drawing.save()
    with pikepdf.open(raw) as pdf:
        pdf.pages[1].obj.Rotate = 90
        pdf.pages[1].obj.CropBox = pikepdf.Array([10, 20, 580, 390])
        pdf.save(ROOT / "mixed.pdf")
        parent = pdf.Root.Pages
        first = pdf.pages[0].obj
        for key in ["/Resources", "/MediaBox"]:
            parent[key] = first[key]
            del first[key]
        # Shared resources include an intentional indirect cycle.
        cycle = pdf.make_indirect(pikepdf.Dictionary())
        cycle["/Self"] = cycle
        parent.Resources["/FixtureCycle"] = cycle
        parent.Rotate = 90
        parent.CropBox = pikepdf.Array([20, 30, 380, 570])
        del first.Rotate
        save_without_flattening(pdf, ROOT / "inherited.pdf")
        pdf.save(ROOT / "object-streams.pdf", object_stream_mode=pikepdf.ObjectStreamMode.generate)
    with pikepdf.open(ROOT / "mixed.pdf") as pdf:
        content = pdf.pages[0].obj.Contents
        content.write(content.read_bytes() + b"\n%" + b"a" * (19 * 1024 * 1024) + b"\n")
        pdf.save(ROOT / "large.pdf", compress_streams=False)
    with pikepdf.open(ROOT / "mixed.pdf") as pdf:
        pdf.pages[0].obj.Resources["/FixturePageReference"] = pdf.pages[1].obj
        pdf.save(ROOT / "page-reference.pdf")
    with pikepdf.open(ROOT / "mixed.pdf") as pdf:
        pdf.pages[1].obj.Resources = pikepdf.Dictionary(pdf.pages[1].obj.Resources)
        pdf.pages[1].obj.Resources["/FixturePageReference"] = pdf.pages[0].obj
        pdf.save(ROOT / "late-page-reference.pdf")
    with pikepdf.open(ROOT / "mixed.pdf") as pdf:
        many = pikepdf.Pdf.new()
        for _ in range(45):
            many.pages.append(pdf.pages[0])
        many.save(ROOT / "many-pages.pdf")
    with pikepdf.open(ROOT / "mixed.pdf") as pdf:
        pdf.pages[0].obj.MediaBox = pikepdf.Array([0, 0, 2000, 2500])
        del pdf.pages[1]
        pdf.save(ROOT / "large-page.pdf")
    image_raw = io.BytesIO()
    image_drawing = canvas.Canvas(image_raw, invariant=True, pagesize=(400, 600))
    image_drawing.setFont("Helvetica", 20)
    image_drawing.drawString(40, 100, "Local image and standard font")
    image_drawing.drawImage(
        ImageReader(Image.new("RGB", (80, 60), (30, 120, 200))),
        40, 150, width=240, height=180,
    )
    image_drawing.save()
    (ROOT / "images.pdf").write_bytes(image_raw.getvalue())
    with pikepdf.open(ROOT / "images.pdf") as pdf:
        image = next(iter(pdf.pages[0].obj.Resources.XObject.values()))
        encoded = io.BytesIO()
        Image.new("RGB", (80, 60), (30, 120, 200)).save(encoded, format="JPEG2000")
        image.write(encoded.getvalue(), filter=pikepdf.Name.JPXDecode)
        pdf.save(ROOT / "jpeg2000.pdf")
    with pikepdf.open(ROOT / "images.pdf") as pdf:
        image = next(iter(pdf.pages[0].obj.Resources.XObject.values()))
        image.Width = 9000
        image.Height = 2
        image.write(zlib.compress(bytes([30, 120, 200]) * 9000 * 2), filter=pikepdf.Name.FlateDecode)
        pdf.save(ROOT / "wide-image.pdf")
    with pikepdf.open(ROOT / "images.pdf") as pdf:
        image = next(iter(pdf.pages[0].obj.Resources.XObject.values()))
        image.Width = 20_000
        image.Height = 20_000
        pdf.save(ROOT / "huge-image.pdf")
    with pikepdf.open(ROOT / "images.pdf") as pdf:
        image = next(iter(pdf.pages[0].obj.Resources.XObject.values()))
        image.Width = image.Height = 3000
        image.write(zlib.compress(bytes([30, 120, 200]) * 3000 * 3000), filter=pikepdf.Name.FlateDecode)
        pdf.save(ROOT / "scan.pdf")
    with pikepdf.Pdf.new() as pdf:
        page = pdf.add_blank_page(page_size=(400, 400))
        mask = pdf.make_stream(bytes([0x55, 0xAA]) * (256 * 256 // 16))
        mask.Type = pikepdf.Name.XObject
        mask.Subtype = pikepdf.Name.Image
        mask.Width = mask.Height = 256
        mask.BitsPerComponent = 1
        mask.ImageMask = True
        page.obj.Resources = pikepdf.Dictionary(XObject=pikepdf.Dictionary(Mask=mask))
        page.obj.Contents = pdf.make_stream(
            b"q 0.1 0.4 0.8 rg 350 0 0 350 10 10 cm /Mask Do Q\n"
            b"q 0.8 0.2 0.1 rg 350 0 0 350 40 40 cm /Mask Do Q\n"
        )
        pdf.save(ROOT / "repeated-mask.pdf")
    with pikepdf.Pdf.new() as pdf:
        page = pdf.add_blank_page(page_size=(400, 400))
        payload = zlib.compress(bytes([30, 120, 200]) * 4001 * 4000)
        page.obj.Contents = pdf.make_stream(
            b"q 350 0 0 350 25 25 cm BI /W 4001 /H 4000 /BPC 8 /CS /RGB /F /Fl ID\n"
            + payload + b"\nEI Q\n"
        )
        pdf.save(ROOT / "huge-inline-image.pdf")
    with pikepdf.open(ROOT / "mixed.pdf") as pdf:
        annotation = pdf.make_indirect(
            pikepdf.Dictionary(
                Type=pikepdf.Name.Annot,
                Subtype=pikepdf.Name.Link,
                Rect=pikepdf.Array([40, 90, 300, 120]),
                Dest=pikepdf.Array([pdf.pages[1].obj, pikepdf.Name.Fit]),
            )
        )
        pdf.pages[0].obj.Annots = pikepdf.Array([annotation])
        pdf.save(ROOT / "linked.pdf")
    for name, password in [("encrypted.pdf", "test-only"), ("empty-password.pdf", "")]:
        with pikepdf.open(ROOT / "mixed.pdf") as pdf:
            pdf.save(ROOT / name, encryption=pikepdf.Encryption(owner="fixture-owner", user=password))
    with pikepdf.open(ROOT / "mixed.pdf") as pdf:
        pdf.Root.OpenAction = pikepdf.Dictionary(
            S=pikepdf.Name.JavaScript, JS=pikepdf.String("app.alert('fixture')")
        )
        pdf.save(ROOT / "actions.pdf", object_stream_mode=pikepdf.ObjectStreamMode.generate)
    (ROOT / "malformed.pdf").write_bytes(b"%PDF-1.7\nnot a document\n%%EOF\n")
    (ROOT / "expected.json").write_text(json.dumps({"text": expected}, ensure_ascii=False) + "\n")
    print(f"Generated synthetic fixtures in {ROOT}")


if __name__ == "__main__":
    main()
