import SwiftUI
import UIKit

enum ListingAnchor: Equatable {
  case bottom
  case row(String)
}

struct ListingPosition: ViewModifier {
  var folder: String?
  @Environment(Browser.self) private var browser
  @State private var viewport = ListingViewport()

  func body(content: Content) -> some View {
    ScrollViewReader { proxy in
      content
        .environment(\.listingViewport, viewport)
        .onAppear { viewport.start(browser: browser, folder: folder, proxy: proxy) }
        .onDisappear { viewport.stop() }
    }
  }
}

extension View {
  func listingRow(_ id: String) -> some View {
    background { ListingRow(id: id).allowsHitTesting(false).accessibilityHidden(true) }
      .id(id)
  }
}

extension EnvironmentValues {
  @Entry fileprivate var listingViewport: ListingViewport?
}

/// Resolve the enclosing scroll view from inside a row so that adjacent columns,
/// sheets and the other tabs cannot be mistaken for this listing.
private struct ListingRow: UIViewRepresentable {
  let id: String
  @Environment(\.listingViewport) private var viewport

  func makeUIView(context: Context) -> Marker { Marker() }

  func updateUIView(_ row: Marker, context: Context) {
    row.id = id
    row.viewport = viewport
    row.connect()
  }

  final class Marker: UIView {
    var id = ""
    weak var viewport: ListingViewport?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      connect()
    }

    func connect() {
      guard window != nil else { return }
      var parent = superview
      while let view = parent {
        if let list = view as? UIScrollView {
          viewport?.attach(self, to: list)
          return
        }
        parent = view.superview
      }
    }
  }
}

/// The native list can move without delivering a SwiftUI scroll phase.
/// Sample its presented geometry after layout, without driving a display loop
/// or replacing the list's own delegate.
@MainActor
private final class ListingViewport {
  private weak var browser: Browser?
  private var folder: String?
  private var proxy: ScrollViewProxy?
  private weak var list: UIScrollView?
  private let rows = NSHashTable<ListingRow.Marker>.weakObjects()
  private var updates: UIUpdateLink?
  private var previous: Snapshot?

  isolated deinit { updates?.isEnabled = false }

  private struct Snapshot {
    let size: CGSize
    let orientation: UIInterfaceOrientation
    let textSize: UIContentSizeCategory
    let inset: UIEdgeInsets
    let y: CGFloat
    let bottom: CGFloat
    let dragging: Bool
    let decelerating: Bool

    @MainActor init(_ list: UIScrollView) {
      size = list.bounds.size
      orientation = list.window?.windowScene?.effectiveGeometry.interfaceOrientation ?? .unknown
      textSize = list.traitCollection.preferredContentSizeCategory
      inset = list.adjustedContentInset
      y = list.contentOffset.y
      bottom = list.contentSize.height + inset.bottom - size.height
      dragging = list.isDragging
      decelerating = list.isDecelerating
    }

    var atEnd: Bool { y >= bottom - 2 }
    var atStart: Bool { y <= -inset.top + 1 }

    func resized(from old: Self?) -> Bool {
      size != old?.size || orientation != old?.orientation || textSize != old?.textSize
        || inset.left != old?.inset.left || inset.right != old?.inset.right
    }
  }

  func start(browser: Browser, folder: String?, proxy: ScrollViewProxy) {
    self.browser = browser
    self.folder = folder
    self.proxy = proxy
    previous = nil
    updates?.isEnabled = true
  }

  func stop() {
    updates?.isEnabled = false
    browser = nil
    proxy = nil
  }

  func attach(_ row: ListingRow.Marker, to list: UIScrollView) {
    if self.list !== list {
      updates?.isEnabled = false
      self.list = list
      previous = nil
      rows.removeAllObjects()
      let link = UIUpdateLink(view: list)
      link.addAction(to: .afterUpdateComplete) { [weak self] _, _ in self?.update() }
      link.isEnabled = browser != nil
      updates = link
    }
    rows.add(row)
  }

  private func update() {
    guard let browser, let list, list.window != nil, !list.bounds.isEmpty else { return }
    // A stack can lay out its covered listing at the top while moving a file between panes.
    guard browser.path.last?.file == nil else {
      previous = nil
      return
    }
    let current = Snapshot(list)
    let old = previous
    let resized = current.resized(from: old)
    // A newly mounted split list can animate to the top after its first layout.
    // Only a drag on this list can start a scroll that replaces the saved anchor.
    let followingDrag = !resized && (old?.dragging == true || old?.decelerating == true)
    let userScroll = current.dragging || (followingDrag && current.decelerating)
    if current.bottom <= -current.inset.top + 1
      || (!userScroll && (list.isScrollAnimating || current.decelerating)) {
      previous = nil
      return
    }
    guard userScroll || !list.isTracking else { return }
    previous = current
    if userScroll || followingDrag {
      if current.atStart {
        browser.scrollAnchors[folder] = nil
      } else if current.atEnd {
        browser.scrollAnchors[folder] = .bottom
      } else if let id = centeredRow(in: list) {
        browser.scrollAnchors[folder] = .row(id)
      }
      return
    }

    switch browser.scrollAnchors[folder] {
    case .bottom:
      // Estimated row heights can change again after a rotation. The final
      // inset and measured content extent determine the real bottom.
      guard !current.atEnd, resized || old?.bottom != current.bottom
        || (old?.atStart == false && current.atStart) else { return }
      list.setContentOffset(CGPoint(x: list.contentOffset.x, y: current.bottom), animated: false)
      previous = Snapshot(list)
    case .row(let id) where resized:
      proxy?.scrollTo(id, anchor: .center)
    default: break
    }
  }

  private func centeredRow(in list: UIScrollView) -> String? {
    let center = list.bounds.inset(by: list.adjustedContentInset).midY
    var nearest: String?
    var distance = CGFloat.infinity
    for row in rows.allObjects where row.window != nil && row.isDescendant(of: list) {
      let delta = abs(row.convert(row.bounds, to: list).midY - center)
      if delta < distance {
        nearest = row.id
        distance = delta
      }
    }
    return nearest
  }
}
