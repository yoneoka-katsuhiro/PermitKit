import CoreFoundation
import Darwin
import Foundation

/// Shared by the wire reader and the worker doing an export. The commit runs under
/// the same lock as cancellation, so the ordering of a cancel and the rename is unambiguous.
final class MCPCallCancellation {
  private let lock = NSLock()
  private var cancelled = false

  func cancel() {
    lock.withLock { cancelled = true }
  }

  func check() throws { try whileActive {} }

  func whileActive<T>(_ body: () throws -> T) throws -> T {
    try lock.withLock {
      guard !cancelled else { throw Failure("MCPクライアントが操作をキャンセルしました。") }
      return try body()
    }
  }
}

/// The only remote entry points are the explicitly declared survey tools and their exported documents.
final class MCPServer {
  typealias Handler = (String, Object, MCPCallCancellation, @escaping (Result<Object, Error>) -> Void) -> Void

  private static let modern = "2026-07-28"
  private static let legacy = ["2025-11-25", "2025-06-18", "2024-11-05"]
  private let serverInfo = ["name": "PermitKit", "version": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown"]
  private let capabilities: Object = ["tools": Object(), "resources": Object()]
  private let instructions = "調査計画に沿って公園データを検索し、利用者が伝えた事実から申請文の下書きを作成します。未確定の事実は利用者に確認し、出力結果のファイルを提示してください。"
  private let queue = DispatchQueue(label: "jp.parkmit.mcp.transport")
  private let tools: [Object]
  private let schemas: [String: Object]
  private let handler: Handler
  private var legacyVersion: String?
  private var legacyReady = false
  private var closed = false
  private var pending: [Call] = []
  private var active: Call?
  private var artifacts: [String: Artifact] = [:]

  private final class Call {
    let id: AnyHashable
    let name: String
    let arguments: Object
    let version: String
    let byteCount: Int
    let cancellation = MCPCallCancellation()

    init(_ id: AnyHashable, _ name: String, _ arguments: Object, _ version: String, _ byteCount: Int) {
      self.id = id
      self.name = name
      self.arguments = arguments
      self.version = version
      self.byteCount = byteCount
    }
  }

  init(handler: @escaping Handler) throws {
    guard let url = Bundle.main.resourceURL?.appendingPathComponent("ui/mcp-tools.json") else {
      throw Failure("PermitKitのMCPツール定義が見つかりません。")
    }
    let catalog = try JSONSerialization.jsonObject(with: Data(contentsOf: url))
    let object = catalog as? Object
    guard var tools = (object?["tools"] ?? catalog) as? [Object], !tools.isEmpty else {
      throw Failure("MCPツールの一覧を読み取れません。")
    }
    var schemas: [String: Object] = [:]
    for index in tools.indices {
      guard let name = tools[index]["name"] as? String, !name.isEmpty, schemas[name] == nil,
        var schema = tools[index]["inputSchema"] as? Object, schema["type"] as? String == "object"
      else { throw Failure("MCPツール定義の名前または入力形式に誤りがあります。") }
      if let definitions = object?["definitions"] as? Object, schema["$defs"] == nil,
        let properties = schema["properties"] as? [String: Object],
        properties.values.contains(where: { $0["$ref"] != nil })
      {
        schema["$defs"] = definitions
        tools[index]["inputSchema"] = schema
      }
      schemas[name] = schema
    }
    self.tools = tools
    self.schemas = schemas
    self.handler = handler
  }

  func start() {
    // Deliver complete lines to the serial protocol queue. An oversized message is discarded
    // through its newline, allowing the next request to proceed without allocating more memory.
    DispatchQueue.global(qos: .userInitiated).async {
      let maximum = 32 * 1024 * 1024
      var buffer = [UInt8](repeating: 0, count: 64 * 1024)
      var line = Data()
      var oversized = false
      while true {
        let n = buffer.withUnsafeMutableBytes { Darwin.read(STDIN_FILENO, $0.baseAddress, $0.count) }
        if n < 0 && errno == EINTR { continue }
        if n <= 0 { break }
        var start = 0
        while start < n {
          let end = buffer[start..<n].firstIndex(of: 0x0a) ?? n
          if !oversized {
            if end - start <= maximum - line.count {
              line.append(contentsOf: buffer[start..<end])
            } else {
              oversized = true
              line.removeAll(keepingCapacity: false)
              self.queue.sync { self.failure(nil, -32600, "MCPメッセージは32 MiB以内に分けてください。") }
            }
          }
          if end < n {
            if !oversized { self.queue.sync { self.receive(line) } }
            line.removeAll(keepingCapacity: false)
            oversized = false
          }
          start = end + 1
        }
      }
      self.queue.sync {
        // Closing stdin is the stdio client's shutdown signal. Do not start a
        // queued export or publish one already in preparation after disconnect.
        self.closed = true
        self.pending.removeAll()
        self.active?.cancellation.cancel()
        self.runNext()
      }
    }
  }

  private func receive(_ line: Data) {
    guard !line.isEmpty else { return }
    guard let json = try? JSONSerialization.jsonObject(with: line, options: .fragmentsAllowed) else {
      failure(nil, -32700, "Invalid JSON")
      return
    }
    guard let msg = json as? Object, msg["jsonrpc"] as? String == "2.0",
      let method = msg["method"] as? String, !method.isEmpty
    else { failure(nil, -32600, "Invalid JSON-RPC request"); return }
    let params = msg["params"] as? Object ?? [:]
    guard let rawID = msg["id"] else {
      if method == "notifications/initialized", legacyVersion != nil { legacyReady = true }
      if method == "notifications/cancelled", let id = Self.requestID(params["requestId"]) {
        pending.removeAll { $0.id == id }
        if active?.id == id { active?.cancellation.cancel() }
      }
      return
    }
    guard let id = Self.requestID(rawID) else { failure(nil, -32600, "Invalid request ID"); return }
    guard msg["params"] == nil || msg["params"] is Object else {
      failure(id, -32602, "Expected an object in params")
      return
    }
    if active?.id == id || pending.contains(where: { $0.id == id }) {
      failure(id, -32600, "Request ID already in use")
      return
    }
    if method == "initialize" {
      guard legacyVersion == nil, let requested = params["protocolVersion"] as? String else {
        failure(id, -32602, "Invalid initialization")
        return
      }
      let version = Self.legacy.contains(requested) ? requested : Self.legacy[0]
      legacyVersion = version
      reply(id, ["protocolVersion": version, "serverInfo": serverInfo, "capabilities": capabilities,
                 "instructions": instructions], version)
      return
    }
    let meta = params["_meta"] as? Object ?? [:]
    let versionKey = "io.modelcontextprotocol/protocolVersion"
    let version: String
    if let declared = meta[versionKey] as? String {
      guard declared == Self.modern else {
        failure(id, -32022, "Unsupported protocol version",
                ["supported": [Self.modern] + Self.legacy, "requested": declared])
        return
      }
      guard meta["io.modelcontextprotocol/clientCapabilities"] is Object else {
        failure(id, -32602, "Missing client capabilities")
        return
      }
      version = declared
    } else if method == "ping", legacyVersion == nil {
      reply(id, [:], Self.legacy[0])
      return
    } else {
      guard let negotiated = legacyVersion, legacyReady || method == "ping" else {
        failure(id, -32602, "Initialize first or include MCP protocol metadata")
        return
      }
      version = negotiated
    }
    switch method {
    case "server/discover" where version == Self.modern:
      reply(id, ["supportedVersions": [Self.modern] + Self.legacy,
                 "capabilities": capabilities, "instructions": instructions], version)
    case "ping": reply(id, [:], version)
    case "tools/list", "resources/list", "resources/templates/list":
      guard params["cursor"] == nil else { failure(id, -32602, "Invalid cursor"); return }
      if method == "tools/list" {
        reply(id, ["tools": tools], version)
      } else {
        // Exported documents are addressed by the URI returned when the user creates them.
        reply(id, [method == "resources/list" ? "resources" : "resourceTemplates": []], version)
      }
    case "tools/call":
      guard let name = params["name"] as? String, let schema = schemas[name] else {
        failure(id, -32602, "Unknown tool")
        return
      }
      guard let args = (params["arguments"] ?? Object()) as? Object else {
        failure(id, -32602, "Expected an object in arguments")
        return
      }
      do {
        try Self.validate(args, schema, root: schema, path: name)
      } catch {
        toolError(id, version, error.localizedDescription)
        return
      }
      guard pending.count < 16, pending.reduce(line.count, { $0 + $1.byteCount }) <= 64 * 1024 * 1024 else {
        toolError(id, version, "ほかの処理が終わってから、もう一度お試しください。")
        return
      }
      pending.append(Call(id, name, args, version, line.count))
      runNext()
    case "resources/read":
      guard let uri = params["uri"] as? String, let artifact = artifacts[uri] else {
        failure(id, version == Self.modern ? -32602 : -32002, "この接続で出力した資料のURIを指定してください。")
        return
      }
      do {
        let blob = try artifact.read().base64EncodedString()
        reply(id, ["contents": [["uri": uri, "mimeType": artifact.mime, "blob": blob]]], version)
      } catch { failure(id, -32603, error.localizedDescription) }
    default: failure(id, -32601, "Method not found")
    }
  }

  private func runNext() {
    guard active == nil else { return }
    if pending.isEmpty {
      if closed { exit(EXIT_SUCCESS) }
      return
    }
    let call = pending.removeFirst()
    active = call
    DispatchQueue.main.async {
      self.handler(call.name, call.arguments, call.cancellation) { result in
        self.queue.async {
          guard self.active === call else { return }
          if (try? call.cancellation.check()) != nil {
            switch result {
            case .success(let value): self.toolReply(call, value)
            case .failure(let error): self.toolError(call.id, call.version, error.localizedDescription)
            }
          }
          self.active = nil
          self.runNext()
        }
      }
    }
  }

  private func toolReply(_ call: Call, _ result: Object) {
    do {
      var output = result
      let structured = call.version >= "2025-06-18"
      var links: [Object] = []
      if call.name == "export_application", let entries = result["artifacts"] as? [Object] {
        let files = try entries.map(Artifact.init)
        output["artifacts"] = zip(entries, files).map { entry, artifact in
          var item = entry
          item["uri"] = artifact.url.absoluteString
          artifacts[artifact.url.absoluteString] = artifact
          if structured {
            links.append(["type": "resource_link", "uri": artifact.url.absoluteString,
                          "name": artifact.url.lastPathComponent, "mimeType": artifact.mime])
          }
          return item
        }
      }
      let text = String(decoding: try jsonData(output), as: UTF8.self)
      var value: Object = ["content": [["type": "text", "text": text]] + links, "isError": false]
      if structured { value["structuredContent"] = output }
      reply(call.id, value, call.version)
    } catch { toolError(call.id, call.version, error.localizedDescription) }
  }

  private func toolError(_ id: AnyHashable, _ version: String, _ message: String) {
    reply(id, ["isError": true, "content": [["type": "text", "text": message]]], version)
  }

  private func reply(_ id: AnyHashable, _ result: Object, _ version: String) {
    var fields = result
    if version == Self.modern {
      fields["resultType"] = "complete"
      fields["_meta"] = ["io.modelcontextprotocol/serverInfo": serverInfo]
    }
    write(["jsonrpc": "2.0", "id": id.base, "result": fields])
  }

  private func failure(_ id: AnyHashable?, _ code: Int, _ message: String, _ data: Object? = nil) {
    var error: Object = ["code": code, "message": message]
    error["data"] = data
    write(["jsonrpc": "2.0", "id": id?.base ?? NSNull(), "error": error])
  }

  private func write(_ message: Object) {
    do {
      var data = try JSONSerialization.data(withJSONObject: message, options: .withoutEscapingSlashes)
      data.append(0x0a)
      try FileHandle.standardOutput.write(contentsOf: data)
    } catch {
      FileHandle.standardError.write(Data("PermitKit MCP: output stream unavailable.\n".utf8))
      exit(EXIT_FAILURE)
    }
  }

  private static func requestID(_ raw: Any?) -> AnyHashable? {
    if let string = raw as? String { return AnyHashable(string) }
    if let n = raw as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
      n.doubleValue.rounded() == n.doubleValue { return AnyHashable(n) }
    return nil
  }

  // The catalog is bundled with the app. Its local schemas use this subset of JSON Schema.
  private static func validate(_ value: Any, _ schema: Object, root: Object, path: String) throws {
    if let ref = schema["$ref"] as? String {
      let prefix = "#/$defs/"
      guard ref.hasPrefix(prefix), let definitions = root["$defs"] as? Object,
        let target = definitions[String(ref.dropFirst(prefix.count))] as? Object
      else { throw Failure("MCPツール定義に不明な項目があります。") }
      try validate(value, target, root: root, path: path)
    }
    let issue = Failure("\(path) の入力がツールの指定形式と一致しません。")
    if let values = schema["enum"] as? NSArray, !values.contains(value) { throw issue }
    switch schema["type"] as? String {
    case "object":
      guard let object = value as? Object else { throw issue }
      for key in schema["required"] as? [String] ?? [] where object[key] == nil {
        throw Failure("\(path).\(key) を指定してください。")
      }
      let properties = schema["properties"] as? [String: Object] ?? [:]
      for (key, child) in object {
        if let spec = properties[key] {
          try validate(child, spec, root: root, path: "\(path).\(key)")
        } else if schema["additionalProperties"] as? Bool == false {
          throw Failure("\(path) に「\(key)」という入力欄はありません。")
        }
      }
    case "array":
      guard let items = value as? [Any],
        (schema["minItems"] as? Int ?? 0)...(schema["maxItems"] as? Int ?? Int.max) ~= items.count
      else { throw issue }
      if let item = schema["items"] as? Object {
        for (index, child) in items.enumerated() {
          try validate(child, item, root: root, path: "\(path)[\(index)]")
        }
      }
    case "string":
      guard let string = value as? String,
        (schema["minLength"] as? Int ?? 0)...(schema["maxLength"] as? Int ?? Int.max) ~= string.unicodeScalars.count
      else { throw issue }
      if let pattern = schema["pattern"] as? String,
        string.range(of: pattern, options: .regularExpression) == nil { throw issue }
    case "number", "integer":
      guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite,
        (schema["minimum"] as? Double ?? -.infinity)...(schema["maximum"] as? Double ?? .infinity) ~= n.doubleValue,
        schema["type"] as? String != "integer" || n.doubleValue.rounded() == n.doubleValue
      else { throw issue }
    case "boolean":
      guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { throw issue }
    case "null":
      guard value is NSNull else { throw issue }
    default: break
    }
  }

  private struct Artifact {
    let url: URL
    let mime: String
    let identity: stat

    init(_ entry: Object) throws {
      guard let path = entry["path"] as? String, path.hasPrefix("/") else {
        throw Failure("出力資料のファイル名を確認できません。")
      }
      url = URL(fileURLWithPath: path, isDirectory: false)
      guard let type = [
        "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ][url.pathExtension.lowercased()] else { throw Failure("出力資料の形式を確認できません。") }
      mime = type
      var info = stat()
      guard lstat(url.path, &info) == 0, info.st_mode & S_IFMT == S_IFREG else {
        throw Failure("出力資料が見つかりません。")
      }
      identity = info
    }

    func read() throws -> Data {
      let descriptor = open(url.path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
      guard descriptor >= 0 else { throw Failure("出力資料を開けません。") }
      let file = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
      var info = stat()
      func verifyIdentity() throws {
        guard fstat(descriptor, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
          info.st_dev == identity.st_dev, info.st_ino == identity.st_ino,
          info.st_size == identity.st_size, info.st_mtimespec.tv_sec == identity.st_mtimespec.tv_sec,
          info.st_mtimespec.tv_nsec == identity.st_mtimespec.tv_nsec,
          info.st_ctimespec.tv_sec == identity.st_ctimespec.tv_sec,
          info.st_ctimespec.tv_nsec == identity.st_ctimespec.tv_nsec
        else { throw Failure("出力後に資料が変更されています。保存先のファイルを確認してください。") }
      }
      try verifyIdentity()
      guard info.st_size <= 64 * 1024 * 1024 else { throw Failure("64 MiBを超える資料は保存先のファイルをお使いください。") }
      let expectedSize = Int(info.st_size)
      var data = Data(capacity: expectedSize)
      while data.count < expectedSize {
        let size = min(1024 * 1024, expectedSize - data.count)
        guard let part = try file.read(upToCount: size), !part.isEmpty else {
          throw Failure("出力資料を最後まで読み取れません。")
        }
        data.append(part)
      }
      try verifyIdentity()
      return data
    }
  }
}
