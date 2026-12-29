import LexidrawKit
import SwiftUI

/// File mutations and foreground refresh invalidate every destination without
/// sharing its navigation path or filters.
@MainActor @Observable
final class BrowserUpdates {
  var revision = 0
}

/// One destination’s root, folder path and filters. Its screens share this
/// context so the sidebar, breadcrumbs and listings agree.
@MainActor @Observable
final class Browser {
  enum Section: Hashable {
    case home, shared, trash, search
  }

  /// A destination root, or a folder selected from the sidebar. Listing
  /// navigation pushes onto `path`; each destination retains its own context.
  enum Root: Hashable {
    case section(Section)
    case folder(Place.Folder)
  }

  private(set) var root: Root
  private let updates: BrowserUpdates

  init(root: Root = .section(.home), updates: BrowserUpdates = BrowserUpdates()) {
    self.root = root
    self.updates = updates
  }

  enum Route: Hashable {
    case trash
    case folder(Place.Folder)
    case searchFile(SearchResult)
    /// A file pushed onto the listing, where the tab layout opens files.
    case file(FileReference)

    var file: FileReference? {
      switch self {
      case .file(let file): file
      case .searchFile(let result): FileReference(result)
      case .trash, .folder: nil
      }
    }
  }

  /// Pushed listings and, in the tab layout, the open file.
  var path: [Route] = [] { didSet { keepOpenSessions() } }
  /// The file open beside the listing in the split layout.
  var file: FileReference? { didSet { keepOpenSessions() } }
  /// What this destination's open files loaded, kept while they stay open so
  /// a layout change shows them again without reloading.
  let sessions = OpenFileSessions()
  @ObservationIgnored var scrollAnchors: [String?: ListingAnchor] = [:]
  /// Kept while moving between folders, as the web keeps its query string.
  var tags: Set<String> = [] {
    didSet { if tags != oldValue { scrollAnchors.removeAll() } }
  }
  /// Bumped to have every screen load again, as when the app comes back.
  var reloads: Int { updates.revision }

  func reload() { updates.revision += 1 }

  func show(_ section: Section) {
    go(to: .section(section))
  }

  func open(_ folder: Place.Folder) {
    go(to: .folder(folder))
  }

  /// Moves the open file to where `layout` shows it: beside the listing for
  /// the split view, or on top of the listing for tabs. Each change keeps the
  /// file open throughout, so its kept session survives.
  func adopt(_ layout: BrowserLayout) {
    switch layout {
    case .split:
      guard let open = path.last?.file else { return }
      file = open
      path.removeLast()
    case .tabs:
      guard let open = file else { return }
      path.append(.file(open))
      file = nil
    }
  }

  private func keepOpenSessions() {
    sessions.retain(Set(path.compactMap(\.file?.id) + (file.map { [$0.id] } ?? [])))
  }

  func go(to root: Root) {
    scrollAnchors.removeAll()
    self.root = root
    path = []
  }

  /// Back to `folder` when it is on the way here, keeping the way back to
  /// it, or straight to it when not.
  func back(to folder: Place.Folder) {
    if let index = path.firstIndex(where: {
      if case .folder(let place) = $0 { place.id == folder.id } else { false }
    }) {
      path.removeSubrange((index + 1)...)
    } else if case .folder(let start) = root, start.id == folder.id {
      path = []
    } else if root == .section(.search) {
      path = [.folder(folder)]
    } else {
      open(folder)
    }
  }
}

struct BrowserView: View {
  let session: Session
  @State private var browser: Browser
  @State private var sharedBrowser: Browser
  @State private var search: FileSearch
  @State private var destination = Destination.library
  @State private var phoneSelection = Destination.library
  @State private var actions: FileActions
  @State private var listener: Listener
  @State private var column = NavigationSplitViewColumn.content
  @State private var columns = NavigationSplitViewVisibility.all
  @State private var browsingColumns = NavigationSplitViewVisibility.all
  @State private var browsingColumn = NavigationSplitViewColumn.detail
  @State private var fileNavigation = FileNavigation()
  @State private var navigationEpoch = 0
  @State private var away = false
  /// The layout shown, which follows the width once its open files have
  /// moved over, as when an iPhone Duo folds or an iPad window narrows.
  @State private var arrangement: Arrangement?

  private enum Arrangement: Equatable {
    case tabs
    case pair(hinge: CGFloat?)
    case triple

    var layout: BrowserLayout { self == .tabs ? .tabs : .split }
    var hinge: CGFloat? {
      if case .pair(let hinge) = self { hinge } else { nil }
    }
  }

  @Environment(\.horizontalSizeClass) private var width
  @ScaledMetric(relativeTo: .body) private var textWidth: CGFloat = 164
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.dynamicTypeSize) private var typeSize

  init(session: Session) {
    self.session = session
    let updates = BrowserUpdates()
    let browser = Browser(updates: updates)
    _browser = State(initialValue: browser)
    _search = State(initialValue: FileSearch(session: session, updates: updates))
    _sharedBrowser = State(initialValue: Browser(root: .section(.shared), updates: updates))
    _actions = State(initialValue: FileActions(session: session, browser: browser))
    _listener = State(initialValue: Listener(session: session))
  }

  // Allow a title or search prompt, row margins, thumbnail and actions.
  private var listingWidth: CGFloat {
    textWidth + (typeSize.isAccessibilitySize ? 116 : 170)
  }

  private var shownLayout: BrowserLayout { arrangement?.layout ?? BrowserLayout(width) }

  private var fileListing: some View {
    let hinge = arrangement?.hinge
    return listing
      .navigationSplitViewColumnWidth(min: hinge ?? listingWidth, ideal: hinge ?? max(380, listingWidth),
        max: hinge ?? max(460, listingWidth))
  }

  private var detail: some View {
    NavigationStack {
      if let file = activeBrowser.file {
        FileDestination(file: file)
          .id(file.id)
          .environment(\.openFileSessions, activeBrowser.sessions)
          .toolbar {
            ToolbarItem(placement: .topBarLeading) {
              Button("Close file", systemImage: "xmark") {
                fileNavigation.perform {
                  invalidateListingNavigation()
                  activeBrowser.file = nil
                  browsingColumn = .detail
                }
              }
            }
          }
      }
    }
  }

  var body: some View {
    Group {
      if shownLayout == .tabs {
        phoneNavigation
      } else {
        Group {
          if activeBrowser.file == nil {
            NavigationSplitView(columnVisibility: $browsingColumns, preferredCompactColumn: $browsingColumn) {
              if arrangement?.hinge != nil { sidebar.toolbar(removing: .sidebarToggle) }
              else { sidebar }
            } detail: {
              listing
            }
          } else if arrangement == .triple {
            NavigationSplitView(columnVisibility: $columns, preferredCompactColumn: $column) {
              sidebar
            } content: {
              fileListing
            } detail: {
              detail
            }
          } else {
            NavigationSplitView(columnVisibility: $columns, preferredCompactColumn: $column) {
              Group {
                if arrangement?.hinge != nil { fileListing.toolbar(removing: .sidebarToggle) }
                else { fileListing }
              }
              .listStyle(.plain)
              .contentMargins(.horizontal, 32, for: .scrollContent)
            } detail: {
              detail
            }
          }
        }
        .navigationSplitViewStyle(.balanced)
        .environment(\.fileNavigation, fileNavigation)
        .environment(\.openFile, { file in
          fileNavigation.perform {
            if activeBrowser.file == nil { invalidateListingNavigation() }
            activeBrowser.file = FileReference(file)
            column = .detail
          }
        })
        .nowPlayingBar(listener, layout: .split)
      }
    }
    .tint(.ink)
    .environment(\.browserLayout, shownLayout)
    .onGeometryChange(for: Arrangement.self) { [width, textWidth, listingWidth, typeSize] geometry in
      guard width == .regular else { return .tabs }
      if let hinge = geometry.bookFold { return .pair(hinge: hinge) }
      // The drawing has eight tools, each with a 44 pt target.
      let detailWidth = max(8 * 44 + 24, textWidth + 100)
      let available = geometry.size.width - listingWidth - detailWidth
      if available < 0 { return .tabs }
      return available >= (typeSize.isAccessibilitySize ? 340 : 250) ? .triple : .pair(hinge: nil)
    } action: { next in
      guard arrangement != next else { return }
      if let arrangement, arrangement.layout != next.layout { move(to: next.layout) }
      if next.hinge != nil {
        browsingColumns = .all
        columns = .all
      }
      arrangement = next
    }
    .fileActionPresenters(actions)
    .environment(listener)
    .onDisappear { listener.stop() }
    .environment(browser)
    .onChange(of: browser.reloads) { search.run() }
    .environment(actions)
    .environment(\.session, session)
    // Changes made on the web while the app was away show on return.
    .onChange(of: scenePhase) { _, phase in
      switch phase {
      case .background: away = true
      case .active where away:
        away = false
        browser.reload()
      default: break
      }
    }
  }

  private var sidebar: some View {
    Sidebar(session: session, destination: destination, select: select, openFolder: openFolder, openTrash: openTrash)
      .navigationSplitViewColumnWidth(min: sidebarFold ?? (typeSize.isAccessibilitySize ? 300 : 220),
        ideal: sidebarFold ?? (typeSize.isAccessibilitySize ? 340 : 250), max: sidebarFold ?? 400)
  }

  /// Beside a listing, the sidebar ends on a book hinge. Beside an open file
  /// it keeps its usual width; the listing meets the file there instead.
  private var sidebarFold: CGFloat? {
    activeBrowser.file == nil ? arrangement?.hinge : nil
  }

  @ViewBuilder
  private var listing: some View {
    if destination == .search { searchStack }
    else { stack(for: activeBrowser) }
  }

  fileprivate enum Destination: Hashable {
    case library, shared, search
  }

  private func invalidateListingNavigation() {
    // Replacing the split view must not let its departing stacks clear retained paths.
    navigationEpoch += 1
    search.select(active: destination == .search)
  }

  /// Carries every destination's place and open file into `layout`.
  private func move(to layout: BrowserLayout) {
    for context in [browser, sharedBrowser, search.browser] { context.adopt(layout) }
    invalidateListingNavigation()
    phoneSelection = destination
    column = activeBrowser.file == nil ? .content : .detail
    browsingColumn = .detail
  }

  private func activate(_ destination: Destination) {
    navigationEpoch += 1
    search.select(active: destination == .search)
    self.destination = destination
    phoneSelection = destination
    column = activeBrowser.file == nil ? .content : .detail
    browsingColumn = .detail
  }

  private func select(_ destination: Destination) {
    let change = {
      if shownLayout == .split, self.destination == destination, destination == .library {
        browser.show(.home)
      }
      activate(destination)
    }
    fileNavigation.perform(change)
  }

  private var activeBrowser: Browser {
    switch destination {
    case .library: browser
    case .shared: sharedBrowser
    case .search: search.browser
    }
  }

  private func openTrash() {
    fileNavigation.perform {
      activate(.library)
      if browser.path.last != .trash { browser.path.append(.trash) }
      column = .content
      browsingColumn = .detail
    }
  }

  private func openFolder(_ folder: Place.Folder) {
    fileNavigation.perform {
      navigationEpoch += 1
      search.select(active: false)
      destination = .library
      browser.open(folder)
      column = .content
      browsingColumn = .detail
    }
  }

  /// Each tab holds the player: outside the tab view it would cover the tabs.
  private var phoneNavigation: some View {
    TabView(selection: Binding(get: { phoneSelection }, set: { requested in
      // SwiftUI updates its selected tab before an awaited save can finish.
      // Keep its binding explicit so failure restores the still-mounted editor.
      fileNavigation.perform({ activate(requested) }, completed: { _ in phoneSelection = destination })
      phoneSelection = requested
    })) {
      Tab("Library", systemImage: "books.vertical", value: .library) {
        stack(for: browser).nowPlayingOverTab(listener)
      }
      Tab("Shared", systemImage: "person.2", value: .shared) {
        stack(for: sharedBrowser).nowPlayingOverTab(listener)
      }
      Tab("Search", systemImage: "magnifyingglass", value: .search) {
        searchStack.nowPlayingOverTab(listener)
      }
    }
    .environment(\.phoneDrawingNavigation, fileNavigation)
  }

  private var searchStack: some View {
    SearchStack(session: session, search: search) { result in
      let interaction = search.interactionID
      let path = search.browser.path
      let file = search.browser.file?.id
      let epoch = navigationEpoch
      let isCurrent = {
        search.active && search.interactionID == interaction && search.browser.path == path
          && search.browser.file?.id == file && navigationEpoch == epoch && !Task.isCancelled
      }
      let location: Destination
      if result.folder != nil {
        location = .library
      } else {
        // A private parent and the root both arrive as nil. Resolve only the
        // accessible listings, without disclosing private folder metadata.
        let root = try await session.listing(of: nil)
        if (root.files + root.folders).contains(where: { $0.id == result.id }) {
          location = .library
        } else {
          let shared = try await session.sharedWithMe()
          guard shared.contains(where: { $0.id == result.id }) else { throw RevealUnavailable() }
          location = .shared
        }
      }
      guard isCurrent() else { throw CancellationError() }
      var revealed = false
      let change = {
        // Saving can suspend after location resolution, so validate again at commit.
        guard isCurrent() else { return }
        revealed = true
        let context = location == .library ? browser : sharedBrowser
        context.tags = []
        context.show(location == .library ? .home : .shared)
        if let folder = result.folder { context.path = [.folder(folder)] }
        activate(location)
      }
      if shownLayout == .split {
        let saved = await fileNavigation.navigate(change)
        guard revealed || isCurrent() else { throw CancellationError() }
        guard saved else { throw SaveBeforeReveal() }
      } else { change() }
      guard revealed else { throw CancellationError() }
    }
  }

  private struct SaveBeforeReveal: LocalizedError {
    var errorDescription: String? { "Finish saving the open file or resolve its conflict, then reveal this result again." }
  }

  private struct RevealUnavailable: LocalizedError {
    var errorDescription: String? {
      "This file’s location is no longer available. Search again to refresh its location."
    }
  }

  private func stack(for context: Browser) -> some View {
    @Bindable var context = context
    let epoch = navigationEpoch
    let tabs = shownLayout == .tabs
    let path = Binding { context.path } set: { path in
      // A stack the other layout replaced must not clear the retained path.
      let current = tabs
        ? shownLayout == .tabs
        : shownLayout == .split && activeBrowser === context && epoch == navigationEpoch
      guard current else { return }
      context.path = path
    }
    return NavigationStack(path: path) {
      Group {
        switch context.root {
        case .section(.home): FolderView(session: session, folder: nil)
        case .section(.shared): SharedView(session: session)
        case .section(.trash): TrashView(session: session)
        case .section(.search): EmptyView()
        case .folder(let folder): FolderView(session: session, folder: folder)
        }
      }
      .id(context.root)
      .nowPlayingRoom()
      .navigationDestination(for: Browser.Route.self) { route in
        Group {
          switch route {
          case .trash: TrashView(session: session)
          case .folder(let folder):
            FolderView(session: session, folder: folder).id(folder.id)
          case .searchFile(let result):
            FileDestination(file: result)
          case .file(let file):
            FileDestination(file: file)
          }
        }
        .nowPlayingRoom()
      }
    }
    .environment(context)
    .environment(\.openFileSessions, context.sessions)
  }
}

/// The sections, and the folder tree.
private struct Sidebar: View {
  let session: Session
  let destination: BrowserView.Destination
  let select: (BrowserView.Destination) -> Void
  let openFolder: (Place.Folder) -> Void
  let openTrash: () -> Void
  @Environment(Browser.self) private var browser
  @State private var folders = FolderList()

  var body: some View {
    List {
      Section {
        destinationButton("Library", symbol: "books.vertical", destination: .library)
        destinationButton("Shared", symbol: "person.2", destination: .shared)
        destinationButton("Search", symbol: "magnifyingglass", destination: .search)
      }
      Section {
        FolderRows(list: folders, session: session, openFolder: openFolder)
      } header: {
        if folders.loaded.value?.isEmpty == false {
          Text("Folders").foregroundStyle(Color.supportingText)
        }
      }
      Section {
        Button("Trash", systemImage: "trash", action: openTrash)
        SettingsButton().keyboardShortcut(",", modifiers: .command)
      }
    }
    .listStyle(.sidebar)
    .environment(\.defaultMinListRowHeight, 44)
    .accessibilityIdentifier("Sidebar")
    .navigationTitle("Lexidraw")
    .task(id: [browser.reloads, folders.attempts]) {
      await folders.load { try await session.folders(in: nil) }
    }
  }

  private func destinationButton(_ title: String, symbol: String, destination: BrowserView.Destination) -> some View {
    Button { select(destination) } label: {
      Label(title, systemImage: symbol)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 4)
    }
    .listRowBackground(
      RoundedRectangle(cornerRadius: 14)
        .fill(self.destination == destination ? Color.ink.opacity(0.10) : .clear)
    )
    .accessibilityAddTraits(self.destination == destination ? .isSelected : [])
    .keyboardShortcut(destination == .library ? "1" : destination == .shared ? "2" : "3", modifiers: .command)
  }

  /// A folder in the tree, whose own folders load when it is expanded.
  fileprivate struct FolderNode: View {
    let session: Session
    let folder: Entry
    let openFolder: (Place.Folder) -> Void
    @Environment(Browser.self) private var browser
    @State private var expanded = false
    @State private var children = FolderList()
    @Environment(\.dynamicTypeSize) private var typeSize

    private var place: Place.Folder { Place.Folder(id: folder.id, title: folder.title) }

    var body: some View {
      if folder.folderCount == 0 {
        row
      } else {
        DisclosureGroup(isExpanded: $expanded) {
          FolderRows(list: children, session: session, openFolder: openFolder)
        } label: {
          row.task(id: [expanded ? 1 : 0, browser.reloads, children.attempts]) {
            guard expanded else { return }
            await children.load { try await session.folders(in: folder.id) }
          }
        }
      }
    }

    /// A button as well as a tag, since a disclosure group's row only expands
    /// when pressed.
    private var row: some View {
      Button {
        openFolder(place)
      } label: {
        if typeSize.isAccessibilitySize { Text(folder.title) }
        else { Label(folder.title, systemImage: "folder") }
      }
      .tag(Browser.Root.folder(place))
    }
  }
}

/// Folders in the tree as they last loaded, so a failure shows with a way to
/// try again rather than as no folders.
@MainActor @Observable
private final class FolderList {
  private(set) var loaded: Loaded<[Entry]> = .loading
  /// Bumped to load again.
  private(set) var attempts = 0

  func retry() { attempts += 1 }

  func load(_ fetch: () async throws -> [Entry]) async {
    if let result = await Loaded.from(fetch) { loaded = result }
  }
}

private struct FolderRows: View {
  let list: FolderList
  let session: Session
  let openFolder: (Place.Folder) -> Void

  var body: some View {
    switch list.loaded {
    case .loading:
      EmptyView()
    case .loaded(let folders):
      ForEach(folders) { folder in
        Sidebar.FolderNode(session: session, folder: folder, openFolder: openFolder)
      }
    case .failed, .unreadable:
      Button("Couldn’t load folders. Try Again", systemImage: "exclamationmark.arrow.circlepath") { list.retry() }
    }
  }
}
