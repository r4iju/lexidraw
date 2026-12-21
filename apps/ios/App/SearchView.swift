import LexidrawKit
import SwiftUI

/// Search outlives its screen, so a tab switch or an opened file retains the query.
@MainActor @Observable
final class FileSearch {
  enum State {
    case idle, loading, results([SearchResult]), empty, failed(String)
  }

  var query = "" {
    didSet {
      if query != oldValue {
        browser.scrollAnchors[nil] = nil
        run()
      }
    }
  }
  private(set) var state = State.idle
  let browser: Browser
  var enteringQuery = false
  private(set) var active = false
  private(set) var navigationEpoch = 0
  private(set) var interactionID = UUID()

  func select(active: Bool) {
    navigationEpoch += 1
    interactionID = UUID()
    self.active = active
    if !active { enteringQuery = false }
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
  @Environment(\.dynamicTypeSize) private var typeSize
  private var short: Bool { height == .compact }
  private var tight: Bool { short || (enteringQuery && typeSize.isAccessibilitySize) }

  private var resultIDs: [String] {
    guard case .results(let results) = search.state else { return [] }
    return results.map(\.id)
  }

  var body: some View {
    let epoch = search.navigationEpoch
    return VStack(spacing: 0) {
      queryField
      results
    }
    .background(Color(uiColor: .systemGroupedBackground).ignoresSafeArea())
    .alert("Couldn’t reveal file", message: $revealFailure)
    .onChange(of: search.interactionID) { invalidateReveal() }
    .onChange(of: search.browser.path) { invalidateReveal() }
    .onChange(of: search.browser.file?.id) { invalidateReveal() }
    .navigationTitle("Search")
    .navigationBarTitleDisplayMode(.inline)
    .accountControl()
    .toolbar(enteringQuery && search.browser.path.isEmpty ? .hidden : .automatic, for: .navigationBar)
    .task(id: epoch) {
      if search.active && search.enteringQuery && search.browser.path.isEmpty && search.browser.file == nil {
        await Task.yield()
        guard !Task.isCancelled else { return }
        enteringQuery = true
      }
    }
    .onChange(of: enteringQuery) { _, focused in
      guard search.active, search.navigationEpoch == epoch else { return }
      search.enteringQuery = focused
    }
    // A pushed editor owns tab-bar visibility; ending search focus must yield to it.
    .modifier(PhoneSearchDestinations(hidden: enteringQuery && search.browser.path.isEmpty))
    .onSubmit(of: .search) { enteringQuery = false }
  }

  // Keep the field outside the scrolling list so a restored row can never
  // come to rest behind its controls.
  private var queryField: some View {
    HStack(spacing: 12) {
      HStack(spacing: 0) {
        Image(systemName: "magnifyingglass")
          .foregroundStyle(Color.supportingText)
          .padding(.leading, 14)
          .padding(.trailing, 8)
          .accessibilityHidden(true)
        TextField("Search all file titles", text: $search.query,
          prompt: Text(typeSize.isAccessibilitySize ? "Titles" : "Search all file titles")
            .foregroundStyle(Color.supportingText))
          .accessibilityIdentifier("file search")
          .accessibilityAddTraits(.isSearchField)
          .textFieldStyle(.plain)
          .focused($enteringQuery)
          .submitLabel(.search)
          .autocorrectionDisabled()
          .textInputAutocapitalization(.never)
          .frame(minHeight: 48)
          .padding(.vertical, typeSize.isAccessibilitySize ? 6 : 0)
        if !search.query.isEmpty {
          Button { search.query = "" } label: {
            Image(systemName: "xmark.circle.fill")
              .frame(minWidth: 44, minHeight: 44)
              .contentShape(.rect)
          }
          .foregroundStyle(Color.supportingText)
          .accessibilityLabel("Clear text")
        }
      }
      .padding(.trailing, search.query.isEmpty ? 14 : 4)
      .background(Color(uiColor: .secondarySystemGroupedBackground), in: Capsule())
      .overlay { Capsule().strokeBorder(.separator, lineWidth: 0.5) }
      .contentShape(.capsule)
      .onTapGesture { enteringQuery = true }
      if enteringQuery {
        Button { enteringQuery = false } label: {
          Text("Done").fontWeight(.medium).frame(minWidth: 44, minHeight: 44)
        }
        .fixedSize()
        .accessibilityLabel("Hide keyboard")
      }
    }
    .padding(.horizontal, 32)
    .padding(.top, enteringQuery ? 8 : 0)
    .padding(.bottom, 8)
  }

  private var results: some View {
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
            .controlSize(.large)
            .tint(.actionFill)
            .foregroundStyle(.white)
          clearButton.buttonStyle(.borderless)
        }
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
      case .empty:
        Group {
          if tight {
            HStack {
              Text("No matching titles").font(.headline).fixedSize(horizontal: false, vertical: true)
              Spacer()
              compactClearButton
            }
          } else {
            ContentMessage(title: "No matching titles", symbol: "magnifyingglass",
              description: "Try a shorter title or a different word.") {
                clearButton.buttonStyle(.bordered)
              }
          }
        }
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
      case .results(let results):
        Section {
          ForEach(results) { result in
            let caption = caption(for: result)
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
              .accessibilityLabel(result.folder.map { "Reveal \(result.title) in \($0.title)" } ?? "Reveal \(result.title)")
              .accessibilityValue(revealing == result.id ? "Finding location" : "")
              .disabled(revealing != nil)
              .buttonStyle(.borderless)
            }
            .listRowBackground(search.browser.file?.id == result.id ? Color.ink.opacity(0.12) : nil)
            .contextMenu { ListenButton(file: result) }
          }
        } header: {
          // The search field clears too, so a short list keeps its rows.
          if !tight {
            HStack {
              Text(results.count == 1 ? "1 match" : "\(results.count) matches")
                .foregroundStyle(Color.primary)
              Spacer()
              compactClearButton
            }
          }
        }
        Text("Search titles across all files you can access. Document contents aren’t searched.")
          .font(.footnote)
          .foregroundStyle(Color.supportingText)
          .fixedSize(horizontal: false, vertical: true)
          .listRowSeparator(.hidden)
          .listRowBackground(Color.clear)
      }
    }
    .modifier(ListingPosition(ids: resultIDs))
    .scrollContentBackground(.hidden)
    .overlay {
      if case .idle = search.state {
        GeometryReader { geometry in
          ScrollView {
            Group {
              if tight {
                Text("Find a file")
                  .font(.headline)
                  .foregroundStyle(Color.supportingText)
                  .accessibilityHint("Search by file title")
                  .padding()
              } else {
                ContentMessage(title: "Find a file", symbol: "magnifyingglass",
                  description: "Search titles across all files you can access. Document contents aren’t searched.") { EmptyView() }
                  .padding(.horizontal, 8)
                  .frame(maxWidth: 520)
              }
            }
            .frame(maxWidth: .infinity, minHeight: geometry.clearOfFold.height)
          }
          .scrollDismissesKeyboard(.interactively)
        }
      }
    }
    .scrollDismissesKeyboard(.interactively)
    .contentMargins(.top, short || enteringQuery ? 0 : nil, for: .scrollContent)
  }

  private func invalidateReveal() {
    revealRequest?.cancel()
    revealRequest = nil
    revealAttempt = nil
    revealing = nil
    revealFailure = nil
  }

  private func clearQuery() {
    enteringQuery = false
    search.query = ""
  }

  private func caption(for result: SearchResult) -> String {
    let location = result.folder.map { "In \($0.title)" }
    if typeSize.isAccessibilitySize { return location ?? "" }
    let age = result.updatedAt.formatted(.relative(presentation: .named))
    return location.map { "\($0) · Updated \(age)" } ?? age
  }

  private var compactClearButton: some View {
    Button(action: clearQuery) {
      Text("Clear").frame(minWidth: 44, minHeight: 44).contentShape(.rect)
    }
    .fixedSize()
    .buttonStyle(.borderless)
    .accessibilityLabel("Clear query")
  }

  private var clearButton: some View {
    Button(action: clearQuery) {
      Text("Clear query")
        .frame(minWidth: 44, minHeight: 44)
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
