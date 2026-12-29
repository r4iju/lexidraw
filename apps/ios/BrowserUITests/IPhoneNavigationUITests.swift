import XCTest

/// The signed-in iPhone journey uses the real browser with fixture-backed services.
final class IPhoneNavigationUITests: XCTestCase {
  func testDocumentOptionsDistinguishActiveAndResolvedEmptyComments() {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launch()
    XCTAssertTrue(app.staticTexts["Readme"].waitForExistence(timeout: 5))
    app.staticTexts["Readme"].firstMatch.tap()
    XCTAssertTrue(app.buttons["Document options"].waitForExistence(timeout: 5))
    app.buttons["Document options"].tap()
    app.buttons["Comments"].tap()
    XCTAssertTrue(app.tables["No active comments"].waitForExistence(timeout: 5))
    app.buttons["Resolved"].tap()
    XCTAssertTrue(app.tables["No resolved comments"].waitForExistence(timeout: 5))
  }

  func testHorizontalTableScrollingDoesNotSwipeBackOutOfTheDocument() throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { throw XCTSkip("Phone back swipe") }
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    let app = XCUIApplication()
    app.launchEnvironment["BROWSER_SCENARIO"] = "wide-table"
    app.launch()
    XCTAssertTrue(app.staticTexts["Readme"].waitForExistence(timeout: 5))
    app.staticTexts["Readme"].tap()
    XCTAssertTrue(app.buttons["Edit"].waitForExistence(timeout: 5))
    let editor = app.textViews.firstMatch
    XCTAssertTrue(app.staticTexts["Saved"].waitForExistence(timeout: 5))
    let origin = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero)
    let tableY = app.staticTexts["Saved"].frame.maxY + 45
    let left = origin.withOffset(CGVector(dx: editor.frame.minX + 2, dy: tableY))
    let right = origin.withOffset(CGVector(dx: editor.frame.maxX - 40, dy: tableY))
    for _ in 0..<3 {
      left.press(forDuration: 0.05, thenDragTo: right)
      XCTAssertTrue(app.buttons["Edit"].exists, "Dragging at the table's leading boundary must stay in the document")
    }
    right.press(forDuration: 0.05, thenDragTo: left)
    left.press(forDuration: 0.05, thenDragTo: right)
    XCTAssertTrue(app.buttons["Edit"].exists, "A rightward table drag must not pop the document")
    app.navigationBars["Readme"].buttons["BackButton"].tap()
    XCTAssertTrue(app.buttons["Actions for Readme"].waitForExistence(timeout: 5))
  }

  func testSwitchingDestinationsKeepsTheFolderAndSecondaryDestinationsReachable() throws {
    continueAfterFailure = false
    guard UIDevice.current.userInterfaceIdiom == .phone else {
      throw XCTSkip("The iPad keeps its sidebar navigation.")
    }
    XCUIDevice.shared.orientation = .portrait
    let app = XCUIApplication()
    app.launch()
    XCTAssertTrue(app.staticTexts["Readme"].waitForExistence(timeout: 5))
    let tabs = app.tabBars.firstMatch
    XCTAssertTrue(tabs.buttons["Library"].waitForExistence(timeout: 5))
    XCTAssertTrue(tabs.buttons["Shared"].exists)
    XCTAssertTrue(tabs.buttons["Search"].exists)
    app.buttons["Projects"].tap()
    XCTAssertTrue(app.staticTexts["Projects plan"].waitForExistence(timeout: 5))
    app.buttons["Q3"].tap()
    XCTAssertTrue(app.staticTexts["Q3 notes"].waitForExistence(timeout: 5))
    tabs.buttons["Shared"].tap()
    XCTAssertTrue(app.navigationBars["Shared"].waitForExistence(timeout: 5))
    app.buttons["Settings"].tap()
    XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 5))
    app.buttons["Done"].tap()
    tabs.buttons["Search"].tap()
    XCTAssertTrue(app.navigationBars["Search"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.staticTexts["Find a file"].exists)
    tabs.buttons["Library"].tap()
    XCTAssertTrue(app.staticTexts["Q3 notes"].waitForExistence(timeout: 5))
    app.navigationBars["Q3"].buttons["BackButton"].tap()
    XCTAssertTrue(app.staticTexts["Projects plan"].waitForExistence(timeout: 5))
    app.navigationBars["Projects"].buttons["BackButton"].tap()
    XCTAssertTrue(app.staticTexts["Readme"].waitForExistence(timeout: 5))
    app.buttons["Trash"].tap()
    XCTAssertTrue(app.navigationBars["Trash"].waitForExistence(timeout: 5))
    tabs.buttons["Shared"].tap()
    tabs.buttons["Library"].tap()
    XCTAssertTrue(app.navigationBars["Trash"].exists)
    app.navigationBars["Trash"].buttons["BackButton"].tap()
    XCTAssertTrue(app.staticTexts["Readme"].waitForExistence(timeout: 5))
    app.buttons["New"].tap()
    XCTAssertTrue(app.buttons["Document"].waitForExistence(timeout: 5))
  }

  func testAccountAccessAndSearchReturnKeepTheCurrentFolder() throws {
    continueAfterFailure = false
    guard UIDevice.current.userInterfaceIdiom == .phone else {
      throw XCTSkip("The iPad keeps its sidebar navigation.")
    }
    XCUIDevice.shared.orientation = .portrait
    let app = XCUIApplication()
    app.launch()
    XCTAssertTrue(app.staticTexts["Readme"].waitForExistence(timeout: 5))
    app.buttons["Projects"].tap()
    XCTAssertTrue(app.staticTexts["Projects plan"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["Settings"].waitForExistence(timeout: 5))
    app.buttons["Settings"].tap()
    XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 5))
    app.buttons["Done"].tap()
    app.tabBars.buttons["Search"].tap()
    XCTAssertTrue(app.buttons["Settings"].exists)
    app.tabBars.buttons["Library"].tap()
    XCTAssertTrue(app.staticTexts["Projects plan"].waitForExistence(timeout: 5))
  }

  func testDrawingSaveFailureKeepsBackGestureAndDestinationRecoveryOnScreen() throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { throw XCTSkip("Phone drawing exits") }
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    let app = XCUIApplication()
    app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"]
    app.launchEnvironment["BROWSER_SCENARIO"] = "drawing-save-failure"
    app.launch()
    XCTAssertTrue(app.buttons["Projects"].waitForExistence(timeout: 5))
    app.buttons["Projects"].tap()
    app.staticTexts["A drawing with a wonderfully long title for our next adventure together"].tap()
    XCTAssertTrue(app.buttons["Insert Image"].waitForExistence(timeout: 5))
    for tool in ["Select", "Rectangle", "Diamond", "Ellipse", "Arrow", "Line", "Draw", "Text"] {
      XCTAssertTrue(app.segmentedControls.buttons[tool].isHittable, "Every drawing tool remains reachable above destinations: \(tool)")
    }
    let rectangle = app.segmentedControls.buttons["Rectangle"]
    XCTAssertTrue(rectangle.isHittable)
    rectangle.tap()
    let window = app.windows.firstMatch
    window.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.3))
      .press(forDuration: 0.1, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5)))
    XCTAssertTrue(app.buttons["Try Saving Again"].waitForExistence(timeout: 5), "A canvas edit reaches the failed save boundary")
    app.navigationBars.firstMatch.buttons.matching(NSPredicate(format: "label == 'Back' OR identifier == 'BackButton'")).firstMatch.tap()
    XCTAssertTrue(app.buttons["Try Saving Again"].waitForExistence(timeout: 5), "Failed Back must retain save recovery")
    window.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
      .press(forDuration: 0.1, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
    XCTAssertTrue(rectangle.exists, "An edge exit cannot discard failed edits")
    app.tabBars.buttons["Shared"].tap()
    XCTAssertTrue(app.tabBars.buttons["Library"].isSelected, "A failed destination exit retains the drawing")
    XCTAssertTrue(app.buttons["Try Saving Again"].exists)
    app.buttons["Try Saving Again"].tap()
    XCTAssertTrue(rectangle.exists, "Retry retains the edited canvas")
  }

  func testReadAloudControlsNeverCoverTheTabs() throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { throw XCTSkip("Phone tab bar") }
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    let app = XCUIApplication()
    app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"]
    app.launchEnvironment["BROWSER_SCENARIO"] = "listening"
    app.launch()
    XCTAssertTrue(app.buttons["Actions for Readme"].waitForExistence(timeout: 5))
    app.buttons["Actions for Readme"].tap()
    app.buttons["Listen"].tap()
    XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 5))

    let stop = app.buttons["Stop Listening"]
    var player: CGRect { app.buttons["Read aloud: Readme"].frame.union(stop.frame) }
    func checkPlayer(on screen: String) {
      XCTAssertTrue(stop.waitForExistence(timeout: 5), "The player stays on \(screen)")
      let evidence = XCTAttachment(screenshot: app.screenshot())
      evidence.name = "iphone-read-aloud-\(screen)"
      evidence.lifetime = .keepAlways
      add(evidence)
      XCTAssertTrue(stop.isHittable, "The player can be stopped from \(screen)")
      for tab in ["Library", "Shared", "Search"] {
        XCTAssertFalse(
          player.intersects(app.tabBars.buttons[tab].frame),
          "The player must not cover \(tab) on \(screen)")
      }
    }

    checkPlayer(on: "Library")
    for tab in ["Shared", "Search", "Library"] {
      app.tabBars.buttons[tab].tap()
      XCTAssertTrue(app.navigationBars[tab].waitForExistence(timeout: 5))
      checkPlayer(on: tab)
    }
    // The player shows the same title, so name the file by its row.
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Readme, Document'")).firstMatch.tap()
    XCTAssertTrue(app.buttons["Document options"].waitForExistence(timeout: 5))
    checkPlayer(on: "a document")
    app.navigationBars["Readme"].buttons["BackButton"].tap()
    app.buttons["Projects"].tap()
    app.staticTexts["A drawing with a wonderfully long title for our next adventure together"].tap()
    let rectangle = app.segmentedControls.buttons["Rectangle"]
    XCTAssertTrue(rectangle.waitForExistence(timeout: 5))
    checkPlayer(on: "a drawing")
    XCTAssertFalse(player.intersects(rectangle.frame), "The player must not cover the drawing tools")
    stop.tap()
    XCTAssertTrue(stop.waitForNonExistence(timeout: 5))
  }

  func testTheLastFileScrollsClearOfReadAloudControls() throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { throw XCTSkip("Phone listing") }
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    let app = XCUIApplication()
    // Text this large makes the short fixture listing scroll.
    app.launchArguments = [
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    app.launchEnvironment["BROWSER_SCENARIO"] = "listening"
    app.launch()
    XCTAssertTrue(app.buttons["Settings"].waitForExistence(timeout: 5))
    let actions = app.buttons["Actions for Readme"]
    for _ in 0..<4 where !(actions.exists && actions.isHittable) { app.swipeUp() }
    actions.tap()
    app.buttons["Listen"].tap()
    let stop = app.buttons["Stop Listening"]
    XCTAssertTrue(stop.waitForExistence(timeout: 5))
    app.swipeUp()
    app.swipeUp()
    let evidence = XCTAttachment(screenshot: app.screenshot())
    evidence.name = "iphone-read-aloud-last-file"
    evidence.lifetime = .keepAlways
    add(evidence)
    let player = app.buttons["Read aloud: Readme"].frame.union(stop.frame)
    XCTAssertLessThanOrEqual(actions.frame.maxY, player.minY, "The last file stays clear of the player")
  }

  func testDocumentThumbnailsKeepTheirLeftEdgeAndDrawingsStayCentred() throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { throw XCTSkip("Phone listing") }
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    let app = XCUIApplication()
    app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"]
    app.launchEnvironment["BROWSER_SCENARIO"] = "thumbnails"
    app.launch()
    XCTAssertTrue(app.staticTexts["Page"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.staticTexts["Sketch"].exists)

    // The fixture picture is white with a red left edge. A thumbnail is 46
    // points wide and ends 12 points before the title.
    func isRed(_ title: String) throws -> Bool {
      let spot = CGPoint(
        x: app.staticTexts[title].frame.minX - 12 - 46 + 3,
        y: app.buttons["Actions for \(title)"].frame.midY)
      let screen = app.screenshot().image
      let pixel = try XCTUnwrap(
        screen.cgImage?.cropping(
          to: CGRect(x: spot.x * screen.scale, y: spot.y * screen.scale, width: 1, height: 1)))
      var rgba = [UInt8](repeating: 0, count: 4)
      let context = try XCTUnwrap(
        CGContext(
          data: &rgba, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
          space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
      context.draw(pixel, in: CGRect(x: 0, y: 0, width: 1, height: 1))
      return rgba[0] > 180 && rgba[1] < 100 && rgba[2] < 100
    }

    let loaded = expectation(
      for: NSPredicate { _, _ in (try? isRed("Page")) == true }, evaluatedWith: nil)
    let result = XCTWaiter.wait(for: [loaded], timeout: 10)
    let evidence = XCTAttachment(screenshot: app.screenshot())
    evidence.name = "iphone-thumbnails"
    evidence.lifetime = .keepAlways
    add(evidence)
    XCTAssertEqual(result, .completed, "A document picture keeps its left edge")
    XCTAssertFalse(try isRed("Sketch"), "A drawing is centred in its picture")
  }
}
