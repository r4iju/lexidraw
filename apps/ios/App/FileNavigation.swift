import SwiftUI

/// File replacement waits for the current editor’s save boundary.
@MainActor @Observable
final class FileNavigation {
  private var prepareToLeave: (() async -> Bool)?
  private var owner: ObjectIdentifier?

  func register(_ owner: AnyObject, prepare: @escaping () async -> Bool) {
    self.owner = ObjectIdentifier(owner)
    prepareToLeave = prepare
  }

  func unregister(_ owner: AnyObject) {
    guard self.owner == ObjectIdentifier(owner) else { return }
    self.owner = nil
    prepareToLeave = nil
  }
  private(set) var changing = false

  func perform(_ change: @escaping () -> Void, completed: @escaping (Bool) -> Void = { _ in }) {
    let prepare = prepareToLeave
    Task { completed(await navigate(prepare: prepare, change)) }
  }

  @discardableResult
  func navigate(_ change: () -> Void) async -> Bool {
    await navigate(prepare: prepareToLeave, change)
  }

  private func navigate(prepare: (() async -> Bool)?, _ change: () -> Void) async -> Bool {
    guard !changing else { return false }
    changing = true
    defer { changing = false }
    guard await prepare?() ?? true else { return false }
    change()
    return true
  }
}

extension EnvironmentValues {
  @Entry var fileNavigation: FileNavigation?
  @Entry var phoneDrawingNavigation: FileNavigation?
  /// Nil outside the browser, where screens keep the device's own layout.
  @Entry var browserLayout: BrowserLayout?
  @Entry var openFileSessions: OpenFileSessions?
}

/// Follows the window's width rather than the device, so folding, rotating
/// and resizing a window switch it while the app runs.
enum BrowserLayout: Hashable {
  /// Destinations in a tab bar; a file opens over its listing.
  case tabs
  /// Destinations in a sidebar; a file opens beside its listing.
  case split

  init(_ width: UserInterfaceSizeClass?) {
    self = width == .regular ? .split : .tabs
  }

  @MainActor static var device: BrowserLayout {
    UIDevice.current.userInterfaceIdiom == .phone ? .tabs : .split
  }
}

/// The editing sessions of a browser's open files. A layout change rebuilds
/// the screens that show them; the new screens take up the same session, with
/// its unsaved edits and the revision it saves against, instead of loading
/// the file again and conflicting with the save still under way.
@MainActor final class OpenFileSessions {
  struct Key: Hashable {
    let file: String
    let part: String
  }

  private var kept: [Key: Any] = [:]

  func value<Value>(_ key: Key, as type: Value.Type = Value.self) -> Value? {
    kept[key] as? Value
  }

  func keep(_ value: Any, as key: Key) {
    kept[key] = value
  }

  /// Ends the sessions of files no longer open.
  func retain(_ files: Set<String>) {
    kept = kept.filter { files.contains($0.key.file) }
  }
}
