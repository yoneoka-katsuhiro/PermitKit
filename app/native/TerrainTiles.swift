import Foundation
import ImageIO
import UniformTypeIdentifiers

struct TerrainRange: Sendable {
  let zoom: Int
  let minX, maxX, minY, maxY: Int

  init(_ value: [String: Int]) throws {
    guard let z = value["z"], (9...18).contains(z),
      let left = value["minX"], let right = value["maxX"],
      let top = value["minY"], let bottom = value["maxY"],
      left >= 0, left <= right, right < 1 << z,
      top >= 0, top <= bottom, bottom < 1 << z
    else { throw Failure("保存する地図の範囲・縮尺を確認してください。") }
    zoom = z
    (minX, maxX, minY, maxY) = (left, right, top, bottom)
  }

  // Count the union without expanding it into individual tiles. Screen and print
  // rectangles at the same zoom can overlap or include one another.
  static func unionCount(_ ranges: [Self]) -> Int {
    var count = 0
    for rects in Dictionary(grouping: ranges, by: { $0.zoom }).values {
      let edges = Set(rects.flatMap { [$0.minX, $0.maxX + 1] }).sorted()
      for (left, right) in zip(edges, edges.dropFirst()) {
        let active = rects.filter { $0.minX <= left && $0.maxX >= left }
          .sorted { $0.minY < $1.minY }
        var nextY = 0
        for rect in active {
          let first = max(nextY, rect.minY)
          let end = rect.maxY + 1
          if end > first {
            count += (end - first) * (right - left)
            nextY = end
          }
        }
      }
    }
    return count
  }
}

struct TerrainPlan: Sendable {
  static let limit = 4096
  let total: Int
  let saved: Int
  let missing: [[Int]]

  var response: Object {
    ["total": total, "saved": saved, "limit": Self.limit, "estimatedBytes": (total - saved) * 24576,
     "missing": missing]
  }
}

/// GSI Standard Map XYZ tiles shared by the editor and the printed maps.
actor TerrainTiles {
  struct Tile: Sendable {
    let png: Data
    let stored: Bool
    let sourceZoom: Int
    var durable = false
  }

  private struct Unavailable: LocalizedError {
    var errorDescription: String? { "国土地理院ではこの範囲・縮尺の標準地図を配信していません。" }
  }
  private let directory: URL
  private let offlineDirectory: URL
  private let session: URLSession
  private let networkEnabled: Bool
  private let maxAge: TimeInterval = 7 * 24 * 60 * 60
  private let capacity = 128 * 1024 * 1024
  private var pending: [String: Task<Tile, Error>] = [:]
  private var writesUntilTrim = 0

  init(
    directory: URL, offlineDirectory: URL, networkEnabled: Bool = true,
    configuration: URLSessionConfiguration = .ephemeral
  ) {
    self.directory = directory
    self.offlineDirectory = offlineDirectory
    self.networkEnabled = networkEnabled
    configuration.timeoutIntervalForRequest = 8
    configuration.timeoutIntervalForResource = 12
    configuration.httpMaximumConnectionsPerHost = 6
    configuration.httpShouldSetCookies = false
    configuration.urlCache = nil
    session = URLSession(configuration: configuration)
  }

  static func applicationStore() -> TerrainTiles {
    #if PARKMIT_QA
      let env = ProcessInfo.processInfo.environment
      let root = URL(
        fileURLWithPath: env["PARKMIT_TEST_HOME"] ?? FileManager.default.temporaryDirectory.path)
      return TerrainTiles(
        directory: root.appendingPathComponent("TerrainTiles"),
        offlineDirectory: root.appendingPathComponent("OfflineMaps/GSI-standard"),
        networkEnabled: env["PARKMIT_TEST_LIVE_GSI"] == "1")
    #else
      let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      return TerrainTiles(
        directory: base.appendingPathComponent("Parkmit/GSI-standard"),
        offlineDirectory: support.appendingPathComponent("Parkmit/OfflineMaps/GSI-standard"),
        networkEnabled: !(CommandLine.arguments.contains("--mcp")
          && ProcessInfo.processInfo.environment["PERMITKIT_OFFLINE"] == "1"))
    #endif
  }

  private func checkCoordinates(zoom: Int, x: Int, y: Int) throws {
    guard (5...18).contains(zoom), (0..<(1 << zoom)).contains(x), (0..<(1 << zoom)).contains(y)
    else { throw Failure("地理院タイルの座標が範囲外です。") }
  }

  private func offlineFile(zoom: Int, x: Int, y: Int) -> URL {
    offlineDirectory.appendingPathComponent("\(zoom)/\(x)/\(y).png")
  }

  private func readTile(_ file: URL) -> Data? {
    guard let data = try? Data(contentsOf: file), validTile(data) else { return nil }
    return data
  }

  func get(zoom: Int, x: Int, y: Int, savedOnly: Bool = false, allowParent: Bool = false) async throws -> Tile {
    try checkCoordinates(zoom: zoom, x: x, y: y)
    let minimum = savedOnly && allowParent ? min(zoom, 9) : zoom
    for level in stride(from: zoom, through: minimum, by: -1) {
      let delta = zoom - level
      if let bytes = readTile(offlineFile(zoom: level, x: x >> delta, y: y >> delta)) {
        return Tile(png: bytes, stored: true, sourceZoom: level, durable: true)
      }
    }
    if savedOnly { throw Failure("この範囲・縮尺の地図はオフライン用に保存されていません。") }
    let key = "\(zoom)-\(x)-\(y)"
    if let task = pending[key] { return try await task.value }
    let task = Task { try await self.load(zoom: zoom, x: x, y: y, key: key) }
    pending[key] = task
    defer { pending.removeValue(forKey: key) }
    return try await task.value
  }

  private func load(zoom: Int, x: Int, y: Int, key: String) async throws -> Tile {
    let file = directory.appendingPathComponent(key + ".png")
    let date = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?
      .contentModificationDate
    let existing = readTile(file)
    if let bytes = existing,
      !networkEnabled || (date.map { Date().timeIntervalSince($0) < maxAge } ?? false)
    {
      return Tile(png: bytes, stored: true, sourceZoom: zoom)
    }
    guard networkEnabled else { throw Failure("この範囲の標準地図はまだ端末に保存されていません。") }
    let url = URL(string: "https://cyberjapandata.gsi.go.jp/xyz/std/\(zoom)/\(x)/\(y).png")!
    let bytes: Data
    let response: URLResponse
    do {
      (bytes, response) = try await session.data(from: url)
    } catch {
      if let existing { return Tile(png: existing, stored: true, sourceZoom: zoom) }
      throw Failure("国土地理院の標準地図に接続できませんでした。")
    }
    guard let http = response as? HTTPURLResponse else { throw Failure("標準地図の応答を確認できません。") }
    if http.statusCode >= 500, let existing { return Tile(png: existing, stored: true, sourceZoom: zoom) }
    if http.statusCode == 404 || http.statusCode == 410 {
      throw Unavailable()
    }
    if http.statusCode == 429 { throw Failure("国土地理院のサーバーが混み合っています。時間をおいて続けてください。") }
    guard http.statusCode == 200, validTile(bytes) else { throw Failure("この範囲の標準地図を取得できませんでした。") }
    // A full or read-only cache must not prevent a successful network tile from being displayed.
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      try bytes.write(to: file, options: .atomic)
      if writesUntilTrim == 0 {
        trimCache()
        writesUntilTrim = 31
      } else {
        writesUntilTrim -= 1
      }
    } catch {}
    return Tile(png: bytes, stored: false, sourceZoom: zoom)
  }

  /// Nil identifies a source coverage gap. Network and disk errors are retryable failures.
  func saveOffline(zoom: Int, x: Int, y: Int) async throws -> Int? {
    try checkCoordinates(zoom: zoom, x: x, y: y)
    let target = offlineFile(zoom: zoom, x: x, y: y)
    if let saved = readTile(target) { return saved.count }
    let cache = directory.appendingPathComponent("\(zoom)-\(x)-\(y).png")
    let data: Data
    if let existing = readTile(cache) {
      data = existing
    } else {
      do {
        data = try await get(zoom: zoom, x: x, y: y).png
      } catch is Unavailable {
        return nil
      }
    }
    do {
      try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
      try data.write(to: target, options: .atomic)
    } catch {
      throw Failure("地図をこのMacに保存できません。空き容量と保存先を確認してください。\n" + error.localizedDescription)
    }
    return data.count
  }

  func offlinePlan(ranges: [TerrainRange]) -> TerrainPlan {
    let total = TerrainRange.unionCount(ranges)
    // A large park at Z18 can span millions of tiles. Count before enumerating.
    guard total <= TerrainPlan.limit else {
      return TerrainPlan(total: total, saved: 0, missing: [])
    }
    var inspected = Set<Int64>(), missing = [[Int]]()
    for range in ranges.sorted(by: { $0.zoom < $1.zoom }) {
      for x in range.minX...range.maxX {
        for y in range.minY...range.maxY {
          let key = (Int64(range.zoom) << 36) | (Int64(x) << 18) | Int64(y)
          guard inspected.insert(key).inserted else { continue }
          if readTile(offlineFile(zoom: range.zoom, x: x, y: y)) == nil {
            missing.append([range.zoom, x, y])
          }
        }
      }
    }
    return TerrainPlan(total: total, saved: total - missing.count, missing: missing)
  }

  private func validTile(_ data: Data) -> Bool {
    guard data.count < 1_048_576, data.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]),
      data.suffix(12).elementsEqual([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]),
      let src = CGImageSourceCreateWithData(data as CFData, nil),
      let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]
    else { return false }
    return props[kCGImagePropertyPixelWidth] as? Int == 256
      && props[kCGImagePropertyPixelHeight] as? Int == 256
  }

  private func trimCache() {
    let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey]
    let files =
      (try? FileManager.default.contentsOfDirectory(
        at: directory, includingPropertiesForKeys: Array(keys), options: [.skipsHiddenFiles])) ?? []
    let sizes = files.filter { $0.pathExtension == "png" }.compactMap { url -> (URL, Int, Date)? in
      guard let info = try? url.resourceValues(forKeys: keys) else { return nil }
      return (url, info.fileSize ?? 0, info.contentModificationDate ?? .distantPast)
    }
    var total = sizes.reduce(0) { $0 + $1.1 }
    guard total > capacity else { return }
    for (url, size, _) in sizes.sorted(by: { $0.2 < $1.2 }) {
      if total < capacity * 9 / 10 { break }
      if (try? FileManager.default.removeItem(at: url)) != nil { total -= size }
    }
  }
}
