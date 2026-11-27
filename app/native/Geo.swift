import CoreGraphics
import Foundation
import ImageIO
import SQLite3
import UniformTypeIdentifiers

typealias Object = [String: Any]
struct Failure: LocalizedError {
  let message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}
let fm = FileManager.default
func jsonData(_ value: Any) throws -> Data {
  try JSONSerialization.data(
    withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
}
func dict(_ data: Data) throws -> Object {
  guard let value = try JSONSerialization.jsonObject(with: data) as? Object else {
    throw Failure("データの形式を読み取れません。")
  }
  return value
}

final class ParkData {
  let root: URL
  private var db: OpaquePointer?
  init(_ root: URL) throws {
    self.root = root.standardizedFileURL
    let file = root.appendingPathComponent("全国共通/parks_and_forests.gpkg")
    guard
      sqlite3_open_v2(file.path, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_FULLMUTEX, nil)
        == SQLITE_OK
    else {
      if db != nil {
        sqlite3_close(db)
        db = nil
      }
      throw Failure("「全国共通」が入っている公園データのフォルダを選んでください。")
    }
    _ = try rows("SELECT park_id FROM parks LIMIT 1")
  }
  deinit { sqlite3_close(db) }

  func rows(_ sql: String, _ args: [Any] = []) throws -> [Object] {
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else {
      throw Failure("データベースの項目を読み取れません。")
    }
    defer { sqlite3_finalize(statement) }
    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    for (i, value) in args.enumerated() {
      if let n = value as? Double {
        sqlite3_bind_double(statement, Int32(i + 1), n)
      } else {
        sqlite3_bind_text(statement, Int32(i + 1), String(describing: value), -1, transient)
      }
    }
    var result: [Object] = []
    while true {
      let code = sqlite3_step(statement)
      if code == SQLITE_DONE { return result }
      guard code == SQLITE_ROW else { throw Failure("公園データの読み取りに失敗しました。") }
      var row: Object = [:]
      for j in 0..<sqlite3_column_count(statement) {
        let key = String(cString: sqlite3_column_name(statement, j))
        switch sqlite3_column_type(statement, j) {
        case SQLITE_BLOB:
          if let ptr = sqlite3_column_blob(statement, j) {
            row[key] = Data(bytes: ptr, count: Int(sqlite3_column_bytes(statement, j)))
          }
        case SQLITE_INTEGER: row[key] = sqlite3_column_int64(statement, j)
        case SQLITE_FLOAT: row[key] = sqlite3_column_double(statement, j)
        case SQLITE_TEXT: row[key] = String(cString: sqlite3_column_text(statement, j))
        default: row[key] = ""
        }
      }
      result.append(row)
    }
  }

  func catalog() throws -> Object {
    let parks = try rows(
      "SELECT park_id,park_name,park_type,min_lon,min_lat,max_lon,max_lat,zone_vintage,official_url FROM parks ORDER BY park_id"
    )
    let offices = try rows(
      "SELECT DISTINCT o.*,p.park_id,p.role,p.jurisdiction FROM offices o JOIN park_office p USING(office_id) WHERE p.role IN ('park_permits','forest_entry','forest_regional') ORDER BY o.office_name"
    )
    let rare = try rows(
      "SELECT name_ja,aliases_ja,scientific_name,qualifier FROM domestic_rare_species WHERE kingdom='植物界'"
    )
    return ["parks": parks, "offices": offices, "rare": rare]
  }
  func species(_ park: String) throws -> Object {
    [
      "rows": try rows(
        "SELECT name_ja,aliases_ja,scientific_name,family,listed_scope,qualifier,taxon_unit FROM designations WHERE rule='special_plant' AND park_id=? ORDER BY name_ja",
        [park]),
      "coverage": try rows(
        "SELECT status,note FROM coverage WHERE park_id=? AND rule='special_plant'", [park]
      ).first ?? [:],
    ]
  }
  func map(_ park: String) throws -> Object {
    guard
      let folder = try rows("SELECT folder FROM parks WHERE park_id=?", [park]).first?["folder"]
        as? String
    else { throw Failure("対象公園を選んでください。") }
    let base = root.appendingPathComponent(folder).standardizedFileURL
    guard base.path.hasPrefix(root.path + "/") else { throw Failure("地図の保存場所を確認してください。") }
    let raw = try String(contentsOf: base.appendingPathComponent("map_data.js"), encoding: .utf8)
    guard let a = raw.firstIndex(of: "{"), let b = raw.lastIndex(of: "}") else {
      throw Failure("地図データを読み取れません。")
    }
    var map = try dict(Data(raw[a...b].utf8))
    let html = try String(contentsOf: base.appendingPathComponent("map.html"), encoding: .utf8)
    if let a = html.range(of: "window.parkConfig="),
      let b = html[a.upperBound...].firstIndex(of: "<")
    {
      let config = String(html[a.upperBound..<b]).trimmingCharacters(
        in: CharacterSet(charactersIn: " ;\n\r"))
      map["basemap"] = try dict(Data(config.utf8))["basemap"]
    }
    let url = base.appendingPathComponent("overview.jpg")
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
      let canvas = CGContext(
        data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
    else { throw Failure("背景地図を読み取れません。") }
    canvas.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    let bytes = NSMutableData()
    guard let gray = canvas.makeImage(),
      let output = CGImageDestinationCreateWithData(
        bytes, UTType.jpeg.identifier as CFString, 1, nil)
    else { throw Failure("背景地図を準備できません。") }
    CGImageDestinationAddImage(
      output, gray, [kCGImageDestinationLossyCompressionQuality: 0.93] as CFDictionary)
    guard CGImageDestinationFinalize(output) else { throw Failure("背景地図を表示できません。") }
    map["image"] = "data:image/jpeg;base64," + (bytes as Data).base64EncodedString()
    return map
  }

  func nearbyFernMeshes(_ request: Object) throws -> [String] {
    guard let codes = request["cells"] as? [String] else {
      throw Failure("標本記録のメッシュを読み取れません。")
    }
    var search = try FernMeshSearch(codes: codes, radiusKm: request["radiusKm"] as? Double ?? 100)
    if let points = request["points"] as? [[Double]] {
      guard points.count >= 3, points.allSatisfy({
        $0.count == 2 && $0[0].isFinite && abs($0[0]) <= 180 && $0[1].isFinite && abs($0[1]) < 90
      }) else { throw Failure("調査範囲を地図に描いてください。") }
      let path = CGMutablePath()
      path.addLines(between: points.map { CGPoint(x: $0[0], y: $0[1]) })
      path.closeSubpath()
      search.include(path)
    } else if let park = request["park"] as? String {
      let zones = try rows("SELECT geom FROM park_zones WHERE park_id=? ORDER BY length(geom) DESC", [park])
      guard !zones.isEmpty else { throw Failure("公園の区域を読み取れません。") }
      for zone in zones {
        guard !search.remaining.isEmpty else { break }
        guard let data = zone["geom"] as? Data else { throw Failure("公園の区域を読み取れません。") }
        var reader = try GPKGReader(data)
        let path = CGMutablePath()
        try reader.readGeometry(into: path) { CGPoint(x: $0[0], y: $0[1]) }
        search.include(path)
      }
    } else {
      throw Failure("調査地点または国立公園を選んでください。")
    }
    return search.found.sorted()
  }

  func classify(_ points: [[Double]]) throws -> Object {
    guard points.count >= 3,
      points.allSatisfy({
        $0.count == 2 && $0[0].isFinite && abs($0[0]) <= 180 && $0[1].isFinite && abs($0[1]) < 90
      })
    else { throw Failure("地図に3つ以上の異なるピンを置いてください。") }
    let x = points.map { $0[0] }
    let y = points.map { $0[1] }
    let bounds: [Any] = [x.max()!, x.min()!, y.max()!, y.min()!]
    // Work in local metre-scale coordinates to retain precision for small survey plots.
    let sx = 111320 * cos(y[0] * .pi / 180)
    func project(_ p: [Double]) -> CGPoint {
      CGPoint(x: (p[0] - x[0]) * sx, y: (p[1] - y[0]) * 110574)
    }
    let site = CGMutablePath()
    site.addLines(between: points.map(project))
    site.closeSubpath()
    guard abs(signedArea(site)) > 0.001 else { throw Failure("面積のある範囲を描いてください。") }
    var result: Object = [:]
    for (layer, columns, key) in [
      ("park_zones", "g.park_id,g.zone_code,g.zone_name", "zones"),
      (
        "forest_compartments",
        "g.rinban_id,g.main_no,g.branch_no,g.bureau_code,g.office_code,g.office_short", "forests"
      ),
    ] {
      let sql =
        "SELECT g.geom,\(columns) FROM rtree_\(layer)_geom r JOIN \(layer) g ON g.fid=r.id WHERE r.minx<=? AND r.maxx>=? AND r.miny<=? AND r.maxy>=?"
      var hits: [Object] = []
      var seen = Set<String>()
      for var row in try rows(sql, bounds) {
        guard let data = row.removeValue(forKey: "geom") as? Data else { continue }
        var reader = try GPKGReader(data)
        let path = CGMutablePath()
        try reader.readGeometry(into: path, project: project)
        let common = site.intersection(path, using: .evenOdd)
        guard !common.isEmpty && abs(signedArea(common)) > 0.001 else { continue }
        let id = row["rinban_id"] as? String ?? "\(row["park_id"] ?? "")/\(row["zone_code"] ?? "")"
        if seen.insert(id).inserted { hits.append(row) }
      }
      result[key] = hits
    }
    return result
  }
}

private func signedArea(_ path: CGPath) -> Double {
  var area = 0.0
  var start = CGPoint.zero
  var last = CGPoint.zero
  func edge(_ next: CGPoint) {
    area += last.x * next.y - next.x * last.y
    last = next
  }
  path.applyWithBlock { ptr in
    let e = ptr.pointee
    switch e.type {
    case .moveToPoint:
      start = e.points[0]
      last = start
    case .addLineToPoint: edge(e.points[0])
    case .closeSubpath: edge(start)
    default: break
    }
  }
  return area / 2
}

private struct GPKGReader {
  let data: Data
  var pos: Int
  init(_ data: Data) throws {
    guard data.count >= 8, data[0] == 71, data[1] == 80 else { throw Failure("林班・区域図形の形式が不正です。") }
    let sizes = [0, 32, 48, 48, 64]
    let envelope = Int((data[3] >> 1) & 7)
    guard envelope < sizes.count else { throw Failure("区域図形の範囲を読み取れません。") }
    self.data = data
    pos = 8 + sizes[envelope]
  }
  mutating func uint<T: FixedWidthInteger>(_ type: T.Type, little: Bool) throws -> T {
    guard pos + MemoryLayout<T>.size <= data.count else { throw Failure("地図データが途中で途切れています。") }
    let n = data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: pos, as: T.self) }
    pos += MemoryLayout<T>.size
    return little ? T(littleEndian: n) : T(bigEndian: n)
  }
  mutating func readGeometry(into path: CGMutablePath, project: ([Double]) -> CGPoint) throws {
    let little = try uint(UInt8.self, little: true) == 1
    let t = Int(try uint(UInt32.self, little: little))
    let kind = t % 1000
    let count = Int(try uint(UInt32.self, little: little))
    guard count <= data.count / 4 else { throw Failure("区域図形の件数が不正です。") }
    if kind == 6 {
      for _ in 0..<count { try readGeometry(into: path, project: project) }
    } else if kind == 3 {
      let dimensions = t / 1000 == 3 ? 4 : (t / 1000 > 0 ? 3 : 2)
      for _ in 0..<count {
        let n = Int(try uint(UInt32.self, little: little))
        for i in 0..<n {
          let x = Double(bitPattern: try uint(UInt64.self, little: little))
          let y = Double(bitPattern: try uint(UInt64.self, little: little))
          pos += (dimensions - 2) * 8
          let pt = project([x, y])
          if i == 0 { path.move(to: pt) } else { path.addLine(to: pt) }
        }
        path.closeSubpath()
      }
    } else {
      throw Failure("未対応の区域図形です。")
    }
  }
}
