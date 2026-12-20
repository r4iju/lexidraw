import LexidrawKit
import SwiftUI

/// Search outlives its screen, so a tab switch or an opened file retains the query.
@MainActor @Observable
final class FileSearch {
  enum State {
    case idle, loading, results([SearchResult]), empty, failed(String)
  }

  var query = "" {
    didSet { if query != oldValue { run() } }
  }
  private(set) var state = State.idle
  let browser: Browser
  private(set) var active = false
  private(set) var navigationEpoch = 0
  private(set) var interactionID = UUID()

  func select(active: Bool) {
    navigationEpoch += 1
    interactionID = UUID()
    self.active = active
  }
  private let session: Session
  // A cancelled transport can still finish, including after the same query is retried.
  private var generation = 0
  private var request: Task<Void, Never>?

  init(session: Session, updates: BrowserUpdates) {
    self.session = session
    browser = Browser(root: .section(.search), updates: updates)
  }

  isolated deinit { request?.cancel() }

  func run() {
    interactionID = UUID()
    generation += 1
    let current = generation
    request?.cancel()
    let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { state = .idle; return }
    state = .loading
    request = Task { [weak self, session] in
      do {
        try await Task.sleep(for: .milliseconds(250))
        let results = try await session.search(text)
        guard let self, current == self.generation, !Task.isCancelled else { return }
        self.state = results.isEmpty ? .empty : .results(results)
      } catch is CancellationError {
      } catch {
        guard let self, current == self.generation, !Task.isCancelled else { return }
        self.state = .failed(error.localizedDescription)
      }
    }
  }
}

struct SearchStack: View {
  let session: Session
  @Bindable var search: FileSearch
  let reveal: (SearchResult) async throws -> Void

  var body: some View {
    let epoch = search.navigationEpoch
    let path = Binding {
      search.browser.path
    } set: { path in
      // NavigationSplitView clears a departing stack. Its old binding must
      // not erase the destination's retained route, even after reselecting it.
      guard search.active, epoch == search.navigationEpoch else { return }
      search.browser.path = path
    }
    return NavigationStack(path: path) {
      SearchView(search: search, reveal: reveal)
        .navigationDestination(for: Browser.Route.self) { route in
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
    }
    .environment(search.browser)
    .environment(\.openFileSessions, search.browser.sessions)
  }
}

private struct SearchView: View {
  @Bindable var search: FileSearch
  let reveal: (SearchResult) async throws -> Void
  @Environment(\.openFile) private var openFile
  @FocusState private var enteringQuery: Bool
  @State private var revealing: String?
  @State private var revealFailure: String?
  @State private var revealRequest: Task<Void, Never>?
  @State private var revealAttempt: UUID?
  /// A short window, such as a phone or the iPhone Duo's outer display in
  /// landscape, where the keyboard leaves room for only a result or two.
  @Environment(\.verticalSizeClass) private var height
  private var short: Bool { height == .compact }

  var body: some View {
    List {
      switch search.state {
      case .idle:
        EmptyView()
      case .loading:
        HStack {
          ProgressView("Searching titles…").accessibilityLabel("Searching titles")
          Spacer()
          clearButton.buttonStyle(.borderless)
        }
      case .failed(let message):
        ContentMessage(title: "Couldn’t search", symbol: "wifi.exclamationmark", description: message) {
          Button("Try Again") { search.run() }
            .buttonStyle(.borderedProminent)
            .frame(minHeight: 44)
          clearButton.buttonStyle(.borderless)
        }
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
      case .empty:
        ContentMessage(title: "No matching titles", symbol: "magnifyingglass",
          description: "No accessible file titles match “\(search.query)”. Try a shorter title or a different word.") {
            clearButton.buttonStyle(.bordered)
          }
          .listRowBackground(Color.clear)
          .listRowSeparator(.hidden)
      case .results(let results):
        Section {
          ForEach(results) { result in
            let place = result.folder?.title ?? "Library or Shared"
            let caption = "In \(place) · Updated \(result.updatedAt.formatted(.relative(presentation: .named)))"
            // One row per result, so a short screen with the keyboard up
            // still lists several.
            HStack(spacing: 4) {
              if result.kind != .folder, let openFile {
                Button { openFile(result) } label: {
                  FileRow(file: result, caption: caption)
                }
                .buttonStyle(.borderless)
                .tint(.primary)
              } else {
                NavigationLink(value: result.kind == .folder
                  ? Browser.Route.folder(Place.Folder(id: result.id, title: result.title))
                  : .searchFile(result)) {
                  FileRow(file: result, caption: caption)
                }
              }
              Button {
                guard revealing == nil else { return }
                let attempt = UUID()
                revealAttempt = attempt
                revealing = result.id
                revealRequest = Task {
                  defer {
                    if revealAttempt == attempt { revealing = nil; revealAttempt = nil; revealRequest = nil }
                  }
                  do { try await reveal(result) }
                  catch is CancellationError { }
                  catch {
                    if revealAttempt == attempt { revealFailure = error.localizedDescription }
                  }
                }
              } label: {
                Group {
                  if revealing == result.id {
                    ProgressView()
                  } else {
                    Image(systemName: "folder")
                  }
                }
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(.rect)
              }
              .accessibilityLabel("Reveal \(result.title) in \(place)")
              .accessibilityValue(revealing == result.id ? "Finding location" : "")
              .disabled(revealing != nil)
              .buttonStyle(.borderless)
            }
            .contextMenu { ListenButton(file: result) }
          }
        } header: {
          // The search field clears too, so a short list keeps its rows.
          if !short {
            HStack {
              Text(results.count == 1 ? "1 matching title" : "\(results.count) matching titles")
              Spacer()
              clearButton
            }
          }
        }
        Text("Search titles across all files you can access. Document contents aren’t searched.")
          .font(.footnote)
          .foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
          .listRowSeparator(.hidden)
          .listRowBackground(Color.clear)
      }
    }
    .overlay {
      if case .idle = search.state {
        GeometryReader { geometry in
          ScrollView {
            ContentMessage(title: "Find a file", symbol: "magnifyingglass",
              description: "Search titles across all files you can access. Document contents aren’t searched.") { EmptyView() }
              .frame(maxWidth: .infinity, minHeight: geometry.size.height)
          }
          .scrollDismissesKeyboard(.interactively)
        }
      }
    }
    .scrollDismissesKeyboard(.interactively)
    .contentMargins(.top, short ? 0 : nil, for: .scrollContent)
    .alert("Couldn’t reveal file", message: $revealFailure)
    .onChange(of: search.interactionID) { invalidateReveal() }
    .onChange(of: search.browser.path) { invalidateReveal() }
    .onChange(of: search.browser.file?.id) { invalidateReveal() }
    .navigationTitle("Search")
    .accountControl()
    .searchable(text: $search.query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search all file titles")
    .searchFocused($enteringQuery)
    // A pushed editor owns tab-bar visibility; ending search focus must yield to it.
    .modifier(PhoneSearchDestinations(hidden: enteringQuery && search.browser.path.isEmpty))
    .onSubmit(of: .search) { enteringQuery = false }
    .autocorrectionDisabled()
    .textInputAutocapitalization(.never)
    .toolbar {
      ToolbarItem(placement: .keyboard) {
        Button("Hide keyboard", systemImage: "keyboard.chevron.compact.down") {
          enteringQuery = false
          UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
      }
    }
  }

  private func invalidateReveal() {
    revealRequest?.cancel()
    revealRequest = nil
    revealAttempt = nil
    revealing = nil
    revealFailure = nil
  }

  private var clearButton: some View {
    Button { enteringQuery = false; search.query = "" } label: {
      Label("Clear query", systemImage: "xmark.circle")
        .frame(minHeight: 44)
        .contentShape(.rect)
    }
  }
}

/// A split view has no destination bar to hide.
private struct PhoneSearchDestinations: ViewModifier {
  let hidden: Bool
  @Environment(\.browserLayout) private var browserLayout

  @ViewBuilder func body(content: Content) -> some View {
    if (browserLayout ?? .device) == .tabs {
      content.toolbar(hidden ? .hidden : .automatic, for: .tabBar)
    } else {
      content
    }
  }
}
