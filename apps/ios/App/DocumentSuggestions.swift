import Foundation
import LexidrawKit
import SwiftUI
import TextKitEditor

@MainActor @Observable final class DocumentSuggestions {
  private(set) var enabled = false
  private(set) var saving = false
  private(set) var loading = true
  private(set) var blocked = false

  var usage: String? {
    guard enabled, mode == .pro else { return nil }
    guard let allowance else { return "Pro suggestions paused · Check credits" }
    let status = blocked ? "Pro suggestions paused" : "Pro suggestions"
    return "\(status) · \(credits(allowance.availableSubcredits)) left · \(credits(allowance.recentSuggestions)) used"
  }

  private(set) var message = "Writing suggestions off"
  private(set) var allowance: ProAllowance?
  private var local = NativeLocalText()
  private var byok: NativeBYOK?
  private weak var editor: EditorView?
  private var mode: AIPowerPreference = .local
  private var session: Session?
  private var title = ""
  private var locale = Locale.autoupdatingCurrent
  private var revision = UUID()
  private var admissionNotice: String?

  func load(session: Session, editor: EditorView?, title: String, language: String) async {
    stop()
    loading = true
    saving = false
    allowance = nil
    byok = nil
    enabled = false
    admissionNotice = nil
    let revision = revision
    defer { if revision == self.revision { loading = false } }
    self.session = session
    self.editor = editor
    self.title = title
    locale = Locale(identifier: language)
    do {
      async let selected = session.powerPreference()
      async let optedIn = session.writingSuggestionsEnabled()
      let mode = try await selected
      let enabled = try await optedIn
      let byok = mode == .byok ? try await session.nativeAI() : nil
      let allowance = mode == .pro ? try await session.proAllowance() : nil
      guard self.revision == revision, !Task.isCancelled else { return }
      self.mode = mode
      self.enabled = enabled
      self.byok = byok
      self.allowance = allowance
      configure()
    } catch {
      guard self.revision == revision, !Task.isCancelled else { return }
      enabled = false
      message = "Suggestions unavailable. Check AI Power."
    }
  }
  func setEnabled(_ value: Bool) async {
    guard let session, !loading, !saving else { return }
    saving = true
    stop()
    let revision = revision
    defer { if revision == self.revision { saving = false } }
    do {
      try await session.setWritingSuggestionsEnabled(value)
      guard self.revision == revision, !Task.isCancelled else { return }
      enabled = value
      configure()
    } catch {
      guard self.revision == revision else { return }
      blocked = true
      message = "Couldn’t save this change. Try again."
    }
  }
  func stop() {
    revision = UUID()
    editor?.setWritingSuggestions(nil)
    local.cancel()
    byok?.cancel()
  }
  private func configure() {
    blocked = true
    guard enabled else {
      message = "Use AI Power to suggest text as you write. Tap a suggestion to insert it."
      return
    }
    switch mode {
    case .local:
      let availability = local.availability(locale: locale)
      guard availability == .available else {
        message = availability.message
        return
      }
      message = "On · Apple Intelligence · no Pro credits"
    case .byok:
      guard byok?.hasKey == true else {
        message = "Set up your key on this device in AI Power."
        return
      }
      message = "On · your provider key · no Pro credits"
    case .pro:
      guard allowance?.entitled == true else {
        message = "Pro Coming soon. Private allowance required."
        return
      }
      guard let maximum = allowance?.verifiedAutocompleteMaximum else {
        message = "Pro suggestion rates could not be verified for the active period. Reload AI Power."
        return
      }
      guard (allowance?.availableSubcredits ?? 0) >= maximum else {
        message = "Not enough allowance for another suggestion."
        return
      }
      message = "On · Pro suggestions metered in aggregate"
    }
    blocked = false
    editor?.onWritingSuggestionStatus = { [weak self] status in
      guard let self else { return }
      message = admissionNotice ?? status
    }
    editor?.setWritingSuggestions { [weak self] input in
      guard let self, let session else { throw CancellationError() }
      switch mode {
      case .local:
        return try await local.suggest(
          title: title, before: input.before, after: input.after, locale: locale)
      case .byok:
        guard let byok else { throw NativeAIError.missingKey }
        return try await withTaskCancellationHandler {
          try await byok.suggest(title: title, before: input.before, after: input.after)
        } onCancel: {
          Task { @MainActor in byok.cancel() }
        }
      case .pro:
        guard let maximum = allowance?.verifiedAutocompleteMaximum,
          (allowance?.availableSubcredits ?? 0) >= maximum else {
          throw AutocompleteProError.unavailable
        }
        let requestRevision = revision
        let text: String
        do { text = try await session.autocompletePro(title: title, before: input.before, after: input.after) }
        catch {
          await refreshAllowance(session: session, revision: requestRevision)
          throw error
        }
        // Settlement owns this output. Status refresh only controls the next request.
        await refreshAllowance(session: session, revision: requestRevision)
        guard revision == requestRevision else { throw CancellationError() }
        return text
      }
    }
  }
  private func refreshAllowance(session: Session, revision: UUID) async {
    let value: ProAllowance?
    do { value = try await session.proAllowance() } catch { value = nil }
    guard self.revision == revision else { return }
    allowance = value
    if let value, let maximum = value.verifiedAutocompleteMaximum {
      admissionNotice = value.availableSubcredits < maximum
        ? "Allowance exhausted for new suggestions. Completed text is retained." : nil
    } else {
      admissionNotice = "Allowance could not be refreshed. New suggestions are blocked. Reload AI Power."
    }
    blocked = admissionNotice != nil
    if let admissionNotice { message = admissionNotice }
  }
}

struct WritingSuggestionSettings: View {
  let suggestions: DocumentSuggestions
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Toggle("Suggest as I type", isOn: Binding(
            get: { suggestions.enabled },
            set: { value in Task { await suggestions.setEnabled(value) } }
          ))
          .accessibilityIdentifier("writing-suggestions-opt-in")
          .disabled(suggestions.loading || suggestions.saving)
        } footer: {
          if suggestions.loading || suggestions.saving {
            ProgressView(suggestions.loading ? "Loading…" : "Saving…")
          } else {
            Text(suggestions.message).accessibilityIdentifier("writing-suggestions-status")
          }
        }
        if let allowance = suggestions.allowance {
          Section("Pro credits") {
            LabeledContent("Available", value: credits(allowance.availableSubcredits))
            LabeledContent("Reserved", value: credits(allowance.reservedSubcredits))
            LabeledContent("Recent suggestions", value: credits(allowance.recentSuggestions))
          }
          .monospacedDigit()
        }
      }
      .navigationTitle("Writing suggestions")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Close suggestions", systemImage: "checkmark") { dismiss() }
            .disabled(suggestions.saving)
        }
      }
    }
    .interactiveDismissDisabled(suggestions.saving)
  }
}

private extension ProAllowance {
  var recentSuggestions: Int64 {
    history.filter { $0.feature == "autocomplete" }.reduce(Int64(0)) { $0 + $1.charged }
  }
}

private func credits(_ value: Int64) -> String {
  (Double(value) / 1_000_000).formatted(.number.precision(.fractionLength(0...6)))
}
