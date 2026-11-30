import CryptoKit
import Darwin
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum ProjectDocument {
  static let extensions = ["permitkit", "parkmit"]
  static let filename = "project.permitkit"
  static let legacyFilename = "project.parkmit"

  static func file(in directory: URL) -> URL {
    let file = directory.appendingPathComponent(filename)
    let legacy = directory.appendingPathComponent(legacyFilename)
    if !fm.fileExists(atPath: file.path), fm.fileExists(atPath: legacy.path) { return legacy }
    return file
  }
}

final class Workspace {
  let support: URL
  let resources: URL
  var dataset: ParkData?
  private(set) var projectURL: URL?
  private(set) var manifest: URL?
  private var openID: String?
  private var recovering = false
  private var stamp = ""
  private let defaultProjectParent: URL
  private var preferredProjectParent: URL?

  init(support: URL, resources: URL, candidates: [URL], defaultProjectParent: URL? = nil,
    recoverHistory: Bool = true) throws {
    self.support = support
    self.resources = resources
    if let defaultProjectParent {
      self.defaultProjectParent = defaultProjectParent
    } else {
      let documents = fm.urls(for: .documentDirectory, in: .userDomainMask)[0]
      let legacyParent = documents.appendingPathComponent("Parkmit", isDirectory: true)
      let existingParent = (try? legacyParent.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
      self.defaultProjectParent = existingParent ? legacyParent : documents.appendingPathComponent("PermitKit", isDirectory: true)
    }
    for name in ["History", "Images"] {
      try fm.createDirectory(
        at: support.appendingPathComponent(name), withIntermediateDirectories: true)
    }
    if recoverHistory { recoverTrashHistory() }
    let config =
      (try? dict(Data(contentsOf: support.appendingPathComponent("preferences.json")))) ?? [:]
    if let path = config["projectParent"] as? String, path.hasPrefix("/") {
      preferredProjectParent = URL(fileURLWithPath: path, isDirectory: true)
    }
    var choices = candidates
    if let path = config["data"] as? String { choices.insert(URL(fileURLWithPath: path), at: 0) }
    for root in choices {
      if let data = try? ParkData(root) {
        dataset = data
        break
      }
    }
  }
  private func writePreference(_ key: String, _ value: String) throws {
    let file = support.appendingPathComponent("preferences.json")
    var config = fm.fileExists(atPath: file.path) ? try dict(Data(contentsOf: file)) : [:]
    config[key] = value
    try jsonData(config).write(to: file, options: .atomic)
  }
  func changeData(_ url: URL) throws {
    let data = try ParkData(url)
    _ = try data.catalog()
    try writePreference("data", url.path)
    dataset = data
  }
  func changeProjectParent(_ url: URL) throws {
    guard (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else {
      throw Failure("保存先のフォルダが見つかりません。")
    }
    try writePreference("projectParent", url.path)
    preferredProjectParent = url
  }
  func projectParent(for sourceID: String?) -> URL {
    if let preferredProjectParent { return preferredProjectParent }
    if let sourceID, let record = try? dict(Data(contentsOf: historyFile(sourceID))),
      let path = record["path"] as? String, path.hasPrefix("/")
    {
      let parent = URL(fileURLWithPath: path).deletingLastPathComponent()
        .deletingLastPathComponent()
      if (try? parent.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true {
        return parent
      }
    }
    return defaultProjectParent
  }
  func requireData() throws -> ParkData {
    guard let data = dataset else { throw Failure("「File」→「公園データを選ぶ…」で公園データのフォルダを指定してください。") }
    return data
  }
  func current() throws -> URL {
    guard let p = projectURL else { throw Failure("プロジェクトを開いてください。") }
    return p
  }
  func validate(_ p: Object) throws {
    guard (p["schema"] as? Int) == 1, let id = p["id"] as? String, UUID(uuidString: id) != nil,
      let title = p["title"] as? String,
      !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      p["info"] is Object, p["sites"] is [Object], p["species"] is [Object],
      p["collectors"] is [Object]
    else { throw Failure("PermitKitのプロジェクト形式またはバージョンを確認してください。") }
    guard p["parks"] is [String], p["forests"] is [Object], p["applicant"] is Object,
      p["contact"] is Object
    else { throw Failure("調査概要または人物欄を読み取れません。") }
    for s in p["sites"] as! [Object] {
      guard let id = s["id"] as? String, UUID(uuidString: id) != nil, s["name"] is String,
        let points = s["points"] as? [[Double]],
        points.allSatisfy({
          $0.count == 2 && $0.allSatisfy(\.isFinite) && abs($0[0]) <= 180 && abs($0[1]) < 90
        })
      else { throw Failure("調査地点の座標または識別子を読み取れません。") }
    }
    for s in p["species"] as! [Object] {
      guard s["name"] is String, s["id"] is String,
        s["scope"] == nil || s["scope"] is NSNull || s["scope"] is [String]
      else { throw Failure("種リストの内容を読み取れません。") }
    }
  }
  func leaf(_ name: String) throws -> String {
    guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains(":"),
      !name.hasPrefix("."),
      name.utf8.count <= 240, name.rangeOfCharacter(from: .controlCharacters) == nil
    else { throw Failure("ファイル名に使えない文字が含まれています。") }
    return name
  }
  private func historyFile(_ id: String) throws -> URL {
    guard UUID(uuidString: id) != nil else { throw Failure("プロジェクトを識別できません。") }
    return support.appendingPathComponent("History/\(id).json")
  }
  func histories() -> [Object] {
    let folder = support.appendingPathComponent("History")
    return ((try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)) ?? [])
      .filter { $0.pathExtension == "json" && UUID(uuidString: $0.deletingPathExtension().lastPathComponent) != nil }
      .compactMap { url -> Object? in
        guard let record = try? dict(Data(contentsOf: url)),
          let id = record["id"] as? String, id == url.deletingPathExtension().lastPathComponent,
          record["title"] is String, record["path"] is String,
          let project = record["project"] as? Object, project["id"] as? String == id,
          project["sites"] is [Object], project["species"] is [Object] else { return nil }
        return record
      }
      .sorted { ($0["updated"] as? String ?? "") > ($1["updated"] as? String ?? "") }
  }
  func snapshot(_ p: Object, at url: URL) throws {
    let file = try historyFile(p["id"] as! String)
    let previous = (try? dict(Data(contentsOf: file))) ?? [:]
    let oldInfo = (previous["project"] as? Object)?["info"] as? Object ?? [:]
    var written = previous["descriptionDates"] as? [String: Double] ?? [:]
    let now = Date()
    let oldDate = (previous["updated"] as? String).flatMap(ISO8601DateFormatter().date(from:)) ?? now
    for (key, value) in p["info"] as? Object ?? [:] {
      guard let value = value as? String, !value.isEmpty else { continue }
      if (oldInfo[key] as? String) != value {
        written[key] = now.timeIntervalSince1970
      } else if written[key] == nil {
        written[key] = oldDate.timeIntervalSince1970
      }
    }
    var record: Object = [
      "id": p["id"]!, "title": p["title"]!, "path": url.path,
      "updated": ISO8601DateFormatter().string(from: now), "project": p, "descriptionDates": written,
    ]
    let attributes = try fm.attributesOfItem(atPath: url.deletingLastPathComponent().path)
    if let device = attributes[.systemNumber] as? NSNumber, let inode = attributes[.systemFileNumber] as? NSNumber {
      record["folderIdentity"] = device.stringValue + ":" + inode.stringValue
    }
    try jsonData(record).write(to: file, options: .atomic)
  }
  // A client can disconnect after publication but before the recent-project entry is written.
  func registerExportIfNeeded(at manifest: URL) throws {
    let marker = manifest.deletingLastPathComponent().appendingPathComponent(".parkmit-project")
    let id = try String(contentsOf: marker, encoding: .utf8)
    let file = try historyFile(id)
    if let existing = try? dict(Data(contentsOf: file)), existing["id"] as? String == id,
      existing["path"] is String, let previous = existing["project"] as? Object, previous["id"] as? String == id {
      return
    }
    let project = try dict(Data(contentsOf: manifest))
    try validate(project)
    guard project["id"] as? String == id else { throw Failure("出力した調査の識別子を確認できません。") }
    try snapshot(project, at: manifest)
  }
  func create(project: Object, sourceID: String?) throws -> Object {
    try validate(project)
    let parent = projectParent(for: sourceID)
    let folder = parent.appendingPathComponent(
      try leaf(project["title"] as! String), isDirectory: true)
    if parent.standardizedFileURL.path == defaultProjectParent.standardizedFileURL.path {
      try fm.createDirectory(at: parent, withIntermediateDirectories: true)
    }
    guard (try? parent.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else {
      throw Failure("保存先のフォルダが見つかりません。「変更…」から保存先を指定してください。")
    }
    let stage = parent.appendingPathComponent(".parkmit-" + UUID().uuidString)
    guard !fm.fileExists(atPath: folder.path) else { throw Failure("同名のフォルダがあります。別の調査名を指定してください。") }
    try fm.createDirectory(at: stage, withIntermediateDirectories: false)
    defer { try? fm.removeItem(at: stage) }
    try writeNewProject(project, in: stage)
    try fm.moveItem(at: stage, to: folder)
    return try open(folder.appendingPathComponent(ProjectDocument.filename))
  }
  func writeNewProject(_ project: Object, in folder: URL) throws {
    try validate(project)
    try copyImages(for: project, to: folder)
    try jsonData(project).write(to: folder.appendingPathComponent(ProjectDocument.filename), options: .atomic)
    try Data((project["id"] as! String).utf8).write(to: folder.appendingPathComponent(".parkmit-project"))
  }
  func open(_ url: URL, expectedID: String? = nil) throws -> Object {
    let file = url.hasDirectoryPath ? ProjectDocument.file(in: url) : url
    guard ProjectDocument.extensions.contains(file.pathExtension.lowercased()) else {
      throw Failure("調査フォルダ内のプロジェクトファイルを選んでください。")
    }
    let bytes = try Data(contentsOf: file)
    let folder = file.deletingLastPathComponent()
    let p: Object
    let recovered: Bool
    if let parsed = try? dict(bytes) {
      try validate(parsed)
      p = parsed
      recovered = false
    } else {
      p = try readPrevious(file)
      recovered = true
    }
    if let expectedID, p["id"] as? String != expectedID {
      throw Failure("保存場所に別の調査があります。開くファイルを選び直してください。")
    }
    try snapshot(p, at: file)
    projectURL = folder
    manifest = file
    stamp = hash(bytes)
    openID = p["id"] as? String
    recovering = recovered
    // Import the photographs of portable projects into this device's library.
    for key in imageKeys(p) where validImage(key) {
      let local = support.appendingPathComponent("Images/" + key)
      let source = folder.appendingPathComponent("写真/" + key)
      if !fm.fileExists(atPath: local.path), fm.fileExists(atPath: source.path) {
        try? fm.copyItem(at: source, to: local)
      }
    }
    return ["project": p, "folder": folder.path, "recovered": recovered]
  }
  func closeProject(_ id: String) throws {
    guard openID == id else { throw Failure("開いている調査が変わりました。閉じる調査を確認してください。") }
    clearOpenProject()
  }
  private func clearOpenProject() {
    projectURL = nil
    manifest = nil
    openID = nil
    recovering = false
    stamp = ""
  }
  private func previousURL(_ file: URL) -> URL {
    file.deletingLastPathComponent().appendingPathComponent(
      file.lastPathComponent == ProjectDocument.legacyFilename
        ? ".parkmit-previous" : "." + file.lastPathComponent + "-previous")
  }
  private func readPrevious(_ file: URL) throws -> Object {
    guard let bytes = try? Data(contentsOf: previousURL(file)), let p = try? dict(bytes) else {
      throw Failure("このプロジェクトの直前の保存記録を読み取れません。")
    }
    try validate(p)
    return p
  }
  func previous(_ id: String) throws -> Object {
    guard let file = manifest else { throw Failure("プロジェクトを開いてください。") }
    let p = try readPrevious(file)
    guard p["id"] as? String == id else { throw Failure("この調査の保存記録を確認できません。") }
    return p
  }
  func backup(_ p: Object, to parent: URL) throws -> String {
    try validate(p)
    let folder = try current()
    let exports = folder.appendingPathComponent("申請書")
    let dest = parent.resolvingSymlinksInPath().standardizedFileURL.path
    guard dest != exports.path && !dest.hasPrefix(exports.path + "/") else {
      throw Failure("プロジェクトの「申請書」以外の保存場所を選んでください。")
    }
    let name = try leaf(
      String((p["title"] as? String ?? "PermitKit").prefix(45)) + "（バックアップ-"
        + UUID().uuidString.prefix(6) + "）")
    let stage = parent.appendingPathComponent(".parkmit-" + UUID().uuidString)
    let target = parent.appendingPathComponent(name)
    try fm.createDirectory(at: stage, withIntermediateDirectories: false)
    defer { try? fm.removeItem(at: stage) }
    try copyImages(for: p, to: stage)
    try jsonData(p).write(to: stage.appendingPathComponent(ProjectDocument.filename), options: .atomic)
    try Data((p["id"] as! String).utf8).write(to: stage.appendingPathComponent(".parkmit-project"))
    if fm.fileExists(atPath: exports.path) {
      try fm.copyItem(at: exports, to: stage.appendingPathComponent("申請書"))
    }
    try fm.moveItem(at: stage, to: target)
    return target.path
  }
  func openRecent(_ id: String) throws -> Object {
    let record = try dict(Data(contentsOf: try historyFile(id)))
    guard let path = record["path"] as? String else { throw Failure("保存場所を選び直してください。") }
    return try open(URL(fileURLWithPath: path), expectedID: id)
  }
  func trashInfo(_ id: String) throws -> Object {
    let record = try dict(Data(contentsOf: try historyFile(id)))
    let mismatch = Failure("登録された調査専用フォルダを確認できませんでした。Finderで保存場所を確認してください。")
    guard record["id"] as? String == id, let path = record["path"] as? String, path.hasPrefix("/")
    else { throw mismatch }
    let file = URL(fileURLWithPath: path)
    let folder = file.deletingLastPathComponent()
    let attributes = try fm.attributesOfItem(atPath: folder.path)
    let alternate = file.lastPathComponent == ProjectDocument.filename ? ProjectDocument.legacyFilename : ProjectDocument.filename
    guard [ProjectDocument.filename, ProjectDocument.legacyFilename].contains(file.lastPathComponent),
      !fm.fileExists(atPath: folder.appendingPathComponent(alternate).path),
      try fm.attributesOfItem(atPath: file.path)[.type] as? FileAttributeType == .typeRegular,
      attributes[.type] as? FileAttributeType == .typeDirectory,
      let device = attributes[.systemNumber] as? NSNumber,
      let inode = attributes[.systemFileNumber] as? NSNumber
    else { throw mismatch }
    let identity = device.stringValue + ":" + inode.stringValue
    if let registered = record["folderIdentity"] as? String, registered != identity {
      throw mismatch
    }
    let disk = try (try? dict(Data(contentsOf: file))) ?? readPrevious(file)
    try validate(disk)
    guard disk["id"] as? String == id, let title = disk["title"] as? String else { throw mismatch }
    let marker = folder.appendingPathComponent(".parkmit-project")
    if (try? fm.attributesOfItem(atPath: marker.path)) != nil {
      guard
        try fm.attributesOfItem(atPath: marker.path)[.type] as? FileAttributeType == .typeRegular,
        (try? String(contentsOf: marker, encoding: .utf8)) == id
      else { throw mismatch }
    } else {
      // Before folder markers, Parkmit created a folder named after the survey with a dedicated photo directory.
      let photos = folder.appendingPathComponent("写真")
      guard folder.lastPathComponent == title,
        (try? fm.attributesOfItem(atPath: photos.path)[.type]) as? FileAttributeType
          == .typeDirectory
      else { throw mismatch }
    }
    let real = folder.resolvingSymlinksInPath().standardizedFileURL
    let reserved: [URL] =
      [fm.homeDirectoryForCurrentUser, support, defaultProjectParent]
      + [preferredProjectParent, dataset?.root].compactMap { $0 }
      + [
        FileManager.SearchPathDirectory.desktopDirectory, .documentDirectory, .downloadsDirectory,
        .picturesDirectory, .moviesDirectory, .musicDirectory, .libraryDirectory,
      ].flatMap { fm.urls(for: $0, in: .userDomainMask) }
    guard real.path != "/", !real.pathComponents.contains(".Trash"),
      !real.pathComponents.contains(".Trashes"),
      !reserved.contains(where: {
        let p = $0.resolvingSymlinksInPath().standardizedFileURL.path;
        return p == real.path || p.hasPrefix(real.path + "/")
      })
    else { throw mismatch }
    guard
      !histories().contains(where: { other in
        guard other["id"] as? String != id, let path = other["path"] as? String,
          fm.fileExists(atPath: path)
        else { return false }
        return URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path
          .hasPrefix(real.path + "/")
      })
    else { throw Failure("このフォルダ内に別の登録済み調査があります。先にその調査の保存場所を分けてください。") }
    return ["folder": folder.path, "title": title, "identity": identity]
  }
  func trashProject(_ id: String, folder path: String, identity: String) throws -> Object {
    let info = try trashInfo(id)
    guard info["folder"] as? String == path, info["identity"] as? String == identity else {
      throw Failure("確認後に調査の保存場所が変わりました。調査を選び直してください。")
    }
    let folder = URL(fileURLWithPath: path, isDirectory: true)
    #if PARKMIT_QA
        let root = support.resolvingSymlinksInPath().standardizedFileURL.path
        guard folder.resolvingSymlinksInPath().standardizedFileURL.path.hasPrefix(root + "/") else {
          throw Failure("検証専用フォルダが必要です。")
        }
    #endif
    let fd = Darwin.open(
      folder.appendingPathComponent(".parkmit-lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
    guard fd >= 0 else { throw Failure("調査フォルダの書き込み権限を確認してください。") }
    defer { Darwin.close(fd) }
    guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { throw Failure("この調査は別のウィンドウで保存中です。") }
    defer { flock(fd, LOCK_UN) }
    let locked = try trashInfo(id)
    guard locked["folder"] as? String == path, locked["identity"] as? String == identity else {
      throw Failure("確認後に調査の保存場所が変わりました。調査を選び直してください。")
    }
    let closed =
      projectURL?.resolvingSymlinksInPath().standardizedFileURL.path
      == folder.resolvingSymlinksInPath().standardizedFileURL.path
    let file = try historyFile(id)
    let pending = file.deletingLastPathComponent().appendingPathComponent(
      ".trashing-" + id + ".json")
    try fm.moveItem(at: file, to: pending)
    do {
      #if PARKMIT_QA
        // Keep automated QA entirely inside its own library, including its Trash.
        let trash = support.appendingPathComponent("TestTrash")
        try fm.createDirectory(at: trash, withIntermediateDirectories: true)
        try fm.moveItem(
          at: folder,
          to: trash.appendingPathComponent(UUID().uuidString + "-" + folder.lastPathComponent))
      #else
        try fm.trashItem(at: folder, resultingItemURL: nil)
      #endif
    } catch {
      try fm.moveItem(at: pending, to: file)
      throw error
    }
    try? fm.removeItem(at: pending)
    if closed { clearOpenProject() }
    return ["closed": closed, "history": histories()]
  }
  private func recoverTrashHistory() {
    let dir = support.appendingPathComponent("History")
    for pending in (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [] {
      guard pending.lastPathComponent.hasPrefix(".trashing-"),
        let record = try? dict(Data(contentsOf: pending)), let id = record["id"] as? String,
        let path = record["path"] as? String, let file = try? historyFile(id),
        pending.lastPathComponent == ".trashing-" + id + ".json"
      else { continue }
      if !fm.fileExists(atPath: path) {
        try? fm.removeItem(at: pending)
        continue
      }
      // A second running copy may still be completing the move.
      let lock = URL(fileURLWithPath: path).deletingLastPathComponent().appendingPathComponent(
        ".parkmit-lock")
      let fd = Darwin.open(lock.path, O_RDWR | O_NOFOLLOW)
      guard fd >= 0 else { continue }
      defer { Darwin.close(fd) }
      guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { continue }
      defer { flock(fd, LOCK_UN) }
      if fm.fileExists(atPath: file.path) {
        try? fm.removeItem(at: pending)
      } else {
        try? fm.moveItem(at: pending, to: file)
      }
    }
  }
  func save(_ p: Object) throws {
    try validate(p)
    let folder = try current()
    guard let file = manifest else { throw Failure("プロジェクトを開いてください。") }
    let fd = Darwin.open(
      folder.appendingPathComponent(".parkmit-lock").path, O_CREAT | O_RDWR, 0o600)
    guard fd >= 0 else { throw Failure("保存先の書き込み権限を確認してください。") }
    defer { Darwin.close(fd) }
    guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
      throw Failure("同じ調査を別のウィンドウが保存中です。少し待ってもう一度保存してください。")
    }
    defer { flock(fd, LOCK_UN) }
    let old = try Data(contentsOf: file)
    let previousID = recovering ? openID : ((try? dict(old))?["id"] as? String)
    guard hash(old) == stamp, previousID == p["id"] as? String else {
      throw Failure("この調査は別の場所で変更されています。「File」→「バックアップを書き出す…」で、編集中の内容を別のフォルダに保存できます。")
    }
    try copyImages(for: p, to: folder)
    let bytes = try jsonData(p)
    if old != bytes {
      let destination =
        recovering
        ? folder.appendingPathComponent("project-damaged-" + UUID().uuidString + ".json")
        : previousURL(file)
      try old.write(to: destination, options: .atomic)
      try bytes.write(to: file, options: .atomic)
      stamp = hash(bytes)
      recovering = false
    }
    try snapshot(p, at: file)
  }
  private func hash(_ bytes: Data) -> String {
    SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
  }
  private func validImage(_ name: String) -> Bool {
    name.range(of: "^[a-f0-9]{64}\\.jpg$", options: .regularExpression) != nil
  }
  private func imageKeys(_ p: Object) -> Set<String> {
    let photos =
      (p["sites"] as? [Object] ?? []).flatMap { $0["photos"] as? [Object] ?? [] }
      + (p["tools"] as? [Object] ?? [])
    return Set(photos.compactMap { $0["key"] as? String })
  }
  private func copyImages(for p: Object, to folder: URL) throws {
    let target = folder.appendingPathComponent("写真")
    try fm.createDirectory(at: target, withIntermediateDirectories: true)
    for key in imageKeys(p) {
      guard validImage(key) else { throw Failure("写真の参照が不正です。") }
      let dest = target.appendingPathComponent(key)
      if !fm.fileExists(atPath: dest.path) {
        let source = support.appendingPathComponent("Images/" + key)
        guard fm.fileExists(atPath: source.path) else {
          throw Failure("参照中の写真が見つかりません。地点または器具の写真を選び直してください。")
        }
        try fm.copyItem(at: source, to: dest)
      }
    }
  }
  func addImage(_ bytes: Data, name: String, store: Bool = true) throws -> Object {
    guard let src = CGImageSourceCreateWithData(bytes as CFData, nil),
      let image = CGImageSourceCreateThumbnailAtIndex(
        src, 0,
        [
          kCGImageSourceCreateThumbnailFromImageAlways: true,
          kCGImageSourceCreateThumbnailWithTransform: true,
          kCGImageSourceThumbnailMaxPixelSize: 2400,
        ] as CFDictionary)
    else { throw Failure("写真を読み取れません。JPEG、PNGまたはHEICを選んでください。") }
    let data = NSMutableData()
    guard
      let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
    else { throw Failure("写真を保存できません。") }
    CGImageDestinationAddImage(
      dest, image, [kCGImageDestinationLossyCompressionQuality: 0.88] as CFDictionary)
    guard CGImageDestinationFinalize(dest) else { throw Failure("写真を変換できません。") }
    let jpg = data as Data
    let key = hash(jpg) + ".jpg"
    if store { try jpg.write(to: support.appendingPathComponent("Images/" + key), options: .atomic) }
    return ["key": key, "caption": (name as NSString).deletingPathExtension]
  }
  func image(_ key: String) throws -> String {
    guard validImage(key) else { throw Failure("写真を選び直してください。") }
    let candidates = [
      projectURL?.appendingPathComponent("写真/" + key),
      support.appendingPathComponent("Images/" + key),
    ].compactMap { $0 }
    for f in candidates {
      if let data = try? Data(contentsOf: f) {
        return "data:image/jpeg;base64," + data.base64EncodedString()
      }
    }
    throw Failure("写真が見つかりません。")
  }
  func export(_ files: [Object], in projectFolder: URL? = nil) throws -> String {
    guard !files.isEmpty else { throw Failure("出力する申請書を選んでください。") }
    let root = try (projectFolder ?? current()).appendingPathComponent("申請書")
    try fm.createDirectory(at: root, withIntermediateDirectories: true)
    let stage = root.appendingPathComponent(".writing-" + UUID().uuidString)
    try fm.createDirectory(at: stage, withIntermediateDirectories: false)
    defer { try? fm.removeItem(at: stage) }
    for f in files {
      let name = try leaf(f["name"] as? String ?? "")
      guard ["docx", "xlsx", "pptx"].contains((name as NSString).pathExtension),
        let encoded = f["data"] as? String,
        let bytes = Data(base64Encoded: encoded), bytes.starts(with: [80, 75])
      else { throw Failure("申請書または別添資料を生成できませんでした。") }
      try bytes.write(to: stage.appendingPathComponent(name), options: .withoutOverwriting)
    }
    let date = DateFormatter()
    date.locale = Locale(identifier: "en_US_POSIX")
    date.dateFormat = "yyyyMMdd-HHmmss"
    let label = date.string(from: Date()) + "-" + UUID().uuidString.prefix(6)
    try fm.moveItem(at: stage, to: root.appendingPathComponent(label))
    return label
  }
  func outputURL(_ label: String) throws -> URL {
    try current().appendingPathComponent("申請書").appendingPathComponent(try leaf(label))
  }
  func mailAttachments(projectID: String, batch: String, names: [String]) throws -> [URL] {
    guard openID == projectID, !names.isEmpty else { throw Failure("添付する申請書類を選び直してください。") }
    let project = try current().resolvingSymlinksInPath().standardizedFileURL
    let directory = try outputURL(batch).resolvingSymlinksInPath().standardizedFileURL
    let expected = project.appendingPathComponent("申請書").appendingPathComponent(batch)
    guard directory.path == expected.path else { throw Failure("申請書の保存先を確認してください。") }
    return try names.map { name in
      let file = directory.appendingPathComponent(try leaf(name))
      guard ["docx", "xlsx", "pptx"].contains(file.pathExtension.lowercased()),
        file.resolvingSymlinksInPath().standardizedFileURL.path == file.path,
        (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
      else { throw Failure("添付する書類が見つかりません。保存先で「" + name + "」を確認してください。") }
      return file
    }
  }
}
