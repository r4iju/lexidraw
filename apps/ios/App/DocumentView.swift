import EditorModelInterface
import LexicalSwift
import LexidrawKit
import SwiftUI
import TextKitEditor

/// Opens the stored native editor and saves accepted edits against the revision read.
struct DocumentScreen: View {
  let session: Session
  let id: String
  let title: String

  var body: some View {
    FileScreen(what: "the document", title: title, titled: \.title, fetch: {
      let stored = try await session.document(id)
      let settings = try DocumentSettings(state: stored.state, appState: stored.appState)
      let font = try await loadDocumentFont(settings, session: session)
      try Task.checkCancellation()
      return try DocumentEditing(session: session, stored: stored, settings: settings, font: font)
    }, kept: .init(file: id, part: "document")) { editing, reload in
      DocumentContent(editing: editing, reload: reload)
        .id(ObjectIdentifier(editing))
    }
  }
}

@MainActor @Observable final class DocumentEditing {
  enum Mode { case editing, readOnly, notYetEditable }
  var isEditing = false
  private(set) var title: String
  private(set) var id: String
  let model: any EditorModel
  let mode: Mode
  let session: Session
  let settings: DocumentSettings
  let font: DocumentFont
  let header: DocumentHeader?
  private let appState: JSONValue?
  private let saver: DocumentSaver
  private var sending: Task<Void, Never>?
  private(set) var status = DocumentSaver.Status.saved
  var conflict = false
  var copyProblem: String?
  private(set) var copying = false
  /// The editor showing this session, which outlives the screen that made it.
  @ObservationIgnored var editorView: EditorView?

  init(session: Session, stored: StoredDocument, settings: DocumentSettings, font: DocumentFont)
    throws
  {
    let model = Editor()
    do { try model.load(stored.state) } catch { throw Unreadable() }
    self.model = model
    self.session = session
    self.settings = settings
    self.font = font
    // A header the web's code can't read isn't shown; the root keeps it.
    header = stored.state["root"]?["$"]?["header"].flatMap { try? DocumentHeader($0, language: settings.language) }
    id = stored.id
    title = stored.title
    appState = stored.appState
    mode = stored.access != .edit ? .readOnly : model.isEditable ? .editing : .notYetEditable
    saver = DocumentSaver(session: session, document: stored.id, readAt: stored.updatedAt)
  }

  func changed() {
    guard mode == .editing else { return }
    if !conflict { status = .unsaved }
    sending = Task { [sending, saver, weak self] in
      await sending?.value
      await saver.changed { @MainActor [weak self] in
        guard let self else { throw CancellationError() }
        return try model.serializedState()
      }
    }
  }

  func followSaving() async {
    let (stream, continuation) = AsyncStream.makeStream(of: DocumentSaver.Status.self)
    await saver.observe { continuation.yield($0) }
    for await status in stream {
      self.status = status
      if status == .conflict { conflict = true }
    }
  }

  func saveNow() async {
    await sending?.value
    await saver.saveNow()
    status = await saver.status
    if status == .conflict { conflict = true }
  }

  func saveImage(_ url: URL, prompt: String, in view: EditorView?) async throws -> DocumentSaveReceipt? {
    guard mode == .editing, !conflict, let view else { return nil }
    let count = DocumentSaveReceipt.imageCount(try model.serializedState()["root"], url: url)
    guard count <= 1 else { return nil }
    if count == 0 {
      view.setEditingEnabled(true)
      guard view.insertGeneratedImage(url, altText: prompt) else { return nil }
    }
    changed()
    await sending?.value
    let receipt = await saver.saveNow()
    status = await saver.status
    if status == .conflict { conflict = true }
    return receipt
  }

  func keepMineAsCopy() async {
    guard !copying else { return }
    copying = true
    defer { copying = false }
    await sending?.value
    do {
      let copy = try await saver.keepMineAsCopy(title: title, appState: appState)
      id = copy.id
      title = copy.title
      conflict = false
      copyProblem = nil
      // Edits made while creating the copy must follow it to its new revision.
      await saver.saveNow()
    } catch {
      copyProblem =
        "Couldn’t finish saving a copy of “\(title)”. Try Keep Mine as a Copy again. \(error.localizedDescription)"
    }
  }
}

private final class DocumentEditorReference {
  weak var view: EditorView?
}

private struct DocumentContent: View {
  @Bindable var editing: DocumentEditing
  @State private var editorReference = DocumentEditorReference()
  @State private var suggestions = DocumentSuggestions()
  @State private var noticeHeight: CGFloat = 44
  let reload: () async -> Void
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.dismiss) private var dismiss
  @State private var leaving = false
  @State private var showingSuggestions = false
  @State private var imageComposer = false
  @State private var agentComposer = false
  @State private var chatComposer = false
  @Environment(\.fileNavigation) private var fileNavigation

  private func chatContext() -> String {
    func text(_ node: JSONValue) -> String {
      let own = node["text"]?.stringValue ?? ""
      return own + (node["children"]?.arrayValue ?? []).map(text).joined(separator: "\n")
    }
    guard let state = try? editing.model.serializedState(), let root = state["root"] else {
      return ""
    }
    return text(root)
  }
  var body: some View {
    GeometryReader { geometry in
      DocumentEditor(editing: editing, reference: editorReference, isEditing: editing.isEditing)
        .padding(.horizontal, max(0, 32 - EditorView.defaultContentMargin))
        .safeAreaInset(edge: .top, spacing: 0) {
          if editing.isEditing, !needsNotice, let usage = suggestions.usage {
            Button {
              showingSuggestions = true
            } label: {
              Label(usage, systemImage: suggestions.blocked ? "exclamationmark.circle" : "sparkles")
                .font(.footnote)
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(.rect)
            }
            .accessibilityIdentifier("Suggestion usage")
          } else if needsNotice {
            ScrollView {
              notice
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { noticeHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: min(noticeHeight, max(44, geometry.size.height * (editing.isEditing ? 0.25 : 0.4))))
          }
        }
    }
      .toolbar(editing.isEditing ? .hidden : .visible, for: .tabBar)
      .navigationBarBackButtonHidden(editing.isEditing || editing.status != .saved || editing.conflict)
      .toolbar {
        if fileNavigation == nil && (editing.isEditing || editing.status != .saved || editing.conflict) {
          ToolbarItem(placement: .topBarLeading) {
            Button("Back", systemImage: "chevron.left") {
              guard !leaving else { return }
              leaving = true
              editorReference.view?.setEditingEnabled(false)
              editing.isEditing = false
              Task {
                await editing.saveNow()
                leaving = false
                if editing.status == .saved && !editing.conflict { dismiss() }
              }
            }
            .accessibilityIdentifier("document back")
            .disabled(leaving)
          }
        }
        ToolbarItem(placement: .principal) {
          FileTitle(title: editing.title) {
            HStack(spacing: 4) {
              if editing.mode == .editing {
                Text(editing.isEditing ? "Editing" : "Reading")
                Text("·").accessibilityHidden(true)
                switch editing.status {
                case .saved: Text("Saved")
                case .unsaved: Text("Unsaved")
                case .saving: Text("Saving…")
                case .failed: Text("Save failed")
                case .conflict: Text("Conflict")
                }
              } else {
                Text("Read only")
              }
            }
          }
        }
        ToolbarItem(placement: .topBarTrailing) {
          Menu("Document options", systemImage: "ellipsis") {
            Button("Comments", systemImage: "bubble.left.and.bubble.right") {
              editorReference.view?.presentComments()
            }
            Section {
              Button("Chat with AI", systemImage: "bubble.left") { chatComposer = true }
              if editing.mode == .editing {
                Button("Generate image", systemImage: "photo.badge.plus") { imageComposer = true }
                Button("Document action", systemImage: "wand.and.stars") {
                  editorReference.view?.setEditingEnabled(false)
                  editing.isEditing = false
                  Task {
                    await editing.saveNow()
                    if editing.status == .saved && !editing.conflict { agentComposer = true }
                  }
                }
                Button("Writing suggestions", systemImage: "text.cursor") {
                  showingSuggestions = true
                }
              }
            }
          }
          .accessibilityHint("Opens comments and AI Power tools for this document.")
        }
        if editing.mode == .editing {
          ToolbarItem(placement: .topBarTrailing) {
            Button(editing.isEditing ? "Done" : "Edit") {
              let enabled = !editing.isEditing
              editorReference.view?.setEditingEnabled(enabled)
              editing.isEditing = enabled
              if enabled { _ = editorReference.view?.becomeFirstResponder() }
              else { Task { await editing.saveNow() } }
            }
            .fontWeight(.semibold)
          }
        }
      }
      .sheet(isPresented: $showingSuggestions) {
        WritingSuggestionSettings(suggestions: suggestions)
          .presentationDetents([.medium, .large])
          .presentationDragIndicator(.visible)
      }
      .sheet(isPresented: $agentComposer, onDismiss: { Task { await reload() } }) {
        DocumentAgentComposer(session: editing.session, document: editing.id)
      }
      .sheet(isPresented: $chatComposer) {
        DocumentChatComposer(session: editing.session, document: editing.id, context: chatContext())
      }
      .sheet(isPresented: $imageComposer) {
        DocumentImageComposer(session: editing.session, document: editing.id) { url, prompt in
          editing.isEditing = true
          return try await editing.saveImage(url, prompt: prompt, in: editorReference.view)
        }
      }
      .onAppear {
        fileNavigation?.register(editorReference) {
          editorReference.view?.setEditingEnabled(false)
          editing.isEditing = false
          await editing.saveNow()
          return editing.status == .saved && !editing.conflict
        }
      }
      .task { await editing.followSaving() }
      .task { await suggestions.load(session: editing.session, editor: editorReference.view, title: editing.title, language: editing.settings.language ?? Locale.autoupdatingCurrent.identifier) }
      .onDisappear {
        suggestions.stop()
        fileNavigation?.unregister(editorReference)
        Task { await editing.saveNow() }
      }
      .onChange(of: scenePhase) { _, phase in
        if phase != .active { suggestions.stop(); Task { await editing.saveNow() } }
        else { Task { await suggestions.load(session: editing.session, editor: editorReference.view, title: editing.title, language: editing.settings.language ?? Locale.autoupdatingCurrent.identifier) } }
      }
  }

  private var needsNotice: Bool {
    if case .failed = editing.status { return true }
    return editing.conflict || editing.mode == .notYetEditable
  }

  private var notice: some View {
    VStack(alignment: .leading, spacing: 10) {
      switch editing.mode {
      case .readOnly: EmptyView()
      case .notYetEditable:
        Label(
          "Read only: this document has parts the app can’t edit yet",
          systemImage: "eye")
        Text("Unsupported: \(ListFormatter.localizedString(byJoining: editing.model.uneditableParts)). The original content is preserved.")
          .foregroundStyle(Color.supportingText)
      case .editing:
        if editing.conflict {
          Label("Newer edits available", systemImage: "exclamationmark.arrow.trianglehead.2.clockwise.rotate.90")
            .fontWeight(.semibold)
          Text(
            "“\(editing.title)” has newer edits. Reload theirs or keep your edits as a separate copy."
          )
          ViewThatFits(in: .horizontal) {
            HStack {
              Button("Reload Theirs") { Task { await reload() } }
              Button("Keep Mine as a Copy") { Task { await editing.keepMineAsCopy() } }
            }
            VStack(alignment: .leading, spacing: 8) {
              Button("Reload Theirs") { Task { await reload() } }
              Button("Keep Mine as a Copy") { Task { await editing.keepMineAsCopy() } }
            }
          }
          .buttonStyle(.bordered)
          .controlSize(.large)
          .disabled(editing.copying)
          if editing.copying { ProgressView("Saving a copy…") }
          if let problem = editing.copyProblem { Text(problem) }
        } else if case .failed(let message) = editing.status {
          Text("Couldn’t save “\(editing.title)”. Try again. \(message)")
          Button("Try Again") { Task { await editing.saveNow() } }
            .buttonStyle(.bordered)
            .controlSize(.large)
        }
      }
    }
    .font(.footnote)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 32)
    .padding(.vertical, 12)
    .background(Color(uiColor: .systemBackground))
    .overlay(alignment: .bottom) { Divider() }
  }
}

private struct DocumentEditor: UIViewRepresentable {
  let editing: DocumentEditing
  let reference: DocumentEditorReference
  let isEditing: Bool

  func makeUIView(context: Context) -> NativeEditorHost {
    // A screen rebuilt by a layout change takes over the session's editor,
    // with its scroll position, loaded embeds and undo history.
    if let view = editing.editorView {
      view.setEditingEnabled(isEditing && editing.mode == .editing)
      reference.view = view
      return NativeEditorHost(editor: view)
    }
    let view = EditorView(
      model: editing.model, isEditable: editing.mode == .editing,
      language: editing.settings.language, font: editing.font)
    view.onChange = { [weak editing] in editing?.changed() }
    view.documentHeader = editing.header
    let accountIdentity = Task { [session = editing.session] in try? await session.identity() }
    view.configureNestedEmbeds = { [weak editing] nested in
      guard let editing else { return }
      nested.configureSocialNodes(userID: nil, author: "Guest")
      Task { [weak nested] in
        guard let identity = await accountIdentity.value else { return }
        nested?.configureSocialNodes(userID: identity.id, author: identity.name)
      }
      configureNativeMedia(nested, session: editing.session)
      configureMediaCaptions(nested)
      nested.mediaOrigin = (Bundle.main.object(forInfoDictionaryKey: "LexidrawServerURL") as? String).flatMap(URL.init(string:))
      configureEmbeddedDrawings(nested)
      configureHTMLBlocks(nested, session: editing.session, documentID: editing.id)
      configureRenderedEmbeds(nested, session: editing.session, fontFamily: editing.settings.fontFamily)
      configureArticleBlocks(nested, session: editing.session, fontFamily: editing.settings.fontFamily)
      if nested.isEditable && nested.supportsRichText {
        nested.uploadImage = { [weak editing] data in
          guard let editing else { throw CancellationError() }
          return try await editing.session.uploadImage(data, in: editing.id)
        }
        nested.uploadVideo = { [weak editing] data in
          guard let editing else { throw CancellationError() }
          return try await editing.session.uploadVideo(data, in: editing.id)
        }
        nested.insertionActions += nested.imageInsertionActions + nested.socialInsertionActions + [drawingInsertionAction(for: nested)] + renderedInsertionActions(for: nested) + [articleInsertionAction(for: nested, session: editing.session)]

      }
    }
    view.configureNestedEmbeds?(view)
    view.setEditingEnabled(isEditing && editing.mode == .editing)
    reference.view = view
    editing.editorView = view
    return NativeEditorHost(editor: view)
  }

  func updateUIView(_ view: NativeEditorHost, context: Context) {
    reference.view?.setEditingEnabled(isEditing && editing.mode == .editing)
  }
}


/// Keep UIKit's UITextInput accessible and list its native panels beside it.
@MainActor final class NativeEditorHost: UIView {
  private let editor: EditorView
  init(editor: EditorView) {
    self.editor = editor
    super.init(frame: .zero)
    if editor.superview == nil { addSubview(editor) }
  }
  required init?(coder: NSCoder) { fatalError("NativeEditorHost is made in code") }
  override func layoutSubviews() {
    super.layoutSubviews()
    // The outgoing host can finish a layout pass after the new one takes the editor.
    guard editor.superview === self else { return }
    // Text keeps a readable line length on a wide screen, as UIKit's readable
    // guide sets it for the reader's text size, and stays scrollable edge to edge.
    let margins = directionalLayoutMargins.leading + directionalLayoutMargins.trailing
    let beyondReadable = max(bounds.width - margins - readableContentGuide.layoutFrame.width, 0)
    let margin = EditorView.defaultContentMargin + beyondReadable / 2
    if editor.contentMargin != margin { editor.contentMargin = margin }
    editor.frame = bounds
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    // Navigation may construct offscreen copies. Only a visible host can
    // take the live editor (and its selection) from the previous layout.
    guard window != nil, editor.superview !== self else { return }
    addSubview(editor)
    setNeedsLayout()
    guard editor.isEditable, !editor.keyboardDismissed else { return }
    Task { @MainActor [weak self] in
      guard let self, editor.superview === self, window != nil, editor.isEditable else { return }
      _ = editor.becomeFirstResponder()
    }
  }

  override var accessibilityElements: [Any]? {
    get { editor.isAccessibilityElement ? [editor] + editor.visibleEmbeddedAccessibilityViews : [editor] }
    set {}
  }
}

@MainActor func configureNativeMedia(_ view: EditorView, session: Session) {
  view.mediaImageLoader = nativeMediaImageLoader(session: session)
}

@MainActor func nativeMediaImageLoader(session: Session) -> MediaImageLoader {
  { source in
    if source.path.hasPrefix("/api/generated-images/") {
      let bytes = try await session.savedGeneratedImage(source)
      guard let image = UIImage(data: bytes) else { throw URLError(.cannotDecodeContentData) }
      return image
    }
    return try await NativeMediaImages.load(source, rasterizeSVG: { svg in
      let preview = try await session.rasterizeSVG(svg)
      guard let image = UIImage(data: preview.png), let bitmap = image.cgImage else { throw URLError(.cannotDecodeContentData) }
      let scale = Double(max(bitmap.width, bitmap.height)) / max(preview.width, preview.height)
      return UIImage(cgImage: bitmap, scale: scale, orientation: .up)
    })
  }
}
