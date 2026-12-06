"""Build Loom's on-demand handwriting subsets. Run with fonttools[woff] and
the official Xiaolai-Regular.ttf from https://github.com/lxgw/kose-font/releases/tag/v3.126.
The bundled OFL.txt is from the same release tag.
"""
import hashlib
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont


def encoded_characters(encoding, lead_bytes):
    return {
        ord(char)
        for lead in lead_bytes
        for trail in range(0x40, 0xFF)
        for char in bytes([lead, trail]).decode(encoding, errors="ignore")
    }


source = Path(sys.argv[1])
if hashlib.sha256(source.read_bytes()).hexdigest() != "e2f68daf0e72777a8cf58bc83de1b98634b251e537ddbfca24b0ae50d1802da2":
    raise ValueError("Expected the unmodified Xiaolai v3.126 proportional font")

dest = Path(__file__).resolve().parents[1] / "web/vendor/xiaolai-3.126"
dest.mkdir(parents=True, exist_ok=True)
with TTFont(source) as font:
    supported = set(font.getBestCmap())
latin = supported & (set(range(0x0250)) | set(range(0x0300, 0x0370)) |
                     set(range(0x1E00, 0x1F00)) | set(range(0x2000, 0x2070)))
# Cover everyday simplified and traditional writing before fetching rare ideographs.
common = encoded_characters("gb2312", range(0xA1, 0xD8)) | encoded_characters("big5", range(0xA1, 0xC7))
common.update(range(0x2000, 0x2070))
common.update(range(0x3000, 0x3040))
common.update(range(0xFF00, 0xFFF0))
common = (common & supported) - latin
# Retain all remaining Chinese characters, including supplementary-plane and compatibility forms.
han = {c for c in supported if 0x2E80 <= c <= 0x9FFF or 0xF900 <= c <= 0xFAFF or 0x20000 <= c <= 0x323AF}
for name, chars in (("latin", latin), ("common", common), ("extended", han - common)):
    with TTFont(source, recalcTimestamp=False) as font:
        options = subset.Options()
        options.name_IDs = ["*"]
        options.name_languages = ["*"]
        worker = subset.Subsetter(options=options)
        worker.populate(unicodes=chars)
        worker.subset(font)
        font.flavor = "woff2"
        font.save(dest / (name + ".woff2"))
