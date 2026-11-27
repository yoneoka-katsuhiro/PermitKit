import CoreGraphics
import Foundation
import simd

// Secondary Japanese standard grid, 5 minutes of latitude by 7.5 minutes of longitude.
// Keep the whole rectangle, including its corners: many herbarium records are only known to this cell.
final class FernMesh {
  let code: String
  let rect: CGRect

  init(_ code: String) throws {
    guard code.utf8.count == 6, code.utf8.allSatisfy({ (48...57).contains($0) }),
      let n = Int(code), n % 10 < 8, n / 10 % 10 < 8
    else { throw Failure("標本記録のメッシュ番号を読み取れません。") }
    self.code = code
    let south = Double(n / 10000 * 8 + n / 10 % 10) / 12
    let west = 100 + Double(n / 100 % 100 * 8 + n % 10) / 8
    self.rect = CGRect(x: west, y: south, width: 1.0 / 8, height: 1.0 / 12)
  }

  fileprivate lazy var center = earthPoint(CGPoint(x: rect.midX, y: rect.midY))
  fileprivate lazy var edges: [EarthEdge] = {
    let corners = [
      CGPoint(x: rect.minX, y: rect.minY), CGPoint(x: rect.maxX, y: rect.minY),
      CGPoint(x: rect.maxX, y: rect.maxY), CGPoint(x: rect.minX, y: rect.maxY),
    ]
    var edges: [EarthEdge] = []
    for i in corners.indices {
      let a = corners[i]
      var previous = earthPoint(a)
      subdivide(a, corners[(i + 1) % 4]) { next in
        edges.append(EarthEdge(previous, next))
        previous = next
      }
    }
    return edges
  }()
}

private typealias Vector = SIMD3<Double>

private func earthPoint(_ coord: CGPoint) -> Vector {
  // WGS84 ellipsoid in Earth-centred Earth-fixed coordinates at sea level (metres).
  let e2 = 0.0066943799901413165
  let lat = Double(coord.y) * .pi / 180
  let lon = Double(coord.x) * .pi / 180
  let sinLat = sin(lat)
  let n = 6_378_137 / sqrt(1 - e2 * sinLat * sinLat)
  let radial = n * cos(lat)
  return Vector(radial * cos(lon), radial * sin(lon), n * (1 - e2) * sinLat)
}

// GeoPackage edges are linear in EPSG:4326; the horizontal edges of a mesh are parallels.
// Approximate these curves with short 3D chords (<1.2 km). This also handles long user-drawn sides.
private func subdivide(_ a: CGPoint, _ b: CGPoint, append: (Vector) -> Void) {
  guard a != b else { return }
  let dx = b.x - a.x
  let dy = b.y - a.y
  let n = max(1, Int(ceil(hypot(dx, dy) * 100)))
  for i in 1...n {
    let t = Double(i) / Double(n)
    append(earthPoint(CGPoint(x: a.x + dx * t, y: a.y + dy * t)))
  }
}

private struct EarthEdge {
  let a: Vector
  let v: Vector
  let length2: Double

  init(_ a: Vector, _ b: Vector) {
    self.a = a
    v = b - a
    length2 = simd_length_squared(v)
  }

  func distance2(to point: Vector) -> Double {
    let d = point - a
    let t = length2 > 0 ? min(1, max(0, simd_dot(d, v) / length2)) : 0
    return simd_length_squared(d - t * v)
  }

  func distance2(to other: EarthEdge) -> Double {
    // The closest pair is either internal to both segments, or includes an endpoint.
    let normal = simd_cross(v, other.v)
    let divisor = simd_length_squared(normal)
    if divisor > 1e-20 {
      let d = other.a - a
      let t = simd_dot(simd_cross(d, other.v), normal) / divisor
      let u = simd_dot(simd_cross(d, v), normal) / divisor
      if (0...1).contains(t), (0...1).contains(u) {
        let height = simd_dot(d, normal)
        return height * height / divisor
      }
    }
    return min(
      distance2(to: other.a), distance2(to: other.a + other.v),
      other.distance2(to: a), other.distance2(to: a + v))
  }
}

private struct EdgeGroup {
  let edges: [EarthEdge]
  let anchor: Vector
  let reach: Double

  init(_ edges: [EarthEdge]) {
    self.edges = edges
    self.anchor = edges[0].a
    let start = edges[0].a
    // Edges are consecutive; the enclosing sphere also contains the segments between vertices.
    self.reach = sqrt(edges.reduce(0) { max($0, simd_length_squared($1.a + $1.v - start)) })
  }
}

private func edgeGroups(_ path: CGPath) -> [EdgeGroup] {
  var groups: [EdgeGroup] = []
  var edges: [EarthEdge] = []
  var first = CGPoint.zero
  var last = CGPoint.zero
  var previous = Vector.zero
  func flush() {
    if !edges.isEmpty {
      groups.append(EdgeGroup(edges))
      edges.removeAll(keepingCapacity: true)
    }
  }
  func line(_ next: CGPoint) {
    subdivide(last, next) { point in
      edges.append(EarthEdge(previous, point))
      previous = point
      if edges.count == 48 { flush() }
    }
    last = next
  }
  path.applyWithBlock { element in
    let command = element.pointee
    switch command.type {
    case .moveToPoint:
      flush()
      first = command.points[0]
      last = first
      previous = earthPoint(first)
    case .addLineToPoint: line(command.points[0])
    case .closeSubpath: line(first)
    default: break
    }
  }
  flush()
  return groups
}

struct FernMeshSearch {
  private(set) var remaining: [FernMesh]
  private(set) var found: [String] = []
  private let metres: Double
  private let chord: Double

  init(codes: [String], radiusKm: Double) throws {
    guard radiusKm.isFinite, (0...500).contains(radiusKm) else {
      throw Failure("距離は0〜500 kmで指定してください。")
    }
    remaining = try Set(codes).sorted().map(FernMesh.init)
    metres = radiusKm * 1000
    // Convert an arc length to the chord threshold. At 100 km the ellipsoid's local curvature
    // changes this correction by <0.02 m. The grid itself represents an area about 10 km wide.
    let radius = 6371008.8
    chord = 2 * radius * sin(metres / (2 * radius))
  }

  mutating func include(_ path: CGPath) {
    let bounds = path.boundingBoxOfPath
    guard !bounds.isNull else { return }
    // Conservative rejection bounds. 110 km is smaller than one meridian degree anywhere in Japan.
    let latPad = metres / 110000 + 1e-7
    let extreme = min(89.99, max(abs(bounds.minY), abs(bounds.maxY)) + latPad)
    let lonPad = latPad / cos(extreme * .pi / 180)
    let searchBox = bounds.insetBy(dx: -lonPad, dy: -latPad)
    guard remaining.contains(where: { searchBox.intersects($0.rect) }) else { return }
    let groups = edgeGroups(path)
    let limit2 = chord * chord
    var unmatched: [FernMesh] = []
    unmatched.reserveCapacity(remaining.count)
    for cell in remaining {
      guard searchBox.intersects(cell.rect) else {
        unmatched.append(cell)
        continue
      }
      // The mesh may lie far inside a large polygon. Even-odd handles holes and all islands.
      let center2D = CGPoint(x: cell.rect.midX, y: cell.rect.midY)
      let inside = bounds.contains(center2D) && path.contains(center2D, using: .evenOdd)
      let overlaps =
        !inside && metres < 12000 && bounds.intersects(cell.rect)
        && path.intersects(CGPath(rect: cell.rect, transform: nil), using: .evenOdd)
      if inside || overlaps || touchesBoundary(cell, groups, chord, limit2) {
        found.append(cell.code)
      } else {
        unmatched.append(cell)
      }
    }
    remaining = unmatched
  }

  private func touchesBoundary(
    _ cell: FernMesh, _ groups: [EdgeGroup], _ chord: Double, _ limit2: Double
  ) -> Bool {
    // 12 km bounds the distance of every point in a secondary mesh from its centre.
    let outer = chord + 12000
    let outer2 = outer * outer
    for group in groups {
      let maxDistance = outer + group.reach
      if simd_distance_squared(group.anchor, cell.center) > maxDistance * maxDistance { continue }
      for edge in group.edges {
        let centerDistance = edge.distance2(to: cell.center)
        if centerDistance <= limit2 { return true }
        if centerDistance <= outer2
          && cell.edges.contains(where: { edge.distance2(to: $0) <= limit2 })
        {
          return true
        }
      }
    }
    return false
  }
}
