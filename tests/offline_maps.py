"""Prepare a deterministic local raster and check the actual Office files after a cold launch."""

import hashlib
import json
import math
import struct
import sys
import zlib
from pathlib import Path
from zipfile import ZipFile


def seed(cache):
    cache.mkdir(exist_ok=True)
    lon, lat = 123.86, 24.345
    for z in range(9, 19):
        n = 2 ** z
        x = int((lon + 180) / 360 * n)
        y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) * n / 2)
        # Grayscale quadrants distinguish the durable Z18 source and parent crops.
        shade = 20 + z
        rows = b"".join(b"\x00" + bytes([shade + (80 if row >= 128 else 0)]) * 128 +
                        bytes([shade + (145 if row >= 128 else 65)]) * 128 for row in range(256))

        def chunk(tag, contents):
            return (struct.pack(">I", len(contents)) + tag + contents +
                    struct.pack(">I", zlib.crc32(tag + contents)))

        png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 256, 256, 8, 0, 0, 0, 0)) +
               chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
        radius = max(1, math.ceil(8 * 2 ** (z - 18)))
        for tx in range(x - radius, x + radius + 1):
            for ty in range(y - radius, y + radius + 1):
                (cache / f"{z}-{tx}-{ty}.png").write_bytes(png)


def plates(book, prefix):
    with ZipFile(book) as archive:
        graphics = []
        text = []
        for name in archive.namelist():
            if name.startswith(prefix + "/media/") and name.endswith(".png"):
                png = archive.read(name)
                # The map canvas is deliberately higher resolution than the 1250x555 layout.
                if struct.unpack(">II", png[16:24]) == (1875, 833):
                    graphics.append(hashlib.sha256(png).hexdigest())
            if name == "word/document.xml" or name.startswith("ppt/slides/slide") and name.endswith(".xml"):
                text.append(archive.read(name).decode("utf-8"))
        assert "".join(text).count("標準地図") >= 2, f"Offline map captions missing in {book}"
        assert len(set(graphics)) >= 2, f"Missing park/forest maps in {book}"
        return set(graphics)


def verify(library):
    originals = [json.loads(f.read_text()) for f in (library / "History").glob("*.json")]
    record = next(r for r in originals if r["title"] == "2026年度_試験調査")
    project = record["project"]
    export = project["lastExport"]
    assert not export["overviewSites"]
    folder = Path(record["path"]).parent / "申請書" / export["batch"]
    for word in folder.glob("*.docx"):
        slide = folder / (word.stem + "_別添_調査資料.pptx")
        assert plates(word, "word") == plates(slide, "ppt"), f"Map plates differ in {word} and {slide}"
    assert list(folder.glob("*.docx")), folder
    print("PASS: exported Word and PowerPoint embed the same full-resolution offline park and forest maps")


if __name__ == "__main__":
    {"seed": seed, "verify": verify}[sys.argv[1]](Path(sys.argv[2]))
