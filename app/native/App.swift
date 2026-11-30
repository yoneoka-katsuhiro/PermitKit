import Cocoa
import UniformTypeIdentifiers
import WebKit

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuItemValidation, WKUIDelegate,
  WKNavigationDelegate, WKScriptMessageHandlerWithReply
{
  let isMCP = CommandLine.arguments.dropFirst().contains("--mcp")
  var mcpServer: MCPServer?
  private var mcpCall: MCPCallCancellation?
  var automation: MCPAutomation?
  var window: NSWindow!
  var web: WKWebView!
  var workspace: Workspace!
  let terrainTiles = TerrainTiles.applicationStore()
  var chrome: WorkspaceChrome!
  let queue = DispatchQueue(label: "jp.parkmit.workspace", qos: .userInitiated)
  var finishedClosing = false
  var contextSelection = -1
  @objc private func selectContextAction(_ sender: NSMenuItem) { contextSelection = sender.tag }
  var ready = false
  var pendingFile: URL?
  var recordingTermination = false

  func applicationDidFinishLaunching(_ notification: Notification) {
    let resources = Bundle.main.resourceURL!
    let parent = Bundle.main.bundleURL.deletingLastPathComponent()
    var library = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("Parkmit")
    let candidates = [
      resources.appendingPathComponent("ParkData", isDirectory: true),
      parent, parent.deletingLastPathComponent(),
    ]
    var defaultProjectParent: URL?
    #if PARKMIT_QA
      if let s = ProcessInfo.processInfo.environment["PARKMIT_TEST_HOME"] {
        library = URL(fileURLWithPath: s)
        defaultProjectParent = library
      }
    #endif
    do {
      workspace = try Workspace(
        support: library, resources: resources, candidates: candidates,
        defaultProjectParent: defaultProjectParent, recoverHistory: !isMCP)
      if isMCP {
        func directory(_ key: String, fallback: URL) throws -> URL {
          guard let path = ProcessInfo.processInfo.environment[key] else { return fallback }
          guard path.hasPrefix("/") else { throw Failure("\(key) には絶対パスを指定してください。") }
          return URL(fileURLWithPath: path, isDirectory: true)
        }
        let output = try directory("PERMITKIT_OUTPUT_DIR", fallback:
          workspace.projectParent(for: nil).appendingPathComponent("AI作成"))
        let photos = try directory("PERMITKIT_PHOTO_DIR", fallback:
          fm.urls(for: .picturesDirectory, in: .userDomainMask)[0].appendingPathComponent("PermitKit"))
        automation = MCPAutomation(workspace: workspace, outputRoot: output, photoRoot: photos)
        mcpServer = try MCPServer(handler: handleMCP)
      }
    } catch {
      if isMCP { exitMCP(error.localizedDescription) }
      #if PARKMIT_QA
        print(error)
        exit(1)
      #else
        NSAlert(error: error).runModal()
        NSApp.terminate(nil)
        return
      #endif
    }
    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = .nonPersistent()
    cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "parkmit")
    web = WKWebView(frame: .zero, configuration: cfg)
    web.uiDelegate = self
    web.navigationDelegate = self
    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1180, height: 800),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false
    )
    window.title = "PermitKit"
    window.minSize = NSSize(width: 810, height: 565)
    window.center()
    window.delegate = self
    if isMCP {
      window.contentView = web
      window.isExcludedFromWindowsMenu = true
      let ui = resources.appendingPathComponent("ui")
      web.loadFileURL(ui.appendingPathComponent("index.html"), allowingReadAccessTo: ui)
      DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
        if let self, !self.ready { self.exitMCP("MCP用の書類出力機能を起動できませんでした。") }
      }
      return
    }
    chrome = WorkspaceChrome(window: window, web: web) { [weak self] action in self?.command(action) }
    window.setContentSize(NSSize(width: 1160, height: 740))
    window.center()
    #if !PARKMIT_QA
      window.setFrameAutosaveName("Parkmit workspace")
    #endif
    window.appearance = NSAppearance(named: .aqua)
    window.contentView?.layoutSubtreeIfNeeded()
    if UserDefaults.standard.object(forKey: "NSSplitView Subview Frames Parkmit sidebar") == nil {
      chrome.split.splitView.setPosition(224, ofDividerAt: 0)
    }
    menus()
    let ui = resources.appendingPathComponent("ui")
    web.loadFileURL(ui.appendingPathComponent("index.html"), allowingReadAccessTo: ui)
    #if PARKMIT_QA
      DispatchQueue.main.asyncAfter(deadline: .now() + 120) {
        print("UI verification timed out")
        exit(1)
      }
    #endif
    #if !PARKMIT_QA
      window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
    #endif
  }
  private func exitMCP(_ message: String) -> Never {
    FileHandle.standardError.write(Data(("PermitKit: " + message + "\n").utf8))
    exit(1)
  }

  private func handleMCP(_ name: String, _ arguments: Object, _ cancellation: MCPCallCancellation,
    completion: @escaping (Result<Object, Error>) -> Void) {
    guard let automation else { completion(.failure(Failure("MCPモードを起動してください。"))); return }
    mcpCall = cancellation
    func finish(_ result: Result<Object, Error>) {
      automation.finish()
      DispatchQueue.main.async {
        self.mcpCall = nil
        completion(result)
      }
    }
    queue.async {
      do {
        if let result = try automation.begin(name, arguments: arguments, cancellation: cancellation) {
          finish(.success(result))
          return
        }
      } catch {
        finish(.failure(error))
        return
      }
      DispatchQueue.main.async {
        self.web.callAsyncJavaScript("return await window.permitkitMCP(name, args)",
          arguments: ["name": name, "args": arguments], in: nil, in: .page) { reply in
            self.queue.async {
              switch reply {
              case .success(let value):
                if let result = value as? Object { finish(.success(result)) }
                else { finish(.failure(Failure("MCPツールの結果を読み取れません。"))) }
              case .failure(let error):
                // WebKit puts a rejected Promise's message in the JavaScript error details.
                let details = (error as NSError).userInfo
                let message = details["WKJavaScriptExceptionMessage"] as? String
                  ?? details["WKJavaScriptAsyncFunctionRejectionReason"] as? String
                finish(.failure(Failure(message ?? error.localizedDescription)))
              }
            }
        }
      }
    }
  }
  func application(_ sender: NSApplication, open urls: [URL]) {
    guard !isMCP, let url = urls.first(where: { ProjectDocument.extensions.contains($0.pathExtension.lowercased()) }) else { return }
    pendingFile = url
    if ready { command("openPending") }
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    if finishedClosing { return true }
    NSApp.terminate(nil)
    return false
  }
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if finishedClosing || !ready { return .terminateNow }
    if !recordingTermination {
      recordingTermination = true
      web.callAsyncJavaScript(
        "return await window.parkmitFlush()", arguments: [:], in: nil, in: .page
      ) { result in
        self.recordingTermination = false
        switch result {
        case .success:
          self.finishedClosing = true
          sender.reply(toApplicationShouldTerminate: true)
        case .failure(let error):
          let a = NSAlert()
          a.messageText = "変更内容を保存できませんでした"
          a.informativeText = error.localizedDescription
          a.addButton(withTitle: "編集に戻る")
          a.addButton(withTitle: "保存せず終了")
          let quit = a.runModal() == .alertSecondButtonReturn
          self.finishedClosing = quit
          sender.reply(toApplicationShouldTerminate: quit)
        }
      }
    }
    return .terminateLater
  }
  func command(_ name: String) {
    web?.callAsyncJavaScript(
      "return await window.parkmitCommand(name).catch(report)", arguments: ["name": name], in: nil,
      in: .page
    ) { _ in }
  }
  @objc func action(_ sender: NSMenuItem) {
    if let c = sender.representedObject as? String { command(c) }
  }
  func validateMenuItem(_ item: NSMenuItem) -> Bool {
    guard let cmd = item.representedObject as? String else { return true }
    if cmd.hasPrefix("nav:") || ["close", "save", "backup", "restore", "output", "folder"].contains(cmd) {
      return chrome?.hasProject == true
    }
    return true
  }
  func menus() {
    let bar = NSMenu()
    func submenu(_ name: String) -> NSMenu {
      let item = NSMenuItem()
      bar.addItem(item)
      let m = NSMenu(title: name)
      item.submenu = m
      return m
    }
    func item(
      _ m: NSMenu, _ title: String, _ cmd: String, _ key: String = "",
      _ mods: NSEvent.ModifierFlags = [.command]
    ) {
      let i = NSMenuItem(title: title, action: #selector(action(_:)), keyEquivalent: key)
      i.target = self
      i.representedObject = cmd
      i.keyEquivalentModifierMask = mods
      m.addItem(i)
    }
    let app = submenu("PermitKit")
    app.addItem(
      withTitle: "PermitKitについて", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
      keyEquivalent: "")
    app.addItem(.separator())
    app.addItem(
      withTitle: "PermitKitを隠す", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    app.addItem(
      withTitle: "ほかを隠す", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h"
    ).keyEquivalentModifierMask = [.command, .option]
    app.addItem(withTitle: "すべてを表示", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
    app.addItem(.separator())
    app.addItem(
      withTitle: "PermitKitを終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let file = submenu("File")
    item(file, "新規プロジェクト…", "new", "n")
    item(file, "プロジェクトを開く…", "open", "o")
    item(file, "最近使ったプロジェクト", "home", "0")
    item(file, "継続調査として複製…", "duplicate", "d", [.command, .shift])
    file.addItem(.separator())
    item(file, "プロジェクトを閉じる", "close", "w")
    item(file, "保存", "save", "s")
    item(file, "バックアップを書き出す…", "backup")
    item(file, "直前の保存状態に戻す…", "restore")
    item(file, "確認と出力", "output", "e", [.command, .shift])
    item(file, "プロジェクトをFinderで表示", "folder")
    file.addItem(.separator())
    item(file, "公園データを選ぶ…", "data")
    let edit = submenu("Edit")
    item(edit, "取り消す", "undo", "z")
    item(edit, "やり直す", "redo", "z", [.command, .shift])
    edit.addItem(.separator())
    for (t, s, k) in [
      ("カット", "cut:", "x"), ("コピー", "copy:", "c"), ("ペースト", "paste:", "v"),
      ("すべて選択", "selectAll:", "a"),
    ] { edit.addItem(withTitle: t, action: Selector(s), keyEquivalent: k) }
    edit.addItem(.separator())
    item(edit, "検索", "find", "f")
    let navigation = NSMenu(title: "移動")
    let navigationItem = edit.addItem(withTitle: navigation.title, action: nil, keyEquivalent: "")
    navigationItem.submenu = navigation
    for (i, (route, title)) in [
      ("overview", "調査概要"), ("map", "調査地点"), ("species", "採取内容・種リスト"),
      ("collectors", "採取者名簿"), ("people", "申請者・担当者"), ("output", "確認と出力"),
    ].enumerated() {
      item(navigation, title, "nav:" + route, String(i + 1))
    }
    let sidebar = edit.addItem(withTitle: "サイドバーを表示／非表示",
      action: #selector(NSSplitViewController.toggleSidebar(_:)), keyEquivalent: "s")
    sidebar.target = chrome.split
    sidebar.keyEquivalentModifierMask = [.control, .command]
    let help = submenu("Help")
    item(help, "PermitKitの使い方", "help", "?")
    item(help, "AIアプリとの接続…", "mcpSettings")
    item(help, "資料の出典とライセンス", "sources")
    NSApp.helpMenu = help
    NSApp.mainMenu = bar
  }
  func choose(
    directory: Bool = false, types: [UTType] = [], multiple: Bool = false,
    initialFolder: URL? = nil, message: String
  ) -> [URL] {
    if isMCP { return [] }
    #if PARKMIT_QA
      return []
    #else
      let p = NSOpenPanel()
      p.canChooseDirectories = directory
      p.canChooseFiles = !directory
      p.canCreateDirectories = directory
      p.allowsMultipleSelection = multiple
      p.message = message
      if let initialFolder {
        p.directoryURL = fm.fileExists(atPath: initialFolder.path)
          ? initialFolder : initialFolder.deletingLastPathComponent()
      }
      if !types.isEmpty { p.allowedContentTypes = types }
      return p.runModal() == .OK ? p.urls : []
    #endif
  }
  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    let urls = choose(multiple: parameters.allowsMultipleSelection, message: "取り込むファイルを選んでください。")
    completionHandler(urls.isEmpty ? nil : urls)
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else {
      decisionHandler(.cancel)
      return
    }
    #if PARKMIT_QA
      if !isMCP { print("WebKit navigation", url.lastPathComponent); fflush(stdout) }
    #endif
    if url.isFileURL
      && url.resolvingSymlinksInPath().standardizedFileURL.path.hasPrefix(
        workspace.resources.appendingPathComponent("ui").resolvingSymlinksInPath()
          .standardizedFileURL.path + "/")
    {
      decisionHandler(.allow)
    } else {
      if !isMCP && action.navigationType == .linkActivated && url.scheme == "https" {
        NSWorkspace.shared.open(url)
      }
      decisionHandler(.cancel)
    }
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if isMCP { return }
    #if PARKMIT_QA
      print("WebKit content loaded")
      fflush(stdout)
      if let path = ProcessInfo.processInfo.environment["PARKMIT_TEST_SCRIPT"] {
        precondition(
          !window.isVisible && !window.isKeyWindow && NSApp.activationPolicy() == .prohibited,
          "Verification must be offscreen")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
          do {
            let js = try String(contentsOfFile: path, encoding: .utf8)
            webView.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { result in
              switch result {
              case .success(let value):
                print(value)
                exit(0)
              case .failure(let e):
                FileHandle.standardError.write(Data("\(e)\n".utf8))
                exit(1)
              }
            }
          } catch {
            print(error)
            exit(1)
          }
        }
      }
    #endif
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if isMCP { exitMCP("書類作成プロセスが終了しました。接続を開き直して同じrequestIdで再試行できます。") }
    ready = false
    pendingFile = workspace.manifest
    webView.reload()
  }

  func userContentController(
    _ c: WKUserContentController, didReceive msg: WKScriptMessage,
    replyHandler: @escaping (Any?, String?) -> Void
  ) {
    guard msg.frameInfo.isMainFrame, msg.frameInfo.request.url?.isFileURL == true,
      let body = msg.body as? Object, let name = body["action"] as? String
    else {
      replyHandler(nil, "Request rejected")
      return
    }
    let p = body["payload"] as? Object ?? [:]
    if isMCP {
      do { try mcpCall?.check() } catch { replyHandler(nil, error.localizedDescription); return }
      if name == "startupFailure" { exitMCP(p["message"] as? String ?? "初期化に失敗しました。") }
      let allowed = ["init", "ready", "map", "classify", "species", "fernDistribution", "nearbyFernMeshes",
        "mcpExport", "mcpPeople", "mcpBoundary", "mcpPhoto", "image", "template", "speciesWorkbook", "terrainTile"]
      guard allowed.contains(name) else { replyHandler(nil, "MCPから実行できない操作です。"); return }
    }
    do {
      var target: URL?
      switch name {
      #if PARKMIT_QA
        case let restrictedAction
        where ["clipboard", "saveCSV", "showRecent", "reveal", "openExport", "pdf"].contains(restrictedAction):
          // The QA bundle must never present a system panel, open Finder or change the pasteboard.
          replyHandler(NSNull(), nil)
          return
        case "testLog":
          print(p["text"] ?? "")
          fflush(stdout)
          replyHandler(true, nil)
          return
        case "testSidebar":
          replyHandler(chrome.sidebarState(), nil)
          return
        case "testSnapshot":
          let panel = ["map", "library", "distribution"].first(where: { p[$0] as? Bool == true }) ?? "home"
          let file = workspace.support.appendingPathComponent(panel + ".png")
          web.takeSnapshot(with: nil) { img, error in
            guard let img = img, let frame = self.window.contentView?.superview,
              let bitmap = frame.bitmapImageRepForCachingDisplay(in: frame.bounds)
            else {
              replyHandler(nil, error?.localizedDescription ?? "snapshot")
              return
            }
            frame.cacheDisplay(in: frame.bounds, to: bitmap)
            let native = NSImage(size: frame.bounds.size)
            native.addRepresentation(bitmap)
            let target = self.web.convert(self.web.bounds, to: frame)
            let output = NSImage(size: frame.bounds.size, flipped: frame.isFlipped) { _ in
              native.draw(
                in: frame.bounds, from: .zero, operation: .copy, fraction: 1, respectFlipped: true,
                hints: nil)
              img.draw(
                in: target, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true,
                hints: nil)
              return true
            }
            guard let tiff = output.tiffRepresentation,
              let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:])
            else {
              replyHandler(nil, "snapshot")
              return
            }
            do {
              try png.write(to: file)
              replyHandler(true, nil)
            } catch { replyHandler(nil, error.localizedDescription) }
          }
          return
        case "testPDF":
          let dir = try workspace.outputURL(p["batch"] as? String ?? "")
          let src = dir.appendingPathComponent(try workspace.leaf(p["file"] as? String ?? ""))
          let dest = workspace.support.appendingPathComponent("annex.pdf")
          queue.async {
            do {
              try exportAnnexPDF(source: src, destination: dest)
              DispatchQueue.main.async { replyHandler(true, nil) }
            } catch { DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) } }
          }
          return
      #endif
      case "offlineTerrainPlan":
        guard let raw = p["ranges"] as? [[String: Int]], (1...64).contains(raw.count)
        else { throw Failure("保存する地図の範囲を選んでください。") }
        let ranges = try raw.map(TerrainRange.init)
        Task { @MainActor in
          replyHandler(await self.terrainTiles.offlinePlan(ranges: ranges).response, nil)
        }
        return
      case "terrainTile", "saveOfflineTerrainTile":
        guard let z = p["z"] as? Int, let x = p["x"] as? Int, let y = p["y"] as? Int
        else { throw Failure("地理院タイルの座標を確認してください。") }
        let savedOnly = p["savedOnly"] as? Bool == true
        let allowParent = p["allowParent"] as? Bool == true
        Task { @MainActor in
          do {
            if name == "saveOfflineTerrainTile" {
              if let count = try await self.terrainTiles.saveOffline(zoom: z, x: x, y: y) {
                replyHandler(["bytes": count], nil)
              } else {
                replyHandler(["unavailable": true], nil)
              }
            } else {
              let tile = try await self.terrainTiles.get(
                zoom: z, x: x, y: y, savedOnly: savedOnly, allowParent: allowParent)
              replyHandler(["image": "data:image/png;base64," + tile.png.base64EncodedString(),
                "stored": tile.stored, "durable": tile.durable, "sourceZoom": tile.sourceZoom] as Object, nil)
            }
          } catch { replyHandler(nil, error.localizedDescription) }
        }
        return
      case "ready":
        if isMCP && !ready { mcpServer?.start() }
        ready = true
        replyHandler(pendingFile != nil, nil)
        return
      case "contextMenu":
        guard let labels = p["labels"] as? [String], !labels.isEmpty else {
          replyHandler(-1, nil)
          return
        }
        #if PARKMIT_QA
          replyHandler("offscreen", nil)
        #else
          let menu = NSMenu()
          for (i, label) in labels.enumerated() {
            let item = NSMenuItem(
              title: label, action: #selector(selectContextAction(_:)), keyEquivalent: "")
            item.tag = i
            item.target = self
            menu.addItem(item)
          }
          let x = p["x"] as? Double ?? 0
          let y = p["y"] as? Double ?? 0
          contextSelection = -1
          menu.popUp(
            positioning: nil, at: NSPoint(x: x, y: web.isFlipped ? y : web.bounds.height - y),
            in: web)
          replyHandler(contextSelection, nil)
        #endif
        return
      case "navigation":
        chrome.update(p)
        replyHandler(true, nil)
        return
      case "title":
        window.title = p["title"] as? String ?? "PermitKit"
        replyHandler(true, nil)
        return
      case "clipboard":
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(p["text"] as? String ?? "", forType: .string)
        replyHandler(true, nil)
        return
      case "chooseProjectParent":
        let folder = (p["currentPath"] as? String).map { URL(fileURLWithPath: $0, isDirectory: true) }
        target = choose(
          directory: true, initialFolder: folder, message: "これから作る調査を保存するフォルダを選んでください。"
        ).first
        if target == nil {
          replyHandler(NSNull(), nil)
          return
        }
      case "chooseData", "backup":
        #if PARKMIT_QA
          if name == "backup",
            let test = ProcessInfo.processInfo.environment["PARKMIT_TEST_HOME"]
          {
            target = URL(fileURLWithPath: test)
          }
        #endif
        if target == nil {
          target =
            choose(
              directory: true,
              message: name == "backup"
                ? "編集中の調査、写真、出力済みの書類のコピーを保存する場所を選んでください。"
                : "「全国共通」と公園別資料を含むフォルダを選んでください。"
            ).first
        }
        if target == nil {
          replyHandler(NSNull(), nil)
          return
        }
      case "importFernDistribution":
        #if PARKMIT_QA
          if let path = ProcessInfo.processInfo.environment["PARKMIT_TEST_FERN_CSV"] {
            target = URL(fileURLWithPath: path)
          }
        #else
          target = choose(
            types: [.commaSeparatedText],
            message: "海老原・Nittaの分布資料からダウンロードした ESM2.csv を選んでください。"
          ).first
        #endif
        if target == nil {
          replyHandler(NSNull(), nil)
          return
        }
      case "open", "openPending":
        if name == "openPending" {
          target = pendingFile
          pendingFile = nil
        } else {
          target =
            choose(
              types: [UTType(exportedAs: "jp.parkmit.project", conformingTo: .json)],
              message: "調査フォルダ内のプロジェクトファイルを選んでください。"
            ).first
        }
        if target == nil {
          replyHandler(NSNull(), nil)
          return
        }
      case "saveCSV":
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "PermitKit_種リスト.csv"
        panel.allowedContentTypes = [.commaSeparatedText]
        if panel.runModal() == .OK, let url = panel.url {
          try Data(("\u{feff}" + (p["text"] as? String ?? "")).utf8).write(
            to: url, options: .atomic)
        }
        replyHandler(true, nil)
        return
      case "showRecent":
        guard
          let record = workspace.histories().first(where: {
            $0["id"] as? String == p["id"] as? String
          }), let path = record["path"] as? String
        else { throw Failure("プロジェクトの場所を確認してください。") }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
        replyHandler(true, nil)
        return
      case "showParkDataSources":
        let root = try workspace.requireData().root
        let guide = root.appendingPathComponent("データの使い方.md")
        guard fm.fileExists(atPath: guide.path) else { throw Failure("この公園データに出典の説明書がありません。") }
        NSWorkspace.shared.activateFileViewerSelecting([guide])
        replyHandler(true, nil)
        return
      case "openExport":
        let folder = try workspace.outputURL(p["batch"] as? String ?? "")
        let file = folder.appendingPathComponent(try workspace.leaf(p["file"] as? String ?? ""))
        guard ["docx", "xlsx", "pptx"].contains(file.pathExtension),
          fm.fileExists(atPath: file.path), NSWorkspace.shared.open(file)
        else { throw Failure("書類を開けません。保存フォルダでファイルを確認してください。") }
        replyHandler(true, nil)
        return
      case "reveal":
        let dir =
          try (p["batch"] as? String).map { try workspace.outputURL($0) } ?? workspace.current()
        if let names = p["files"] as? [String], !names.isEmpty {
          let urls = try names.map { dir.appendingPathComponent(try workspace.leaf($0)) }
          NSWorkspace.shared.activateFileViewerSelecting(urls)
        } else {
          NSWorkspace.shared.open(dir)
        }
        replyHandler(true, nil)
        return
      case "composeMail":
        queue.async {
          let attachments = Result {
            try self.workspace.mailAttachments(projectID: p["projectID"] as? String ?? "",
              batch: p["batch"] as? String ?? "", names: p["files"] as? [String] ?? [])
          }
          DispatchQueue.main.async {
            do { replyHandler(try self.openMailDraft(p, files: attachments.get()), nil) }
            catch { replyHandler(nil, error.localizedDescription) }
          }
        }
        return
      case "pdf":
        let dir = try workspace.outputURL(p["batch"] as? String ?? "")
        let url = dir.appendingPathComponent(try workspace.leaf(p["file"] as? String ?? ""))
        guard url.pathExtension == "docx", fm.fileExists(atPath: url.path)
        else { throw Failure("申請書のWordファイルが見つかりません。保存フォルダで確認してください。") }
        let panel = NSSavePanel()
        panel.directoryURL = dir
        panel.allowedContentTypes = [.pdf]
        panel.nameFieldStringValue = url.deletingPathExtension().lastPathComponent + "_別紙.pdf"
        guard panel.runModal() == .OK, let dest = panel.url else {
          replyHandler(NSNull(), nil)
          return
        }
        queue.async {
          do {
            try exportAnnexPDF(source: url, destination: dest)
            DispatchQueue.main.async { replyHandler(true, nil) }
          } catch { DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) } }
        }
        return
      default: break
      }
      let chosen = target
      queue.async {
        do {
          let value = try self.work(name, p, chosen)
          DispatchQueue.main.async {
            if name == "closeProject" { self.window.title = "PermitKit" }
            replyHandler(value, nil)
          }
        } catch { DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) } }
      }
    } catch { replyHandler(nil, error.localizedDescription) }
  }
  private func openMailDraft(_ p: Object, files: [URL]) throws -> String {
    #if PARKMIT_QA
      // Exercise the real attachment checks without opening a mail app or Finder.
      return "attached"
    #else
      let recipients = (p["to"] as? String ?? "")
        .split(whereSeparator: { ",;、，；".contains($0) || $0.isWhitespace }).map(String.init)
      let subject = p["subject"] as? String ?? ""
      let body = p["body"] as? String ?? ""
      let items: [Any] = [body as NSString] + files.map { $0 as NSURL }
      if let service = NSSharingService(named: .composeEmail), service.canPerform(withItems: items) {
        service.recipients = recipients
        service.subject = subject
        service.perform(withItems: items)
        return "attached"
      }
      var mail = URLComponents()
      mail.scheme = "mailto"
      mail.path = recipients.joined(separator: ",")
      mail.queryItems = [URLQueryItem(name: "subject", value: subject), URLQueryItem(name: "body", value: body)]
      guard let url = mail.url, NSWorkspace.shared.open(url) else {
        throw Failure("メールアプリを開けませんでした。件名と本文をコピーしてお使いください。")
      }
      NSWorkspace.shared.activateFileViewerSelecting(files)
      return "draft"
    #endif
  }
  func work(_ name: String, _ p: Object, _ url: URL?) throws -> Any {
    let w = workspace!
    switch name {
    case "mcpExecutable" where !isMCP:
      return Bundle.main.executableURL?.path ?? ""
    case "mcpPhoto" where isMCP:
      return try automation!.photo(path: p["path"] as? String ?? "", inspect: p["inspect"] as? Bool == true)
    case "mcpPeople" where isMCP:
      return try automation!.people(p["project"] as? String ?? "")
    case "mcpBoundary" where isMCP:
      return try automation!.boundary(project: p["project"] as? String ?? "", site: p["site"] as? String ?? "")
    case "mcpExport" where isMCP:
      return try automation!.publish(p)
    case "init" where isMCP:
      return ["catalog": try w.requireData().catalog(), "history": [], "mcp": true] as Object
    case "init", "chooseData":
      if let u = url { try w.changeData(u) }
      return [
        "catalog": (try? w.dataset?.catalog()) ?? [:], "history": w.histories(),
        "dataPath": w.dataset?.root.path ?? "",
      ] as Object
    case "history": return w.histories()
    case "closeProject":
      try w.closeProject(p["id"] as? String ?? "")
      return true
    case "trashInfo":
      return try w.trashInfo(p["id"] as? String ?? "")
    case "trashProject":
      return try w.trashProject(p["id"] as? String ?? "", folder: p["folder"] as? String ?? "", identity: p["identity"] as? String ?? "")
    case "projectParent": return w.projectParent(for: p["sourceID"] as? String).path
    case "chooseProjectParent":
      guard let url else { return NSNull() }
      try w.changeProjectParent(url)
      return url.path
    case "backup":
      guard let u = url, let project = p["project"] as? Object else {
        throw Failure("プロジェクトを開いてください。")
      }
      return try w.backup(project, to: u)
    case "previous": return try w.previous(p["id"] as? String ?? "")
    case "create":
      guard let project = p["project"] as? Object else { throw Failure("調査名が必要です。") }
      return try w.create(project: project, sourceID: p["sourceID"] as? String)
    case "save":
      guard let project = p["project"] as? Object else { throw Failure("プロジェクトがありません。") }
      try w.save(project)
      return true
    case "recent": return try w.openRecent(p["id"] as? String ?? "")
    case "open", "openPending":
      guard let u = url else { throw Failure("ファイルを選んでください。") }
      return try w.open(u)
    case "map": return try w.requireData().map(p["park"] as? String ?? "")
    case "species": return try w.requireData().species(p["park"] as? String ?? "")
    case "fernDistribution":
      if let data = try FernDistribution.read(resources: w.resources, support: w.support) { return data }
      return NSNull()
    case "importFernDistribution":
      guard let url else { return NSNull() }
      return try FernDistribution.importCSV(url, resources: w.resources, support: w.support)
    case "nearbyFernMeshes": return try w.requireData().nearbyFernMeshes(p)
    case "classify": return try w.requireData().classify(p["points"] as? [[Double]] ?? [])
    case "photo":
      guard let s = p["data"] as? String, let d = Data(base64Encoded: s) else {
        throw Failure("写真を読み取れません。")
      }
      return try w.addImage(d, name: p["name"] as? String ?? "写真")
    case "image": return try w.image(p["key"] as? String ?? "")
    case "speciesWorkbook":
      return try Data(contentsOf: w.resources.appendingPathComponent("templates/species.xlsx"))
        .base64EncodedString()
    case "template":
      let bureau = p["bureau"] as? String ?? ""
      let n =
        p["kind"] as? String == "forest"
        ? (["100", "200", "300", "400", "500", "600"].contains(bureau)
          ? "forest-" + bureau : "forest") : "park"
      return try Data(contentsOf: w.resources.appendingPathComponent("templates/" + n + ".docx"))
        .base64EncodedString()
    case "export": return try w.export(p["files"] as? [Object] ?? [])
    default: throw Failure("未対応の操作です。")
    }
  }
}

@main struct PermitKitMain {
  static func main() {
    let app = NSApplication.shared
    let delegate = App()
    app.delegate = delegate
    #if PARKMIT_QA
      app.setActivationPolicy(.prohibited)
    #else
      app.setActivationPolicy(delegate.isMCP ? .prohibited : .regular)
    #endif
    withExtendedLifetime(delegate) { app.run() }
  }
}
