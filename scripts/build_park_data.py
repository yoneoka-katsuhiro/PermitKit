#!/usr/bin/env python3
"""Build the public national-park data pack from a PermitKit GIS workspace (Python 3 + Pillow)."""

import argparse
import csv
import json
import math
import re
import shutil
import sqlite3
import struct
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from PIL import Image, ImageDraw

PROJECT = Path(__file__).resolve().parents[1]
DATABASE = Path("全国共通/parks_and_forests.gpkg")
LAYERS = ("park_zones", "forest_compartments")
METADATA = ("gpkg_spatial_ref_sys", "gpkg_contents", "gpkg_geometry_columns", "gpkg_extensions",
            "gpkg_ogr_contents", "gpkg_tile_matrix_set", "gpkg_tile_matrix")
SOURCE_IDS = (
    "parks_official", "np_2018", "np_hokkaido", "a45", "plant", "rare_web", "rare_xlsx",
    "park_office", "forest_office", "ogasawara_forest", "law_parks", "law_rare", "order_rare",
)
FOREST_CREDIT = "国土数値情報（国有林野）／国土交通省・原典 林野庁"
LAND_URL = "https://www.naturalearthdata.com/downloads/10m-physical-vectors/10m-land/"


def build_database(source, destination, zone_sources):
    db = sqlite3.connect(destination.resolve().as_uri(), uri=True)
    db.row_factory = sqlite3.Row
    db.execute("ATTACH DATABASE ? AS original", (source.resolve().as_uri() + "?mode=ro",))
    if db.execute("PRAGMA original.application_id").fetchone()[0] != 0x47504B47:
        raise ValueError("Input is not a GeoPackage")

    def schema(name):
        record = db.execute("SELECT sql FROM original.sqlite_master WHERE name=?", (name,)).fetchone()
        if not record:
            raise ValueError(f"Missing source schema for {name}")
        db.execute(record[0])

    def copy(table, condition="1", parameters=()):
        db.execute(f'INSERT INTO main."{table}" SELECT * FROM original."{table}" WHERE {condition}',
                   parameters)

    db.execute("PRAGMA application_id = 1196444487")
    version = db.execute("PRAGMA original.user_version").fetchone()[0]
    db.execute(f"PRAGMA user_version = {version}")
    db.execute("CREATE TABLE parks (fid INTEGER PRIMARY KEY, park_id TEXT NOT NULL UNIQUE, park_name TEXT, park_type TEXT, "
               "folder TEXT, min_lon REAL, min_lat REAL, max_lon REAL, max_lat REAL, "
               "zone_vintage TEXT, zone_source TEXT, official_url TEXT)")
    marks = ",".join("?" for _ in zone_sources)
    db.execute(f"""INSERT INTO main.parks
        SELECT fid,park_id,park_name,park_type,'maps/' || park_id,min_lon,min_lat,max_lon,max_lat,
               zone_vintage,zone_source,official_url
        FROM original.parks WHERE park_type='国立公園' AND zone_source IN ({marks})
        ORDER BY park_id""", zone_sources)
    parks = list(db.execute("SELECT p.park_id,o.folder source_folder,p.zone_source,p.folder "
                            "FROM main.parks p JOIN original.parks o USING(park_id) ORDER BY p.park_id"))
    if not parks or any(not re.fullmatch(r"NP[0-9]{3}", p["park_id"]) for p in parks):
        raise ValueError("No eligible national park catalogue")
    retained = "park_id IN (SELECT park_id FROM main.parks)"
    role = "role IN ('park_permits','forest_entry','forest_regional')"
    attributes = {
        "park_forest": retained,
        "zone_codes": "1",
        "park_office": f"{retained} AND {role}",
        "offices": "office_id IN (SELECT office_id FROM main.park_office)",
        "designations": f"{retained} AND rule='special_plant'",
        "coverage": f"{retained} AND rule='special_plant'",
        "domestic_rare_species": "kingdom='植物界'",
    }
    all_tables = (*LAYERS, "parks", *attributes, "sources")
    for table in (*METADATA, *LAYERS, *attributes, "sources"):
        schema(table)
    for table, condition in attributes.items():
        copy(table, condition)
    ids = [key for key in SOURCE_IDS if key not in ("np_2018", "np_hokkaido") or key in zone_sources]
    copy("sources", f"source_id IN ({','.join('?' for _ in ids)})", ids)
    db.executemany("UPDATE main.sources SET note=? WHERE source_id=?", [
        ("各公園の現行の区域図・計画図は公園別の環境省サイトで確認できます。", "parks_official"),
        ("環境省生物多様性センター原典。無償で利用できます。配信元は予告なく変更・削除・移転する場合があり、"
         "利用による損害の責任を負いません。現行の区域・規制は管轄の環境省地方環境事務所に確認してください。", "np_2018"),
    ])
    copy("park_zones", retained)
    copy("forest_compartments", "rinban_id IN (SELECT rinban_id FROM main.park_forest)")
    copy("gpkg_spatial_ref_sys")
    copy("gpkg_contents", f"table_name IN ({','.join('?' for _ in all_tables)})", all_tables)
    for table in ("gpkg_extensions", "gpkg_geometry_columns", "gpkg_ogr_contents"):
        copy(table, "table_name IN ('park_zones','forest_compartments')")
    db.executemany("UPDATE gpkg_contents SET description=? WHERE table_name=?", [
        ("国立公園の地種区分（WGS 84）", "park_zones"), ("国立公園・表示範囲・出典", "parks"),
        ("国立公園の指定植物", "designations"), ("国内希少野生動植物種のうち植物界", "domestic_rare_species"),
    ])
    for layer in LAYERS:
        index = f"rtree_{layer}_geom"
        schema(index)
        db.execute(f"INSERT INTO main.{index} SELECT r.* FROM original.{index} r "
                   f"JOIN main.{layer} g ON g.fid=r.id ORDER BY r.id")
        # Preserve full-precision layer extents using the double-precision GeoPackage envelopes.
        bounds = [math.inf, -math.inf, math.inf, -math.inf]
        for header, in db.execute(f"SELECT substr(geom,1,40) FROM main.{layer} WHERE geom IS NOT NULL"):
            if header[:2] != b"GP" or (header[3] >> 1) & 7 == 0:
                raise ValueError(f"Missing GeoPackage envelope in {layer}")
            x0, x1, y0, y1 = struct.unpack_from(("<" if header[3] & 1 else ">") + "4d", header, 8)
            bounds = [min(bounds[0], x0), max(bounds[1], x1), min(bounds[2], y0), max(bounds[3], y1)]
        db.execute("UPDATE gpkg_contents SET min_x=?,max_x=?,min_y=?,max_y=? WHERE table_name=?",
                   (*bounds, layer))
        db.execute(f"UPDATE gpkg_ogr_contents SET feature_count=(SELECT COUNT(*) FROM main.{layer}) "
                   "WHERE table_name=?", (layer,))
        missing = db.execute(f"SELECT count(*) FROM main.{layer} g LEFT JOIN main.{index} r ON r.id=g.fid "
                             "WHERE g.geom IS NOT NULL AND r.id IS NULL").fetchone()[0]
        if missing or db.execute("SELECT rtreecheck(?)", (index,)).fetchone()[0] != "ok":
            raise ValueError(f"Incomplete spatial index for {layer}")
    for row in db.execute("SELECT name,tbl_name FROM original.sqlite_master "
                          "WHERE type IN ('index','trigger') AND sql IS NOT NULL ORDER BY name"):
        if row["tbl_name"] in (*LAYERS, *attributes, "gpkg_tile_matrix"):
            schema(row["name"])
    if db.execute("SELECT 1 FROM main.parks p WHERE NOT EXISTS "
                  "(SELECT 1 FROM main.park_zones z WHERE z.park_id=p.park_id)").fetchone():
        raise ValueError("Park has no zoning geometry")
    if db.execute("PRAGMA foreign_key_check").fetchone():
        raise ValueError("Invalid data relationships")
    db.commit()
    db.execute("VACUUM")
    if db.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
        raise ValueError("Invalid output database")
    db.execute("DETACH DATABASE original")
    return db, parks


def mercator(latitude):
    return math.degrees(math.asinh(math.tan(math.radians(latitude))))


def latitude(y):
    return math.degrees(math.atan(math.sinh(math.radians(y))))


def draw_overview(data, land, path):
    # Natural Earth land image in the app is a Web Mercator crop of (119E,18N) to (156E,49N).
    w, h = 1440, 960
    west, south, east, north = data["bounds"]
    top, bottom = mercator(north), mercator(south)
    scale = max((east - west) / w, (top - bottom) / h) * 1.13
    left = (west + east - scale * w) / 2
    top = (top + bottom + scale * h) / 2
    right, bottom = left + scale * w, top - scale * h
    ox = (left - 119) * land.width / 37
    oy = (mercator(49) - top) * land.height / (mercator(49) - mercator(18))
    image = land.transform((w, h), Image.Transform.AFFINE, (
        scale * land.width / 37, 0, ox, 0, scale * land.height / (mercator(49) - mercator(18)), oy,
    ), resample=Image.Resampling.BILINEAR, fillcolor=249)
    pen = ImageDraw.Draw(image)
    for key, shade in (("forests", 198), ("zones", 158)):
        for feature in data[key]:
            geom = feature["geometry"]
            polygons = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
            for polygon in polygons:
                for ring in polygon:
                    points = [((lon - left) / scale, (top - mercator(lat)) / scale) for lon, lat in ring]
                    if len(points) >= 3:
                        pen.line(points, fill=shade, width=1)
    image.save(path, format="JPEG", quality=89, optimize=True)
    return [[latitude(bottom), left], [latitude(top), right]]


def write_maps(root, output, db, parks, land):
    zones = {r[0] for r in db.execute("SELECT zone_code FROM zone_codes")}
    for park in parks:
        source = (root / park["source_folder"] / "map_data.js").resolve()
        if not source.is_relative_to(root):
            raise ValueError("Park map lies outside the data source")
        raw = source.read_text(encoding="utf-8")
        doc = json.loads(raw[raw.index("{"):raw.rindex("}") + 1])
        local_forests = {tuple(row) for row in db.execute(
            "SELECT f.rinban_id,f.main_no,f.branch_no,f.office_short,p.relation "
            "FROM park_forest p JOIN forest_compartments f USING(rinban_id) WHERE p.park_id=?",
            (park["park_id"],))}
        data = {"bounds": doc["bounds"], "zones": [], "forests": []}
        if len(data["bounds"]) != 4 or not all(math.isfinite(i) for i in data["bounds"]):
            raise ValueError("Invalid map bounds")
        for key in ("zones", "forests"):
            for feature in doc[key]:
                props = feature["properties"]
                if key == "zones":
                    props = {"z": props["z"]}
                    if props["z"] not in zones:
                        raise ValueError("Unknown zone code")
                else:
                    props = {field: props[field] for field in ("i", "m", "b", "o", "r")}
                    if tuple(props.values()) not in local_forests:
                        raise ValueError(f"Unexpected forest feature in {park['park_id']}")
                geom = feature["geometry"]
                if geom["type"] not in ("Polygon", "MultiPolygon"):
                    raise ValueError("Expected polygon geometry")
                data[key].append({"type": "Feature", "properties": props, "geometry": {
                    "type": geom["type"], "coordinates": geom["coordinates"]}})
        directory = output / park["folder"]
        directory.mkdir(parents=True)
        background = draw_overview(data, land, directory / "overview.jpg")
        publisher = db.execute("SELECT publisher FROM sources WHERE source_id=?",
                               (park["zone_source"],)).fetchone()[0]
        data["overviewCredit"] = f"概略図　区域：{publisher}、林班：{FOREST_CREDIT}、陸域：Natural Earth"
        config = json.dumps({"basemap": background}, separators=(",", ":"))
        (directory / "map.html").write_text(
            f'<!doctype html><meta charset="utf-8"><script>window.parkConfig={config};</script>\n',
            encoding="utf-8")
        packed = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        (directory / "map_data.js").write_text(f"window.parkMapData={packed};\n", encoding="utf-8")


def write_sources(output, db, parks):
    records = list(db.execute("SELECT source_id,publisher,title,source_url,vintage,note FROM sources "
                              "ORDER BY fid"))
    with (output / "全国共通/sources.csv").open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(records[0].keys())
        writer.writerows(records)
    credits = ["# PermitKit 公園データ", "",
               f"PermitKit の「データフォルダを選択」で、このフォルダを選びます。国立公園{len(parks)}か所を収録しています。",
               "", "## 地図と出典", "",
               "地種区分と林班の判定には、全国共通の GeoPackage に保存したポリゴンを使用します。"
               "地図表示には簡略化した図形を使用します。申請前に、管轄の環境省地方環境事務所で現行の区域と規制を確認してください。",
               "", "公園区域は環境省生物多様性センターを原典とする公開レイヤーから抽出しました。"
               "本データパックは非営利目的で無償配布しています。出典ごとの条件と基準日は下記の原典を参照してください。"
               "[ArcGIS Online 利用条件](https://doc.esri.com/en/arcgis-online/latest/reference/terms-of-use.html)・"
               "[各アイテムの利用条件について](https://doc.arcgis.com/ja/arcgis-online/reference/access-use-constraints.htm)",
               "", "国土数値情報（国有林野）を加工し、公園に交差する林班と周囲1 km以内の林班を抽出しています。"
               "座標は WGS 84 に変換しています。出典は国土交通省、原典は林野庁です。"
               "[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja)",
               "", "公園別の概略図は、区域線と林班界を陸域に重ねて作成しました。"
               f"陸域の出典は [Natural Earth 1:10m Land v5.1.1]({LAND_URL})（パブリックドメイン）です。",
               "より詳しい地形は、アプリがオンラインで取得または利用者が事前保存した"
               "[地理院タイル（標準地図）](https://maps.gsi.go.jp/development/ichiran.html#std)を使用します。",
               "", "## データ別の原典", ""]
    for row in records:
        credits.append(f"- {row['publisher']}「[{row['title']}]({row['source_url']})」　{row['vintage']}")
        if row["source_id"] == "np_2018":
            credits.append("  北海道以外の28公園に使用しています。配信元の条件により無償で利用できます。"
                           "コンテンツは予告なく変更・移転・削除される場合があります。"
                           "配信元はデータの利用によって生じた損害の責任を負いません。")
    (output / "データの使い方.md").write_text("\n".join(credits) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=Path, help="Directory containing 全国共通 and the national park maps")
    parser.add_argument("--output", type=Path, default=PROJECT / "dist/PermitKit-ParkData.zip")
    parser.add_argument("--zones", choices=("all-national", "2018", "hokkaido"), default="all-national",
                        help="Choose the source layers included in this pack")
    args = parser.parse_args()
    selected = {"all-national": ("np_2018", "np_hokkaido"), "2018": ("np_2018",),
                "hokkaido": ("np_hokkaido",)}[args.zones]
    source_root = args.workspace.resolve()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as stage:
        root = Path(stage) / "PermitKit-ParkData"
        (root / DATABASE.parent).mkdir(parents=True)
        db, parks = build_database(source_root / DATABASE, root / DATABASE, selected)
        try:
            with Image.open(PROJECT / "app/ui/fern-map-land.png") as land:
                write_maps(source_root, root, db, parks, land)
            write_sources(root, db, parks)
            print(f"{len(parks)} parks, " + ", ".join(
                f"{db.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]} {table}"
                for table in LAYERS))
        finally:
            db.close()
        package = Path(stage) / "pack.zip"
        with ZipFile(package, "w") as archive:
            for path in sorted(p for p in root.rglob("*") if p.is_file()):
                info = ZipInfo(path.relative_to(root.parent).as_posix(), (1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.compress_type = ZIP_DEFLATED
                info.external_attr = 0o100644 << 16
                with path.open("rb") as src, archive.open(info, "w") as dst:
                    shutil.copyfileobj(src, dst)
        package.replace(args.output)
    print(f"{args.output.name}: {args.output.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
