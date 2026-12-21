import SwiftUI

/// What a screen loads: not yet, what came, or why nothing did.
enum Loaded<Value> {
  case loading
  case loaded(Value)
  case failed(String)
  /// What came can't be shown, and fetching it again would bring the same.
  case unreadable

  var value: Value? {
    if case .loaded(let value) = self { value } else { nil }
  }

  /// What `fetch` gave, or why it failed; nil when the task was cancelled,
  /// as it is when a newer load takes over, so what is shown stays. A
  /// cancelled request can fail as a URL error rather than as cancellation.
  @MainActor static func from(_ fetch: () async throws -> Value) async -> Loaded? {
    do {
      return .loaded(try await fetch())
    } catch is CancellationError {
      return nil
    } catch is Unreadable {
      return .unreadable
    } catch {
      return Task.isCancelled ? nil : .failed(error.localizedDescription)
    }
  }
}

/// Thrown by a fetch that got what it asked for but can't show it.
struct Unreadable: Error {}

extension View {
  /// Stands over a list while it loads, when it couldn't, and when it has
  /// nothing in it. `what` finishes "Couldn’t load".
  func overlay<Value, Empty: View>(
    for loaded: Loaded<Value>,
    what: String,
    retry: @escaping () async -> Void,
    isEmpty: @escaping (Value) -> Bool = { _ in false },
    @ViewBuilder empty: @escaping () -> Empty = { EmptyView() }
  ) -> some View {
    overlay {
      GeometryReader { geometry in
        let clear = geometry.clearOfFold
        let tabletop = clear.height < geometry.size.height
        ScrollView {
          VStack {
            switch loaded {
            case .loading:
              ProgressView("Loading \(what)…")
                .accessibilityLabel("Loading \(what)")
            case .failed(let message):
              ContentMessage(title: "Couldn’t load \(what)", symbol: "wifi.exclamationmark", description: message) {
                Button("Try Again") { Task { await retry() } }
                  .buttonStyle(.bordered)
                  .controlSize(.large)
              }
            case .unreadable:
              ContentMessage(title: "Can’t open \(what)", symbol: "exclamationmark.triangle",
                description: "The app can’t read what it holds.") { EmptyView() }
            case .loaded(let value) where isEmpty(value):
              empty()
            case .loaded:
              EmptyView()
            }
          }
          .environment(\.compactMessage, tabletop)
          .padding(.horizontal, 8)
          .frame(width: clear.width)
          .frame(minHeight: max(0, clear.height - (tabletop ? 24 : 0)))
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .allowsHitTesting(loaded.value.map(isEmpty) ?? true)
      }
    }
  }
}

extension GeometryProxy {
  /// The part of this view before a half-open fold, where a centered message
  /// and its buttons stay off the hinge: above it when the screen lies flat
  /// like a laptop, and on the leading side when it stands like a book. All
  /// of the view when nothing divides it.
  var clearOfFold: CGRect {
    let bounds = CGRect(origin: .zero, size: size)
    #if compiler(>=6.4)
    if #available(iOS 27.1, *) {
      for region in reservedRegions(kind: .division) where region.isActive {
        let fold = region.frame
        guard fold.intersects(bounds) else { continue }
        if fold.width >= fold.height, fold.minY > size.height / 4 {
          return CGRect(x: 0, y: 0, width: size.width, height: fold.minY)
        } else if fold.height > fold.width, fold.minX > size.width / 4 {
          return CGRect(x: 0, y: 0, width: fold.minX, height: size.height)
        }
      }
    }
    #endif
    return bounds
  }

  /// Where a half-open fold divides this view into left and right pages, as
  /// when the phone stands like a book, so split panes can meet on the hinge.
  /// Nil when nothing divides it that way.
  var bookFold: CGFloat? {
    #if compiler(>=6.4)
    if #available(iOS 27.1, *) {
      let bounds = CGRect(origin: .zero, size: size)
      for region in reservedRegions(kind: .division) where region.isActive {
        let fold = region.frame
        if fold.intersects(bounds), fold.height > fold.width, fold.minX > size.width / 4 {
          return fold.midX
        }
      }
    }
    #endif
    return nil
  }
}

extension EnvironmentValues {
  @Entry var compactMessage = false
}

/// Intrinsic content height lets recovery copy and actions scroll even when the
/// native search field and keyboard leave only a small content viewport.
struct ContentMessage<Actions: View>: View {
  @Environment(\.compactMessage) private var compact
  let title: String
  let symbol: String
  let description: String
  @ViewBuilder var actions: Actions

  var body: some View {
    VStack(spacing: compact ? 10 : 16) {
      Image(systemName: symbol)
        .font(.largeTitle)
        .foregroundStyle(Color.supportingText)
        .accessibilityHidden(true)
      Text(title)
        .font(.title2.bold())
        .accessibilityAddTraits(.isHeader)
      Text(description)
        .foregroundStyle(Color.supportingText)
      actions
    }
    .multilineTextAlignment(.center)
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity)
    .padding(.horizontal, 24)
    .padding(.vertical, compact ? 10 : 24)
  }
}

/// A file's screen: `content` once `fetch` has loaded the file, under its
/// title, and what the overlay says until then. `content` is given a reload.
struct FileScreen<Value, Content: View>: View {
  /// Finishes "Couldn’t load".
  let what: String
  /// The title until the file's own comes.
  let title: String
  let titled: (Value) -> String
  let fetch: () async throws -> Value
  /// Where the open browser keeps what loaded, for a screen rebuilt by a
  /// layout change to show again without fetching.
  var kept: OpenFileSessions.Key?
  @ViewBuilder let content: (Value, _ reload: @escaping () async -> Void) -> Content
  @State private var loaded: Loaded<Value> = .loading
  @Environment(\.openFileSessions) private var sessions

  var body: some View {
    let shown = shown
    Group {
      if let value = shown.value { content(value, load) } else { Color.clear }
    }
    .overlay(for: shown, what: what, retry: load)
    .navigationTitle(shown.value.map(titled) ?? title)
    .navigationBarTitleDisplayMode(.inline)
    .task {
      if let value = keptValue { loaded = .loaded(value) } else { await load() }
    }
  }

  private var keptValue: Value? { kept.flatMap { sessions?.value($0, as: Value.self) } }

  private var shown: Loaded<Value> {
    if case .loading = loaded, let value = keptValue { .loaded(value) } else { loaded }
  }

  private func load() async {
    guard let result = await Loaded.from(fetch) else { return }
    loaded = result
    if let kept, let value = result.value { sessions?.keep(value, as: kept) }
  }
}

/// The compact navigation title opens to show the complete file name.
struct FileTitle<Status: View>: View {
  let title: String
  @ViewBuilder let status: Status
  @State private var showingTitle = false

  var body: some View {
    VStack(spacing: 1) {
      Text(title).font(.headline).accessibilityAddTraits(.isHeader)
      status.font(.caption).foregroundStyle(Color.supportingText)
    }
    .lineLimit(1)
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    .frame(minHeight: 44)
    .contentShape(.rect)
    .onTapGesture { showingTitle = true }
    .accessibilityShowsLargeContentViewer { Text(title) }
    .popover(isPresented: $showingTitle) {
      ViewThatFits(in: .vertical) {
        fullTitle
        ScrollView { fullTitle }
      }
      .frame(idealWidth: 300, maxHeight: 260)
      .presentationCompactAdaptation(.popover)
    }
  }

  private var fullTitle: some View {
    Text(title)
      .font(.title3.weight(.semibold))
      .fixedSize(horizontal: false, vertical: true)
      .textSelection(.enabled)
      .padding()
  }
}

extension Color {
  static let actionFill = Color(red: 0.12, green: 0.30, blue: 0.77)
  static let ink = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.55, green: 0.73, blue: 1, alpha: 1)
      : UIColor(red: 0.12, green: 0.30, blue: 0.77, alpha: 1)
  })
  static let supportingText = Color.primary.opacity(0.74)
}
