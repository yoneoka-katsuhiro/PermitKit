import Cocoa
import JavaScriptCore
import PDFKit

private func runTool(_ url: URL, _ args: [String], environment: [String: String] = [:]) throws {
  let task = Process()
  let errors = Pipe()
  task.executableURL = url
  task.arguments = args
  task.standardError = errors
  task.standardOutput = FileHandle.nullDevice
  task.environment = ProcessInfo.processInfo.environment.merging(environment) { _, v in v }
  try task.run()
  let data = errors.fileHandleForReading.readDataToEndOfFile()
  task.waitUntilExit()
  if task.terminationStatus != 0 {
    throw Failure("WordのPDF変換に失敗しました。\n" + (String(data: data, encoding: .utf8) ?? ""))
  }
}
private func officeFonts(in temp: URL, profile: URL) throws -> [String: String] {
  // A headless Office process can have a different font catalogue from the desktop.
  let fonts = profile.appendingPathComponent("user/fonts")
  try fm.createDirectory(at: fonts, withIntermediateDirectories: true)
  let system = URL(fileURLWithPath: "/System/Library/Fonts")
  let wordFonts = URL(fileURLWithPath: "/Applications/Microsoft Word.app/Contents/Resources/DFonts")
  let fontDirs = [
    wordFonts, system, system.appendingPathComponent("Supplemental"),
    URL(fileURLWithPath: "/Library/Fonts"), fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Fonts")
  ]
  // macOS headless renderers need an explicit font catalogue. Link installed Office and
  // Japanese system fonts into this temporary profile. They are never redistributed.
  var linked = Set<String>()
  for dir in fontDirs {
    for file in (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [] {
      let name = file.lastPathComponent.precomposedStringWithCanonicalMapping
      guard ["otf", "ttf", "ttc"].contains(file.pathExtension.lowercased()),
        linked.insert(name.lowercased()).inserted else { continue }
      try fm.createSymbolicLink(at: fonts.appendingPathComponent(name), withDestinationURL: file)
    }
  }
  let encoder = XMLNode.text(withStringValue: fonts.path) as! XMLNode
  let config = temp.appendingPathComponent("fonts.conf")
  let cache = temp.appendingPathComponent("cache")
  let cacheText = (XMLNode.text(withStringValue: cache.path) as! XMLNode).xmlString
  let xml =
    "<fontconfig><dir>" + encoder.xmlString + "</dir><dir>/Library/Fonts</dir><cachedir>"
    + cacheText
    + "</cachedir><alias><family>serif</family><prefer><family>MS Mincho</family><family>Hiragino Mincho ProN</family></prefer></alias></fontconfig>"
  try Data(xml.utf8).write(to: config)
  return [
    "FONTCONFIG_FILE": config.path, "SAL_FONTPATH_PRIVATE": fonts.path,
    "XDG_CACHE_HOME": cache.path,
  ]
}
func exportAnnexPDF(source: URL, destination: URL) throws {
  let temp = fm.temporaryDirectory.appendingPathComponent("PermitKit-" + UUID().uuidString)
  try fm.createDirectory(at: temp, withIntermediateDirectories: true)
  defer { try? fm.removeItem(at: temp) }
  // Work on a copy so an open document, including unsaved Word changes, stays under its owner's control.
  let input = temp.appendingPathComponent("PermitKit-" + UUID().uuidString + ".docx")
  let pdf = input.deletingPathExtension().appendingPathExtension("pdf")
  try fm.copyItem(at: source, to: input)
  let registered = NSWorkspace.shared.urlForApplication(
    withBundleIdentifier: "org.libreoffice.script")
  let offices = [
    registered, URL(fileURLWithPath: "/Applications/LibreOffice.app"),
    fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications/LibreOffice.app"),
  ]
  var lo = offices.compactMap { $0?.appendingPathComponent("Contents/MacOS/soffice") }
  #if PARKMIT_QA
    guard let bin = ProcessInfo.processInfo.environment["PARKMIT_TEST_SOFFICE"],
      fm.isExecutableFile(atPath: bin)
    else { throw Failure("非表示テストにはヘッドレス版LibreOfficeが必要です。") }
    lo = [URL(fileURLWithPath: bin)]
  #endif
  if let exe = lo.first(where: { fm.isExecutableFile(atPath: $0.path) }) {
    let profile = temp.appendingPathComponent("profile")
    try runTool(
      exe,
      [
        "-env:UserInstallation=" + profile.absoluteString, "--headless", "--convert-to", "pdf",
        "--outdir", temp.path, input.path,
      ], environment: try officeFonts(in: temp, profile: profile))
  } else if NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.microsoft.Word") != nil
  {
    let script = """
      on run argv
        set src to POSIX file (item 1 of argv) as text
        set dst to POSIX file (item 2 of argv) as text
        tell application "Microsoft Word"
          open file name src
          set copyDoc to document (item 3 of argv)
          try
            save as copyDoc file name dst file format format PDF
          on error errMessage number errNumber
            close copyDoc saving no
            error errMessage number errNumber
          end try
          close copyDoc saving no
        end tell
      end run
      """
    try runTool(
      URL(fileURLWithPath: "/usr/bin/osascript"),
      ["-e", script, input.path, pdf.path, input.lastPathComponent])
  } else {
    throw Failure(
      "編集済みWordの変換にはMicrosoft WordまたはLibreOfficeを使用します。このMacにどちらかをインストールするか、Wordの印刷機能で別紙のページをPDF保存してください。"
    )
  }
  guard let doc = PDFDocument(url: pdf) else { throw Failure("変換結果を開けませんでした。") }
  var firstPage: Int?
  for i in 0..<doc.pageCount {
    let text = (doc.page(at: i)?.string ?? "").components(separatedBy: .whitespacesAndNewlines)
      .joined()
    if text.contains("調査計画・添付図面") {
      firstPage = i
      break
    }
  }
  guard let firstPage else { throw Failure("「調査計画・添付図面」の見出しが見つかりません。別紙の先頭にこの見出しを残してください。") }
  // Copy the original PDF objects, including Japanese ToUnicode maps and embedded fonts.
  // Drawing pages with PDFKit changes text extraction and may discard annotations.
  let library = Bundle.main.resourceURL!.appendingPathComponent("ui/vendor/pdf-lib.min.js")
  guard let context = JSContext() else { throw Failure("PDFの編集機能を起動できません。") }
  context.evaluateScript("var setTimeout = function (fn) { fn(); return 0 }")
  context.evaluateScript(try String(contentsOf: library, encoding: .utf8))
  context.setObject(
    try Data(contentsOf: pdf).base64EncodedString(), forKeyedSubscript: "input" as NSString)
  context.setObject(firstPage, forKeyedSubscript: "firstPage" as NSString)
  context.evaluateScript(
    """
    (async function () {
      const src = await PDFLib.PDFDocument.load(input, {parseSpeed: Infinity})
      const result = await PDFLib.PDFDocument.create()
      const pages = await result.copyPages(src, src.getPageIndices().slice(firstPage))
      for (const page of pages) result.addPage(page)
      return result.saveAsBase64({objectsPerTick: Infinity})
    })().then(data => { this.output = data }, err => { this.failure = String(err) })
    """)
  guard let encoded = context.objectForKeyedSubscript("output"), encoded.isString,
    let bytes = Data(base64Encoded: encoded.toString())
  else {
    let reason =
      context.exception?.toString() ?? context.objectForKeyedSubscript("failure")?.toString() ?? ""
    throw Failure("別紙のページを取り出せませんでした。 " + reason)
  }
  try bytes.write(to: destination, options: .atomic)
}
