import CryptoKit
import Foundation

enum FernDistribution {
  static func read(resources: URL, support: URL) throws -> Object? {
    let locations = [
      resources.appendingPathComponent("templates/fern-distribution.json"),
      support.appendingPathComponent("fern-distribution-v1.json"),
    ]
    for url in locations where fm.fileExists(atPath: url.path) {
      let content = try dict(Data(contentsOf: url))
      guard content["version"] as? Int == 1, content["taxa"] is [String: Any]
      else { throw Failure("シダ植物の分布資料を読み取れません。") }
      return content
    }
    return nil
  }

  static func importCSV(_ file: URL, resources: URL, support: URL) throws -> Object {
    let crosswalk = try dict(
      Data(contentsOf: resources.appendingPathComponent("templates/fern-crosswalk.json")))
    guard let names = crosswalk["taxa"] as? [String: String], !names.isEmpty,
      var source = crosswalk["source"] as? Object
    else { throw Failure("旧版の分類と現在の種リストの対応表を読み取れません。") }
    let data = try Data(contentsOf: file, options: .mappedIfSafe)
    let verified = isPublishedFile(data)
    let bytes =
      data.starts(with: [0xef, 0xbb, 0xbf]) ? data.dropFirst(3) : data[data.startIndex...]
    var index = [String: Set<Int>]()
    var columns: (id: Int, mesh: Int, count: Int)?
    var inputRows = 0
    var matchedRows = 0
    try readCSV(bytes) { fields, row in
      guard !fields.allSatisfy({ $0.trimmingCharacters(in: .whitespaces).isEmpty }) else { return }
      guard let header = columns else {
        let keys = fields.map { $0.lowercased().filter { $0.isLetter || $0.isNumber } }
        guard let id = keys.firstIndex(of: "taxonid"),
          let mesh = keys.firstIndex(of: "secondarygridcode"),
          keys.contains("taxonname"), keys.filter({ $0 == "taxonid" }).count == 1,
          keys.filter({ $0 == "secondarygridcode" }).count == 1
        else { throw Failure("ESM2.csvの見出しを確認できません。Dryadで公開されている標本リストを選んでください。") }
        columns = (id, mesh, fields.count)
        return
      }
      guard fields.count == header.count else {
        throw Failure("標本リストの第\(row)行で列数が一致しません。ESM2.csvを確認してください。")
      }
      inputRows += 1
      let id = fields[header.id].trimmingCharacters(in: .whitespaces)
      // A few spreadsheet exporters write integer fields with a .0 suffix.
      let normalizedID = id.hasSuffix(".0") ? String(id.dropLast(2)) : id
      guard let name = names[normalizedID] else { return }
      var mesh = fields[header.mesh].trimmingCharacters(in: .whitespaces)
      if mesh.isEmpty || mesh.uppercased() == "NA" { return }
      if mesh.hasSuffix(".0") { mesh = String(mesh.dropLast(2)) }
      if mesh.count == 7, mesh.dropFirst(4).first == "-" {
        mesh.remove(at: mesh.index(mesh.startIndex, offsetBy: 4))
      }
      guard mesh.utf8.count == 6, mesh.utf8.allSatisfy({ (48...57).contains($0) }),
        let number = Int(mesh), number % 10 < 8, number / 10 % 10 < 8
      else {
        throw Failure("標本リストの第\(row)行で2次メッシュの番号を読み取れません。")
      }
      index[name, default: []].insert(number)
      matchedRows += 1
    }
    guard !index.isEmpty else { throw Failure("標本記録とPermitKitの種リストが一致しません。ESM2.csvを確認してください。") }
    source["originalFileVerified"] = verified
    source["inputRows"] = inputRows
    source["matchedRows"] = matchedRows
    let result: Object = ["version": 1, "source": source, "taxa": index.mapValues { $0.sorted() }]
    try jsonData(result).write(
      to: support.appendingPathComponent("fern-distribution-v1.json"), options: .atomic)
    return result
  }

  // Dryad publishes the MD5 of ESM2.csv. A BOM or a change in line endings does not affect the data.
  private static func isPublishedFile(_ data: Data) -> Bool {
    let expected = "7e79086784ca36bea6a873e23a8ac9d3"
    func matches(_ data: Data) -> Bool {
      Insecure.MD5.hash(data: data).map { String(format: "%02x", $0) }.joined() == expected
    }
    // The source is 13,983,750 bytes. This bound skips pointless normalisation of small subsets.
    guard (12_000_000...16_000_000).contains(data.count) else { return false }
    if matches(data) { return true }
    let raw = data.starts(with: [0xef, 0xbb, 0xbf]) ? data.dropFirst(3) : data[data.startIndex...]
    var lf = Data(capacity: raw.count)
    var crlf = Data(capacity: raw.count)
    var cr = Data(capacity: raw.count)
    var lastWasCR = false
    for byte in raw {
      if byte == 10 && lastWasCR {
        lastWasCR = false
        continue
      }
      lastWasCR = byte == 13
      if byte == 10 || byte == 13 {
        lf.append(10)
        crlf.append(13)
        crlf.append(10)
        cr.append(13)
      } else {
        lf.append(byte)
        crlf.append(byte)
        cr.append(byte)
      }
    }
    return matches(lf) || matches(crlf) || matches(cr)
  }

  // Parse RFC-style quoted fields, including embedded commas, newlines and doubled quotes.
  // Only one logical record is held at a time, even for the nationwide specimen list.
  private static func readCSV(_ bytes: Data, consume: ([String], Int) throws -> Void) throws {
    var field = [UInt8]()
    var row = [String]()
    var line = 1
    var quoted = false
    var closedQuote = false
    var wasCR = false
    func finishField() {
      row.append(String(decoding: field, as: UTF8.self))
      field.removeAll(keepingCapacity: true)
      closedQuote = false
    }
    for b in bytes {
      if wasCR {
        wasCR = false
        if b == 10 { continue }
      }
      if quoted {
        if b == 34 {
          quoted = false
          closedQuote = true
        } else {
          field.append(b)
        }
        continue
      }
      switch b {
      case 44: finishField()
      case 10, 13:
        finishField()
        try consume(row, line)
        line += 1
        row.removeAll(keepingCapacity: true)
        wasCR = b == 13
      case 34 where closedQuote:
        field.append(b)
        closedQuote = false
        quoted = true
      case 34 where field.isEmpty: quoted = true
      default:
        if closedQuote && (b == 32 || b == 9) { continue }
        guard !closedQuote else { throw Failure("標本リストの第\(line)行の引用符を確認してください。") }
        field.append(b)
      }
    }
    guard !quoted else { throw Failure("標本リストの第\(line)行の引用符が閉じていません。") }
    if !row.isEmpty || !field.isEmpty || closedQuote {
      finishField()
      try consume(row, line)
    }
  }
}
