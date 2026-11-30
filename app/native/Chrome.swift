import Cocoa
import WebKit

private final class SidebarEntry: NSObject {
  let key: String
  let label: String
  let icon: String
  let children: [SidebarEntry]
  var detail: String?
  init(_ key: String, _ label: String, _ icon: String = "", _ children: [SidebarEntry] = []) {
    self.key = key
    self.label = label
    self.icon = icon
    self.children = children
  }
}

private final class SidebarOutline: NSOutlineView {
  var menuForEntry: ((String) -> NSMenu?)?
  var openEntry: ((String) -> Void)?
  override func keyDown(with event: NSEvent) {
    if selectedRow >= 0, let entry = item(atRow: selectedRow) as? SidebarEntry,
      entry.key.hasPrefix("recent|")
    {
      if [36, 76].contains(event.keyCode) {
        openEntry?(entry.key)
        return
      }
      if event.keyCode == 49, let menu = menuForEntry?(entry.key) {
        let rect = rect(ofRow: selectedRow)
        menu.popUp(positioning: nil, at: NSPoint(x: rect.minX + 24, y: rect.maxY), in: self)
        return
      }
    }
    super.keyDown(with: event)
  }
  override func menu(for event: NSEvent) -> NSMenu? {
    let hit = row(at: convert(event.locationInWindow, from: nil))
    guard hit >= 0, let entry = item(atRow: hit) as? SidebarEntry else { return nil }
    return menuForEntry?(entry.key)
  }
}

private final class SidebarRow: NSTableRowView {
  override func drawSelection(in dirtyRect: NSRect) {
    NSColor(white: 0.83, alpha: 1).setFill()
    NSBezierPath(roundedRect: bounds.insetBy(dx: 3, dy: 1), xRadius: 4, yRadius: 4).fill()
  }
}

final class WorkspaceChrome: NSObject, NSOutlineViewDataSource, NSOutlineViewDelegate,
  NSToolbarDelegate
{
  let split = NSSplitViewController()
  private let outline = SidebarOutline()
  private let projectTitle = NSTextField(wrappingLabelWithString: "PermitKit")
  private let projectActions = NSButton()
  private var projectID = ""
  var hasProject: Bool { !projectID.isEmpty }
  private weak var window: NSWindow?
  private let send: (String) -> Void
  private var roots: [SidebarEntry] = []
  private var changingSelection = false
  private var structure = ""
  private var sidebarItem: NSSplitViewItem!
  private let symbols = [
    "overview": "doc.text", "map": "map", "species": "leaf", "collectors": "person.2",
    "people": "person.crop.rectangle", "output": "square.and.arrow.up",
  ]

  init(window: NSWindow, web: WKWebView, command: @escaping (String) -> Void) {
    self.window = window
    self.send = command
    super.init()
    let column = NSTableColumn(identifier: .init("sections"))
    outline.addTableColumn(column)
    outline.outlineTableColumn = column
    outline.headerView = nil
    outline.style = .sourceList
    outline.selectionHighlightStyle = .regular
    outline.focusRingType = .none
    outline.rowSizeStyle = .small
    outline.indentationPerLevel = 8
    outline.allowsMultipleSelection = false
    outline.menuForEntry = { [weak self] key in self?.menu(for: key) }
    outline.openEntry = { [weak self] key in self?.send("nav:" + key) }
    outline.delegate = self
    outline.dataSource = self
    outline.target = self
    outline.action = #selector(clickRow(_:))
    outline.setAccessibilityLabel("プロジェクトのナビゲーション")
    let scroller = NSScrollView()
    scroller.documentView = outline
    scroller.hasVerticalScroller = true
    scroller.drawsBackground = false
    outline.backgroundColor = .clear
    let sidebar = NSViewController()
    let container = NSView()
    projectTitle.font = NSFont(name: "Arial Bold", size: 13)
    projectTitle.maximumNumberOfLines = 3
    projectTitle.lineBreakMode = .byTruncatingTail
    projectTitle.addGestureRecognizer(
      NSClickGestureRecognizer(target: self, action: #selector(currentMenu)))
    projectActions.image = NSImage(
      systemSymbolName: "ellipsis.circle", accessibilityDescription: "プロジェクトの操作")
    projectActions.isBordered = false
    projectActions.toolTip = "プロジェクトの操作"
    projectActions.setAccessibilityLabel("プロジェクトの操作")
    projectActions.target = self
    projectActions.action = #selector(currentMenu)
    let header = NSStackView(views: [projectTitle, projectActions])
    header.orientation = .horizontal
    header.spacing = 6
    projectTitle.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    projectActions.setContentHuggingPriority(.required, for: .horizontal)
    for item in [header as NSView, scroller] {
      item.translatesAutoresizingMaskIntoConstraints = false
      container.addSubview(item)
    }
    NSLayoutConstraint.activate([
      header.topAnchor.constraint(equalTo: container.safeAreaLayoutGuide.topAnchor, constant: 8),
      header.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 15),
      header.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -10),
      scroller.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 6),
      scroller.bottomAnchor.constraint(equalTo: container.bottomAnchor),
      scroller.leadingAnchor.constraint(equalTo: container.leadingAnchor),
      scroller.trailingAnchor.constraint(equalTo: container.trailingAnchor),
    ])
    sidebar.view = container
    sidebarItem = NSSplitViewItem(sidebarWithViewController: sidebar)
    sidebarItem.minimumThickness = 206
    sidebarItem.maximumThickness = 345
    sidebarItem.preferredThicknessFraction = 0.2
    sidebarItem.canCollapse = true
    let editor = NSViewController()
    editor.view = web
    let editorItem = NSSplitViewItem(viewController: editor)
    editorItem.minimumThickness = 490
    split.addSplitViewItem(sidebarItem)
    split.addSplitViewItem(editorItem)
    split.splitView.dividerStyle = .thin
    split.splitView.autosaveName = "Parkmit sidebar"
    window.contentViewController = split
    window.toolbarStyle = .unified
    let toolbar = NSToolbar(identifier: "Parkmit workspace")
    toolbar.delegate = self
    toolbar.displayMode = .iconOnly
    toolbar.sizeMode = .small
    window.toolbar = toolbar
  }

  func update(_ state: Object) {
    let title = state["title"] as? String ?? ""
    projectID = state["projectID"] as? String ?? ""
    projectTitle.stringValue = title.isEmpty ? "PermitKit" : title
    projectTitle.toolTip = title
    projectActions.isHidden = projectID.isEmpty
    projectTitle.menu = projectID.isEmpty ? nil : menu(for: "recent|" + projectID)
    let route = state["route"] as? String ?? "home"
    let steps = state["steps"] as? [[String]] ?? []
    let sites = state["sites"] as? [[String]] ?? []
    let recents = state["recent"] as? [[String]] ?? []
    let home = SidebarEntry(
      "home", "最近使った項目", "clock",
      recents.compactMap { fields in
        guard fields.count == 3 else { return nil }
        let entry = SidebarEntry("recent|" + fields[0], fields[1], "folder")
        entry.detail = fields[2]
        return entry
      })
    let stageItems = steps.compactMap { step -> SidebarEntry? in
      guard step.count >= 2 else { return nil }
      let children =
        step[0] == "map"
        ? sites.compactMap { $0.count == 2 ? SidebarEntry("site|" + $0[0], $0[1], "mappin") : nil }
        : []
      return SidebarEntry(step[0], step[1], symbols[step[0]] ?? "doc", children)
    }
    let signature = (try? jsonData([title, steps, sites, recents]).base64EncodedString()) ?? ""
    changingSelection = true
    defer { changingSelection = false }
    if signature != structure {
      structure = signature
      roots = title.isEmpty ? [] : stageItems
      if !title.isEmpty { roots.append(SidebarEntry("library", "過去の入力を使う", "clock.arrow.circlepath")) }
      roots.append(home)
      outline.reloadData()
      outline.expandItem(home)
    }
    var selection = route
    if route == "map", let id = state["activeSite"] as? String, !id.isEmpty,
      let entry = roots.first(where: { $0.key == "map" })
    {
      outline.expandItem(entry)
      selection = "site|" + id
    }
    for row in 0..<outline.numberOfRows {
      if (outline.item(atRow: row) as? SidebarEntry)?.key == selection {
        outline.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
        break
      }
    }
    window?.title =
      route == "home"
      ? "最近使ったプロジェクト" : (steps.first(where: { $0.first == route })?.last ?? "PermitKit")
    window?.subtitle = route == "home" ? "" : title
  }

  func outlineView(_ outlineView: NSOutlineView, numberOfChildrenOfItem item: Any?) -> Int {
    (item as? SidebarEntry)?.children.count ?? roots.count
  }
  func outlineView(_ outlineView: NSOutlineView, child index: Int, ofItem item: Any?) -> Any {
    ((item as? SidebarEntry)?.children ?? roots)[index]
  }
  func outlineView(_ outlineView: NSOutlineView, isItemExpandable item: Any) -> Bool {
    !((item as? SidebarEntry)?.children.isEmpty ?? true)
  }
  func outlineView(_ outlineView: NSOutlineView, isGroupItem item: Any) -> Bool {
    (item as? SidebarEntry)?.key == ""
  }
  func outlineView(_ outlineView: NSOutlineView, shouldSelectItem item: Any) -> Bool {
    (item as? SidebarEntry)?.key != ""
  }
  func outlineView(_ outlineView: NSOutlineView, rowViewForItem item: Any) -> NSTableRowView? {
    SidebarRow()
  }
  func outlineView(_ outlineView: NSOutlineView, viewFor tableColumn: NSTableColumn?, item: Any)
    -> NSView?
  {
    guard let entry = item as? SidebarEntry else { return nil }
    let view = NSTableCellView()
    let text = NSTextField(labelWithString: entry.label)
    let group = entry.key.isEmpty
    text.font = NSFont(name: group ? "Arial Bold" : "Arial", size: group ? 11 : 13)
    text.textColor = group ? .secondaryLabelColor : .labelColor
    text.lineBreakMode = .byTruncatingTail
    text.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(text)
    view.textField = text
    var leading = view.leadingAnchor
    if !entry.icon.isEmpty {
      let glyph = NSImageView(
        image: NSImage(systemSymbolName: entry.icon, accessibilityDescription: nil) ?? NSImage())
      glyph.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 13, weight: .regular)
      glyph.contentTintColor = .darkGray
      glyph.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(glyph)
      NSLayoutConstraint.activate([
        glyph.leadingAnchor.constraint(equalTo: view.leadingAnchor),
        glyph.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        glyph.widthAnchor.constraint(equalToConstant: 16),
      ])
      leading = glyph.trailingAnchor
    }
    NSLayoutConstraint.activate([
      text.leadingAnchor.constraint(equalTo: leading, constant: group ? 0 : 6),
      text.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -2),
      text.centerYAnchor.constraint(equalTo: view.centerYAnchor),
    ])
    view.toolTip = entry.detail.map { entry.label + "\n" + $0 } ?? entry.label
    return view
  }
  func outlineViewSelectionDidChange(_ notification: Notification) {
    guard !changingSelection, outline.selectedRow >= 0,
      let entry = outline.item(atRow: outline.selectedRow) as? SidebarEntry, !entry.key.isEmpty
    else { return }
    if !entry.key.hasPrefix("recent|") { send("nav:" + entry.key) }
  }
  @objc private func clickRow(_ sender: Any?) {
    let row = outline.clickedRow
    guard row >= 0, let entry = outline.item(atRow: row) as? SidebarEntry,
      entry.key.hasPrefix("recent|"), let menu = menu(for: entry.key)
    else { return }
    let rect = outline.rect(ofRow: row)
    menu.popUp(positioning: nil, at: NSPoint(x: rect.minX + 24, y: rect.maxY), in: outline)
  }
  @objc private func currentMenu() {
    guard !projectID.isEmpty, let menu = menu(for: "recent|" + projectID) else { return }
    menu.popUp(positioning: nil, at: NSPoint(x: 0, y: 0), in: projectActions)
  }
  #if PARKMIT_QA
    func sidebarState() -> Object {
      let rows = (0..<outline.numberOfRows).compactMap { outline.item(atRow: $0) as? SidebarEntry }
      return [
        "title": projectTitle.stringValue,
        "recent": rows.filter { $0.key.hasPrefix("recent|") }.map(\.label),
      ]
    }
  #endif
  private func menu(for key: String) -> NSMenu? {
    guard !key.isEmpty else { return nil }
    let actions: [(String, String)]
    if key.hasPrefix("recent|") {
      let id = String(key.dropFirst(7))
      actions = [
        ("開く", "nav:" + key), ("継続調査として複製…", "duplicate|" + id),
        ("Finderで表示", "revealRecent|" + id), ("削除…", "trash|" + id),
      ]
    } else if key.hasPrefix("site|") {
      let id = String(key.dropFirst(5))
      actions = [
        ("地図で編集", "nav:" + key), ("地点名を変更…", "siteAction|" + id + "|rename"),
        ("地点を複製", "siteAction|" + id + "|duplicate"), ("座標をコピー", "siteAction|" + id + "|copy"),
        ("地点を削除", "siteAction|" + id + "|delete"),
      ]
    } else if key == "home" {
      actions = [("新規プロジェクト…", "new"), ("プロジェクトを開く…", "open")]
    } else if key == "map" {
      actions = [("調査地点を開く", "nav:map"), ("調査地点を追加…", "addSite")]
    } else {
      actions = [("開く", "nav:" + key)]
    }
    let menu = NSMenu()
    for (label, action) in actions {
      let item = NSMenuItem(title: label, action: #selector(contextAction(_:)), keyEquivalent: "")
      item.target = self
      item.representedObject = action
      menu.addItem(item)
    }
    return menu
  }
  @objc private func contextAction(_ item: NSMenuItem) {
    if let action = item.representedObject as? String { send(action) }
  }

  private let actions = [
    ("sidebar", "サイドバーを表示／非表示", "sidebar.left"), ("new", "新規プロジェクト", "plus"),
    ("open", "プロジェクトを開く", "folder"), ("find", "検索", "magnifyingglass"),
  ]
  func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    [.init("sidebar"), .flexibleSpace, .init("new"), .init("open"), .init("find")]
  }
  func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    toolbarDefaultItemIdentifiers(toolbar)
  }
  func toolbar(
    _ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier,
    willBeInsertedIntoToolbar flag: Bool
  ) -> NSToolbarItem? {
    guard let item = actions.first(where: { $0.0 == id.rawValue }) else { return nil }
    let result = NSToolbarItem(itemIdentifier: id)
    result.label = item.1
    result.toolTip = item.1
    result.image = NSImage(systemSymbolName: item.2, accessibilityDescription: item.1)
    result.target = self
    result.action = #selector(toolbarAction(_:))
    return result
  }
  @objc private func toolbarAction(_ sender: NSToolbarItem) {
    if sender.itemIdentifier.rawValue == "sidebar" {
      sidebarItem.animator().isCollapsed.toggle()
    } else {
      send(sender.itemIdentifier.rawValue)
    }
  }
}
