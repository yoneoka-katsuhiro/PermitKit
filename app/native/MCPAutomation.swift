import CryptoKit
import Foundation
import Darwin

/// Context for a single stdio client. All methods run on the workspace queue.
final class MCPAutomation {
  let workspace: Workspace
  let outputRoot: URL
  let photoRoot: URL
  private var activeTool = ""
  private var cancellation: MCPCallCancellation?
  private var requestID: UUID?
  private var planHash = ""
  private var peopleSource: String?
  private var boundarySources: [[String: String]] = []
  private var history: [Object]?

  init(workspace: Workspace, outputRoot: URL, photoRoot: URL) {
    self.workspace = workspace
    self.outputRoot = outputRoot.standardizedFileURL
    self.photoRoot = photoRoot.standardizedFileURL
  }

  func begin(_ tool: String, arguments: Object, cancellation: MCPCallCancellation) throws -> Object? {
    try cancellation.check()
    self.cancellation = cancellation
    activeTool = tool
    let plan = arguments["plan"] as? Object ?? [:]
    peopleSource = plan["reusePeopleFrom"] as? String
    boundarySources = (plan["sites"] as? [Object] ?? []).compactMap { $0["reuseBoundaryFrom"] as? [String: String] }
    guard tool == "export_application" else { return nil }
    if let supplied = arguments["requestId"] {
      guard let value = supplied as? String, let id = UUID(uuidString: value) else {
        throw Failure("requestId にはUUIDを指定してください。")
      }
      requestID = id
    } else {
      requestID = UUID()
    }
    planHash = SHA256.hash(data: try jsonData(plan)).map { String(format: "%02x", $0) }.joined()
    return try publishedResult()
  }

  func finish() {
    cancellation = nil
    activeTool = ""
    requestID = nil
    planHash = ""
    peopleSource = nil
    boundarySources = []
    history = nil
  }

  private func pastProject(_ source: String) throws -> Object {
    if history == nil { history = workspace.histories() }
    let matches = (history ?? []).filter {
      $0["title"] as? String == source || ($0["id"] as? String)?.lowercased() == source.lowercased()
    }
    guard matches.count == 1, let project = matches[0]["project"] as? Object else {
      throw Failure(matches.isEmpty ? "指定した調査がこのMacの履歴にありません。" : "同名の調査が複数あります。引き継ぐプロジェクトのUUIDを指定してください。")
    }
    return project
  }

  func people(_ source: String) throws -> Object {
    guard source == peopleSource, !source.isEmpty else { throw Failure("引き継ぐ調査名を指定してください。") }
    let project = try pastProject(source)
    return project.filter { ["applicant", "contact", "samePerson", "collectors"].contains($0.key) }
  }

  func boundary(project: String, site: String) throws -> Object {
    guard !site.isEmpty, !project.isEmpty, boundarySources.contains(["project": project, "site": site])
    else { throw Failure("引き継ぐ調査名と地点名を指定してください。") }
    let sites = try pastProject(project)["sites"] as? [Object] ?? []
    let matches = sites.filter { $0["name"] as? String == site }
    guard matches.count == 1, let previous = matches.first, let points = previous["points"] as? [[Double]],
      points.count >= 3 else { throw Failure("指定した調査から一つの地点範囲を特定できません。過去の調査名と地点名を確認してください。") }
    return ["points": points, "context": previous["context"] as? String ?? "",
      "boundaryMode": previous["boundaryMode"] as? String ?? "ordered"]
  }

  func photo(path: String, inspect: Bool) throws -> Object {
    try cancellation?.check()
    guard !path.isEmpty, inspect || activeTool == "export_application" else {
      throw Failure("写真フォルダ内の画像を指定してください。")
    }
    let root = photoRoot.resolvingSymlinksInPath().standardizedFileURL
    let requested = path.hasPrefix("/") ? URL(fileURLWithPath: path) : root.appendingPathComponent(path)
    let file = requested.resolvingSymlinksInPath().standardizedFileURL
    guard file.path.hasPrefix(root.path + "/"),
      ["jpg", "jpeg", "png", "heic", "heif"].contains(file.pathExtension.lowercased())
    else { throw Failure("写真は指定した写真フォルダ内のJPEG、PNG、HEICから選んでください。") }
    let fd = open(file.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    guard fd >= 0 else { throw Failure("指定した写真を開けません。写真フォルダとファイル名を確認してください。") }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    defer { try? handle.close() }
    var info = stat()
    var actualPath = [CChar](repeating: 0, count: Int(MAXPATHLEN))
    guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
      fcntl(fd, F_GETPATH, &actualPath) == 0,
      URL(fileURLWithPath: String(cString: actualPath)).standardizedFileURL.path.hasPrefix(root.path + "/"),
      info.st_size > 0, info.st_size <= 32 * 1024 * 1024,
      let bytes = try handle.read(upToCount: 32 * 1024 * 1024 + 1), bytes.count == info.st_size
    else { throw Failure("32 MB以内の写真ファイルを指定してください。") }
    return try workspace.addImage(bytes, name: file.lastPathComponent, store: !inspect)
  }

  /// The entire editable project, its batch and retry receipt become visible with one rename.
  func publish(_ payload: Object) throws -> Object {
    guard activeTool == "export_application", let id = requestID, let cancellation,
      var project = payload["project"] as? Object, let title = project["title"] as? String,
      let files = payload["files"] as? [Object], let manifest = payload["manifest"] as? [Object],
      let signature = payload["signature"] as? String, let summary = payload["result"] as? Object,
      let overview = payload["overviewSites"] as? [String], !files.isEmpty,
      files.compactMap({ $0["name"] as? String }) == manifest.compactMap({ $0["file"] as? String }),
      files.count == manifest.count
    else { throw Failure("申請書一式の内容を確認できませんでした。") }
    try cancellation.check()
    if let existing = try publishedResult() { return existing }
    try workspace.validate(project)
    let folderName = try workspace.leaf(title)
    try fm.createDirectory(at: outputRoot, withIntermediateDirectories: true)
    let stage = outputRoot.appendingPathComponent(".writing-" + UUID().uuidString)
    try fm.createDirectory(at: stage, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? fm.removeItem(at: stage) }
    let folder = stage.appendingPathComponent(folderName, isDirectory: true)
    try fm.createDirectory(at: folder, withIntermediateDirectories: false)
    let batch = try workspace.export(files, in: folder)
    project["lastExport"] = ["batch": batch, "files": manifest, "signature": signature, "overviewSites": overview] as Object
    try workspace.writeNewProject(project, in: folder)
    let receipt: Object = ["requestId": id.uuidString, "digest": planHash, "folder": folderName, "batch": batch,
      "files": files.compactMap { $0["name"] as? String }, "summary": summary]
    try jsonData(receipt).write(to: folder.appendingPathComponent(".permitkit-mcp.json"), options: .atomic)
    let target = outputRoot.appendingPathComponent(id.uuidString, isDirectory: true)
    let renamed = try cancellation.whileActive { renamex_np(stage.path, target.path, UInt32(RENAME_EXCL)) }
    if renamed != 0 {
      if let existing = try publishedResult() { return existing }
      throw Failure("調査フォルダを保存できませんでした。保存先を確認してください。")
    }
    return try result(from: receipt, at: target)
  }

  private func publishedResult() throws -> Object? {
    guard let requestID else { return nil }
    let target = outputRoot.resolvingSymlinksInPath().standardizedFileURL.appendingPathComponent(requestID.uuidString)
    guard fm.fileExists(atPath: target.path) else { return nil }
    guard target.resolvingSymlinksInPath().standardizedFileURL.path == target.path
    else { throw Failure("以前の出力先が移動されています。出力先を確認してください。") }
    let entries = try fm.contentsOfDirectory(at: target, includingPropertiesForKeys: [.isDirectoryKey],
      options: .skipsHiddenFiles)
    // A GUI duplicate can be saved alongside the original survey in this directory.
    let receipts = entries.compactMap { folder -> Object? in
      let file = folder.appendingPathComponent(".permitkit-mcp.json")
      guard file.resolvingSymlinksInPath().standardizedFileURL.path == file.standardizedFileURL.path,
        (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
        let receipt = try? dict(Data(contentsOf: file)), receipt["folder"] as? String == folder.lastPathComponent,
        receipt["requestId"] == nil || receipt["requestId"] as? String == requestID.uuidString
      else { return nil }
      return receipt
    }
    guard receipts.count == 1, let receipt = receipts.first
    else { throw Failure("以前の出力先に元の調査が見つかりません。別のrequestIdで新しく出力できます。") }
    guard receipt["digest"] as? String == planHash
    else { throw Failure("このrequestIdは別の計画で使用済みです。変更した計画には新しいUUIDを指定してください。") }
    return try result(from: receipt, at: target)
  }

  private func result(from receipt: Object, at target: URL) throws -> Object {
    guard var result = receipt["summary"] as? Object, let names = receipt["files"] as? [String],
      let title = receipt["folder"] as? String, let batch = receipt["batch"] as? String
    else { throw Failure("以前の出力記録を読み取れません。") }
    let root = outputRoot.resolvingSymlinksInPath().standardizedFileURL
    let container = root.appendingPathComponent(target.lastPathComponent)
    let project = container.appendingPathComponent(try workspace.leaf(title))
    let file = project.appendingPathComponent(ProjectDocument.filename)
    let folder = project.appendingPathComponent("申請書").appendingPathComponent(try workspace.leaf(batch))
    func verified(_ file: URL) throws -> URL {
      let url = file.standardizedFileURL
      guard url.resolvingSymlinksInPath().path == url.path,
        (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
      else { throw Failure("以前の出力先に書類が見つかりません。新しく出力する場合は別のrequestIdを指定してください。") }
      return url
    }
    let projectFile = try verified(file)
    result["projectPath"] = projectFile.path
    result["batch"] = batch
    result["requestId"] = target.lastPathComponent
    result["artifacts"] = try names.map { name -> Object in
      let url = try verified(folder.appendingPathComponent(workspace.leaf(name)))
      let mime: String
      switch url.pathExtension {
      case "docx": mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      case "xlsx": mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      case "pptx": mime = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
      default: throw Failure("未対応の出力形式です。")
      }
      return ["name": name, "path": url.path, "uri": url.absoluteString, "mimeType": mime]
    }
    try workspace.registerExportIfNeeded(at: projectFile)
    return result
  }
}
