"""Synthetic, redistributable fixtures; generated locally, never downloaded."""

import io
import json
from pathlib import Path

import pikepdf
import reportlab
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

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
    font = Path(reportlab.__file__).parent / "fonts" / "Vera.ttf"
    pdfmetrics.registerFont(TTFont("FixtureVera", str(font)))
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
