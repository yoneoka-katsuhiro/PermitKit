"""Prepare the offline mesh index from Ebihara & Nitta's original ESM2.csv."""

import argparse
import csv
import hashlib
import io
import json
import re
from collections import defaultdict
from pathlib import Path
from tempfile import NamedTemporaryFile


TEMPLATES = Path(__file__).resolve().parents[1] / "app" / "templates"


def build(source_file, crosswalk):
    data = source_file.read_bytes()
    metadata = crosswalk["source"]
    if hashlib.md5(data).hexdigest() != metadata["fileMD5"]:
        raise ValueError(
            "The file does not match Dryad's published ESM2.csv checksum. "
            "Use the original file from https://doi.org/" + metadata["doi"]
        )
    # The verified original includes CP932 characters in herbarium registration numbers.
    # Taxon IDs and secondary mesh codes are ASCII.
    reader = csv.reader(io.StringIO(data.decode("cp932"), newline=""))
    fields = [re.sub("[^a-z0-9]", "", f.casefold()) for f in next(reader)]
    taxon_col = fields.index("taxonid")
    mesh_col = fields.index("secondarygridcode")
    records = defaultdict(set)
    input_rows = 0
    matched_rows = 0
    for row in reader:
        if not row or not any(row):
            continue
        input_rows += 1
        taxon_id = row[taxon_col].strip()
        if taxon_id.isascii() and taxon_id.isdecimal():
            taxon_id = str(int(taxon_id))
        sci = crosswalk["taxa"].get(taxon_id)
        code = row[mesh_col].strip()
        if not sci or code.upper() in {"", "NA", "N/A"}:
            continue
        if not re.fullmatch("[0-9]{4}[0-7]{2}", code):
            raise ValueError(f"Invalid secondary grid code {code!r} on line {reader.line_num}")
        records[sci].add(int(code))
        matched_rows += 1
    if not records:
        raise ValueError("No matching taxa with a mesh record were found.")
    return {
        "version": 1,
        "source": {**metadata, "originalFileVerified": True, "inputRows": input_rows,
                   "matchedRows": matched_rows},
        "taxa": {name: sorted(codes) for name, codes in sorted(records.items())},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path, help="Original published Dryad ESM2.csv")
    parser.add_argument("--output", type=Path, default=TEMPLATES / "fern-distribution.json")
    args = parser.parse_args()
    crosswalk = json.loads((TEMPLATES / "fern-crosswalk.json").read_text(encoding="utf-8"))
    result = build(args.csv, crosswalk)
    with NamedTemporaryFile(dir=args.output.parent, delete=False) as handle:
        stage = Path(handle.name)
    try:
        stage.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        stage.chmod(0o644)
        stage.replace(args.output)
    finally:
        stage.unlink(missing_ok=True)
    taxa = result["taxa"]
    print(f"{len(taxa)} taxa, {sum(map(len, taxa.values()))} unique taxon/cell records.")


if __name__ == "__main__":
    main()
