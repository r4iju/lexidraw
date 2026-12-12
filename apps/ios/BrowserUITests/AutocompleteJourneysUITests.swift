import XCTest

@MainActor final class AutocompleteJourneysUITests: XCTestCase {
  private func journey(_ source: String) throws {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchEnvironment["BROWSER_SCENARIO"] = "autocomplete-" + source
    app.launch()
    defer { app.terminate() }
    XCTAssertTrue(app.staticTexts["Readme"].waitForExistence(timeout: 5))
    app.staticTexts["Readme"].firstMatch.tap()
    XCTAssertTrue(app.buttons["Edit"].waitForExistence(timeout: 5))
    app.buttons["Edit"].tap()
    XCTAssertTrue(app.buttons["editor lists"].waitForExistence(timeout: 5))
    let editor = app.textViews.firstMatch
    XCTAssertFalse(app.switches["writing-suggestions-opt-in"].exists)
    XCTAssertLessThanOrEqual(editor.frame.minY, app.navigationBars.firstMatch.frame.maxY + 8)
    let toggle = app.switches["writing-suggestions-opt-in"]
    func openSuggestions() {
      app.buttons["Document options"].tap()
      app.buttons["Writing suggestions"].tap()
    }
    openSuggestions()
    XCTAssertTrue(toggle.waitForExistence(timeout: 5))
    XCTAssertEqual(toggle.value as? String, "0")
    toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
    XCTAssertEqual(toggle.value as? String, "1")
    app.buttons["Close suggestions"].tap()
    editor.tap()
    editor.typeText("The capital of France is ")
    let accept = app.buttons["accept-writing-suggestion"]
    XCTAssertTrue(accept.waitForExistence(timeout: 30), app.debugDescription)
    if source == "local" {
      print("PHYSICAL_LOCAL_SUGGESTION_READY")
      Thread.sleep(forTimeInterval: 4)
    }
    let before = editor.value as? String ?? ""
    XCTAssertFalse(before.contains(source == "local" ? "Paris" : "sentence."))
    let evidence = XCTAttachment(screenshot: app.screenshot())
    evidence.name = "283-\(source)-unaccepted-editor-suggestion"
    evidence.lifetime = .keepAlways
    add(evidence)
    accept.tap()
    XCTAssertNotEqual(editor.value as? String, before)
    if source == "pro" {
      XCTAssertTrue(app.buttons["Suggestion usage"].exists)
      app.buttons["Suggestion usage"].tap()
    } else {
      openSuggestions()
    }
    toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
    XCTAssertEqual(toggle.value as? String, "0")
    app.buttons["Close suggestions"].tap()
    XCTAssertFalse(accept.exists)
  }
  func testProEditorUsesAggregateAllowanceAndExplicitAcceptance() throws { try journey("pro") }
  func testBYOKEditorUsesDeviceTransportAndExplicitAcceptance() throws { try journey("byok") }
  func testPhysicalLocalEditorUsesActualModelAndExplicitAcceptance() throws {
    guard ProcessInfo.processInfo.environment["LEXIDRAW_PHYSICAL_LOCAL_CHECK"] == "1" else {
      throw XCTSkip("Explicit physical local compute only")
    }
    try journey("local")
  }
}
