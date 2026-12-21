import DrawingKit
import LexidrawKit
import SwiftUI

/// A drawing in the app's appearance as the web shows it in its theme:
/// edited where the user may edit it, and shown read-only elsewhere.
struct DrawingScreen: View {
  let session: Session
  let id: String
  let title: String
  @State private var images: [String: DrawingImage] = [:]
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.openFileSessions) private var sessions

  var body: some View {
    FileScreen(what: "the drawing", title: title, titled: \.title, fetch: {
      try await session.drawing(id)
    }, kept: .init(file: id, part: "drawing")) { stored, reload in
      let theme: DrawingTheme = colorScheme == .dark ? .dark : .light
      if stored.access == .edit {
        DrawingEditorScreen(session: session, drawing: stored, theme: theme, sessions: sessions, reload: reload)
          .id(stored.updatedAt)
      } else {
        DrawingCanvas(elements: stored.elements, background: stored.background, theme: theme, images: images)
          .id(stored.updatedAt)
          .background(Color(cgColor: theme.color(stored.background)).ignoresSafeArea())
          .task(id: stored.updatedAt) {
            await DrawingImages.load(for: stored.elements, drawing: stored.id, session: session) {
              images[$0] = $1
            }
          }
      }
    }
  }
}
