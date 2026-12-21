import LexidrawKit
import SwiftUI

/// A file as every list shows one, whichever list it came from.
protocol FileItem: Identifiable where ID == String {
  var title: String { get }
  var kind: Entry.Kind { get }
  func thumbnail(dark: Bool) -> URL?
}

extension Entry: FileItem {}
extension SearchResult: FileItem {}
extension TrashedEntry: FileItem {}

/// A file in a list: its picture and title, and a line about it.
struct FileRow: View {
  let file: any FileItem
  let caption: String
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.dynamicTypeSize) private var typeSize

  private var showsKind: Bool {
    guard let entry = file as? Entry else { return true }
    return entry.kind != .folder || entry.access != .owner
  }

  private var detail: String { typeSize.isAccessibilitySize ? summary : caption }

  private var summary: String {
    guard let entry = file as? Entry else { return caption }
    switch entry.access {
    case .read: return "Read only"
    case .edit: return "Can edit"
    case .owner:
      if entry.kind == .folder, entry.folderCount > 0 {
        return entry.folderCount == 1 ? "1 folder" : "\(entry.folderCount) folders"
      }
      return entry.updatedAt.formatted(.relative(presentation: .named))
    }
  }

  var body: some View {
    HStack(spacing: 12) {
      if !typeSize.isAccessibilitySize {
        ThumbnailView(url: file.thumbnail(dark: colorScheme == .dark), kind: file.kind)
      }
      VStack(alignment: .leading, spacing: 4) {
        Text(file.title)
          .font(.body.weight(.semibold))
          .foregroundStyle(.primary)
          .lineLimit(nil)
          .fixedSize(horizontal: false, vertical: true)
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 5) {
            if showsKind {
              Text(file.kind.label)
              if !detail.isEmpty { Text("·").accessibilityHidden(true) }
            }
            if !detail.isEmpty { Text(detail) }
          }
          .fixedSize()
          VStack(alignment: .leading, spacing: 2) {
            if showsKind { Text(file.kind.label) }
            if let folder = (file as? SearchResult)?.folder {
              Text("In \(folder.title)").accessibilityLabel(detail)
            } else if !detail.isEmpty {
              Text(summary).accessibilityLabel(detail)
            }
          }
        }
        .fixedSize(horizontal: false, vertical: true)
        .font(.footnote)
        .foregroundStyle(Color.supportingText)
      }
    }
    .multilineTextAlignment(.leading)
    .padding(.vertical, 4)
    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
    .contentShape(.rect)
  }
}

extension FileRow {
  /// When it last changed, and the caller's own tags on it.
  init(entry: Entry) {
    let changed = (entry.kind == .folder ? "Updated " : "") + entry.updatedAt.formatted(.relative(presentation: .named))
    let access: String = switch entry.access {
    case .owner: ""
    case .edit: "Can edit · "
    case .read: "Read only · "
    }
    let folders = entry.kind == .folder && entry.folderCount > 0
      ? "\(entry.folderCount) \(entry.folderCount == 1 ? "folder" : "folders") · " : ""
    self.init(
      file: entry, caption: access + folders + (entry.tags.isEmpty ? changed : "\(changed) · \(entry.tags.joined(separator: ", "))"))
  }
}

extension EnvironmentValues {
  /// The signed-in session, for screens a list opens.
  @Entry var session: Session?
}

/// Immutable navigation identity, independent of listing refreshes.
struct FileReference: FileItem, Hashable {
  let id: String
  let title: String
  let kind: Entry.Kind
  let lightThumbnail: URL?
  let darkThumbnail: URL?

  init(_ file: any FileItem) {
    id = file.id
    title = file.title
    kind = file.kind
    lightThumbnail = file.thumbnail(dark: false)
    darkThumbnail = file.thumbnail(dark: true)
  }
  func thumbnail(dark: Bool) -> URL? { dark ? darkThumbnail : lightThumbnail }
}

extension EnvironmentValues {
  @Entry var openFile: ((any FileItem) -> Void)?
}

/// Opens a folder in the browser, and a file where the app will open it.
struct OpenLink<Label: View>: View {
  let file: any FileItem
  @ViewBuilder let label: Label
  @Environment(\.openFile) private var openFile
  var body: some View {
    if file.kind == .folder {
      NavigationLink(value: Browser.Route.folder(Place.Folder(id: file.id, title: file.title))) { label }
    } else if let openFile {
      Button { openFile(file) } label: { label }
        .buttonStyle(.borderless)
        .tint(.primary)
        .accessibilityHint("Opens this file beside the listing")
    } else {
      NavigationLink(value: Browser.Route.file(FileReference(file))) { label }
    }
  }

}

/// The same file screen whether reached from a listing or a retained search route.
struct FileDestination: View {
  let file: any FileItem
  @Environment(\.session) private var session

  @ViewBuilder var body: some View {
    switch (file.kind, session) {
    case (.drawing, let session?): DrawingScreen(session: session, id: file.id, title: file.title)
    case (.document, let session?): DocumentScreen(session: session, id: file.id, title: file.title)
    case (.url, let session?): LinkScreen(session: session, file: file)
    default: NotYet(title: file.title, systemImage: file.kind.systemImage, feature: "Files open")
    }
  }
}

/// A file's picture in the screen's appearance, or its icon when it has none.
struct ThumbnailView: View {
  let url: URL?
  let kind: Entry.Kind

  var body: some View {
    ZStack {
      RoundedRectangle(cornerRadius: 12).fill(kind.accent.opacity(0.09))
      if let url {
        AsyncImage(url: url) { phase in
          if let image = phase.image {
            image.resizable().scaledToFill()
          } else {
            icon
          }
        }
      } else {
        icon
      }
    }
    .frame(width: 46, height: 46)
    .clipShape(.rect(cornerRadius: 12))
    .accessibilityHidden(true)
  }

  private var icon: some View {
    Image(systemName: kind == .folder ? "folder.fill" : kind.systemImage)
      .font(.system(size: 22, weight: .medium))
      .foregroundStyle(kind.accent)
  }
}

/// Where opening a file will go, said rather than left a dead end.
struct NotYet: View {
  let title: String
  let systemImage: String
  /// What doesn't work yet, as in "Files open".
  let feature: String

  var body: some View {
    ContentUnavailableView(
      title, systemImage: systemImage, description: Text("\(feature) in a later version of the app."))
  }
}

extension Entry.Kind {
  var accent: Color {
    switch self {
    case .folder: .blue
    case .document: .indigo
    case .drawing: .purple
    case .url: .teal
    }
  }

  var systemImage: String {
    switch self {
    case .folder: "folder"
    case .document: "doc.text"
    case .drawing: "scribble.variable"
    case .url: "link"
    }
  }
}

/// Restore a list rebuilt by a change of layout. A relative position survives
/// rows rewrapping at a new width, including the end of the list.
struct ListingPosition: ViewModifier {
  var folder: String?
  let ids: [String]
  @Environment(Browser.self) private var browser

  func body(content: Content) -> some View {
    ScrollViewReader { proxy in
      content
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
          let offset = geometry.contentOffset.y + geometry.contentInsets.top
          let height = geometry.contentSize.height + geometry.contentInsets.top + geometry.contentInsets.bottom
          let travel = max(1, height - geometry.containerSize.height)
          return min(1, max(0, offset / travel))
        } action: { previous, fraction in
          if previous != fraction { browser.scrollAnchors[folder] = fraction }
        }
        .task(id: ids.isEmpty) {
          guard !ids.isEmpty, let fraction = browser.scrollAnchors[folder], fraction > 0 else { return }
          let index = Int((fraction * CGFloat(ids.count - 1)).rounded())
          proxy.scrollTo(ids[index], anchor: UnitPoint(x: 0.5, y: fraction))
        }
    }
  }
}
