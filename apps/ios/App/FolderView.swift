import LexidrawKit
import SwiftUI

/// Library, or a folder, with a shortcut to the global Search destination.
struct FolderView: View {
  let session: Session
  /// Nil for Home.
  let folder: Place.Folder?
  @Environment(Browser.self) private var browser
  @Environment(\.browserLayout) private var browserLayout
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var shown: Loaded<Shown> = .loading

  /// A folder's contents, where it is, and the tags that could narrow it.
  private struct Shown {
    let listing: Listing
    /// Nil for Home.
    let place: Place?
    let ownTags: [String]

    var isEmpty: Bool { listing.folders.isEmpty && listing.files.isEmpty }
  }

  var body: some View {
    List {
      if let listing = shown.value?.listing {
        ListingSections(listing: listing)
      }
    }
    .modifier(ListingPosition(folder: folder?.id, ids: shown.value.map {
      ($0.listing.folders + $0.listing.files).map(\.id)
    } ?? []))
    .overlay(
      for: shown, what: title, retry: load,
      isEmpty: \.isEmpty
    ) {
      if browser.tags.isEmpty {
        ContentMessage(
          title: "Nothing here yet", symbol: folder == nil ? "doc.badge.plus" : "folder",
          description: mayCreate
            ? "Start with a document, a drawing, or a folder."
            : "You can view this folder. Files added by its editors will appear here."
        ) {
          if mayCreate {
            NewMenu(folder: folder, title: typeSize.isAccessibilitySize ? "Create" : "Create your first file")
              .accessibilityLabel("Create your first file")
              .buttonStyle(.borderedProminent)
              .controlSize(.large)
              .tint(.actionFill)
              .foregroundStyle(.white)
          }
        }
      } else {
        ContentUnavailableView(
          "No files tagged \(browser.tags.sorted().formatted(.list(type: .and)))",
          systemImage: "tag")
      }
    }
    .safeAreaInset(edge: .top, spacing: 0) {
      if !browser.tags.isEmpty {
        FilterHint()
          .padding(.horizontal, 32)
          .padding(.vertical, 4)
          .background(Color(uiColor: .systemGroupedBackground))
      }
    }
    .accountControl()
    .navigationTitle(title)
    // A large title hides the breadcrumbs' menu until the list scrolls.
    .navigationBarTitleDisplayMode(folder == nil ? .automatic : .inline)
    .modifier(PhoneFolderTitleMenu(place: shown.value?.place))
    .toolbar {
      if (browserLayout ?? .device) == .split, let place = shown.value?.place {
        ToolbarItem(placement: .principal) {
          Menu {
            Breadcrumbs(place: place)
          } label: {
            HStack(spacing: 6) {
              Text(title).font(.headline).lineLimit(1)
              Image(systemName: "chevron.down").font(.caption)
            }
            .frame(minHeight: 44)
          }
          .accessibilityLabel("Folder location: \(title)")
        }
      }
      if let current = shown.value, !current.isEmpty || !current.ownTags.isEmpty || !browser.tags.isEmpty {
        ToolbarItem {
          TagFilter(ownTags: current.ownTags)
        }
      }
      if mayCreate {
        ToolbarItem {
          NewMenu(folder: folder)
        }
      }
      if folder == nil && (browserLayout ?? .device) == .tabs {
        ToolbarItem(placement: .topBarLeading) {
          NavigationLink {
            TrashView(session: session)
          } label: {
            Label("Trash", systemImage: "trash")
          }
        }
      }
    }
    .task(id: LoadKey(reloads: browser.reloads, tags: browser.tags)) { await load() }
    .refreshable { await load() }
  }

  private var title: String {
    shown.value?.place?.title ?? folder?.title
      ?? "Library"
  }

  /// Anyone may make files at Home; in a folder, only who may edit it.
  private var mayCreate: Bool {
    folder == nil || shown.value?.place.map { $0.access >= .edit } == true
  }

  private struct LoadKey: Equatable {
    let reloads: Int
    let tags: Set<String>
  }

  private func load() async {
    if shown.value == nil { shown = .loading }
    let loaded = await Loaded.from {
      async let listing = session.listing(of: folder?.id, taggedWith: browser.tags.sorted())
      async let tags = session.tags()
      let place: Place? = if let folder { try await session.place(of: folder.id) } else { nil }
      return Shown(listing: try await listing, place: place, ownTags: try await tags)
    }
    if let loaded { shown = loaded }
  }

}

/// The folders above this one that the caller may open, from Home down; the
/// server leaves out the rest.
private struct PhoneFolderTitleMenu: ViewModifier {
  let place: Place?
  @Environment(\.browserLayout) private var browserLayout

  @ViewBuilder func body(content: Content) -> some View {
    if (browserLayout ?? .device) == .tabs {
      content.toolbarTitleMenu {
        if let place { Breadcrumbs(place: place) }
      }
    } else { content }
  }
}

private struct Breadcrumbs: View {
  let place: Place
  @Environment(Browser.self) private var browser

  var body: some View {
    Button(browser.root == .section(.search) ? "Search results" : "Library",
      systemImage: browser.root == .section(.search) ? "magnifyingglass" : "house") {
      browser.show(browser.root == .section(.search) ? .search : .home)
    }
    ForEach(place.ancestors) { ancestor in
      Button(ancestor.title, systemImage: "folder") { browser.back(to: ancestor) }
    }
  }
}

private struct ListingSections: View {
  let listing: Listing
  @Environment(Browser.self) private var browser

  var body: some View {
    if !listing.folders.isEmpty {
      Section {
        ForEach(listing.folders) { folder in
          Button {
            browser.path.append(.folder(Place.Folder(id: folder.id, title: folder.title)))
          } label: {
            FileRow(entry: folder)
              .contentShape(.rect)
          }
          .buttonStyle(.borderless)
          .tint(.primary)
          .accessibilityLabel(folder.title)
          .accessibilityValue(folder.access == .read ? "Read only folder" : "Folder")
          .accessibilityHint("Opens this folder")
          .fileActions(for: folder)
        }
      } header: { Text("Folders").foregroundStyle(Color.primary) }
    }
    if !listing.files.isEmpty {
      Section {
        ForEach(listing.files) { file in
          OpenLink(file: file) { FileRow(entry: file) }
            .fileActions(for: file)
        }
      } header: { Text("Files").foregroundStyle(Color.primary) }
    }
  }
}

private struct NewMenu: View {
  let folder: Place.Folder?
  var title = "New"
  @Environment(FileActions.self) private var actions

  var body: some View {
    Menu {
      ForEach(Entry.Kind.blank, id: \.self) { kind in
        Button(kind.label, systemImage: kind.systemImage) {
          Task { await actions.create(kind, in: folder) }
        }
      }
    } label: {
      Label(title, systemImage: "plus")
    }
  }
}

/// Says what is narrowing the listing, so a filter set in another folder never
/// makes this one look emptier than it is without a reason.
private struct FilterHint: View {
  @Environment(Browser.self) private var browser

  var body: some View {
    let tags = browser.tags.sorted()
    HStack(spacing: 8) {
      ViewThatFits(in: .horizontal) {
        Label("Tagged \(tags.formatted(.list(type: .and)))", systemImage: "line.3.horizontal.decrease.circle")
          .fixedSize()
          .foregroundStyle(Color.supportingText)
        TagFilter(ownTags: tags, selectedOnly: true)
      }
      Spacer()
      Button { browser.tags = [] } label: {
        Text("Clear").frame(minWidth: 44, minHeight: 44).contentShape(.rect)
      }
      .accessibilityLabel("Clear filters")
      .buttonStyle(.borderless)
      .fixedSize()
    }
    .font(.subheadline)
  }
}

private struct TagFilter: View {
  /// The caller's own tags; a reader never sees an owner's.
  let ownTags: [String]
  var selectedOnly = false
  @Environment(Browser.self) private var browser
  @State private var explainingTags = false

  var body: some View {
    if ownTags.isEmpty && browser.tags.isEmpty {
      Button("Filter by Tags", systemImage: "line.3.horizontal.decrease.circle") {
        explainingTags = true
      }
      .accessibilityHint("No tags yet. Explains how to add them.")
      .popover(isPresented: $explainingTags) {
        VStack(spacing: 12) {
          Text("Tag files on the web first.")
            .font(.headline)
            .foregroundStyle(Color.primary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
          Button("OK") { explainingTags = false }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .tint(.actionFill)
            .foregroundStyle(.white)
        }
        .padding(20)
        .frame(idealWidth: 280, maxWidth: 280)
        .presentationCompactAdaptation(.popover)
      }
    } else {
      Menu {
        ForEach(ownTags, id: \.self) { tag in
          Toggle(tag, isOn: chosen(tag))
        }
        if !browser.tags.isEmpty {
          Divider()
          Button("Show All Files", systemImage: "xmark.circle") { browser.tags = [] }
        }
      } label: {
        if selectedOnly {
          Label(ownTags.count == 1 ? "1 tag" : "\(ownTags.count) tags",
            systemImage: "line.3.horizontal.decrease.circle.fill")
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(.rect)
        } else {
          Label("Filter by Tags", systemImage: browser.tags.isEmpty
            ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
        }
      }
      .accessibilityLabel(selectedOnly ? "Selected tags" : "Filter by Tags")
      .accessibilityValue(browser.tags.sorted().formatted(.list(type: .and)))
      .accessibilityHint(selectedOnly ? "Remove a tag or show all files." : "Choose tags to filter the file list.")
    }
  }

  private func chosen(_ tag: String) -> Binding<Bool> {
    Binding {
      browser.tags.contains(tag)
    } set: { on in
      if on { browser.tags.insert(tag) } else { browser.tags.remove(tag) }
    }
  }
}
