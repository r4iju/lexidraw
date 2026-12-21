import AuthenticationServices
import LexidrawKit
import SwiftUI

struct SignInView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var signingIn = false
  @State private var failure: String?

  var body: some View {
    @Bindable var model = model
    GeometryReader { geometry in
      let size = geometry.size
      let clear = geometry.clearOfFold
      let page = geometry.bookFold ?? size.width / 2
      let gutter: CGFloat = 32
      ScrollViewReader { scroll in
        ScrollView {
          if geometry.bookFold != nil || (size.width >= 740 && size.width > size.height) {
            HStack(spacing: 0) {
              WelcomeSketch()
                .padding(gutter)
                .frame(width: page)
              welcome
                .frame(maxWidth: 380)
                .padding(.horizontal, 20)
                .frame(width: size.width - page)
            }
            .frame(minHeight: size.height)
          } else {
            let tabletop = clear.height < size.height
            VStack(spacing: 0) {
              if tabletop {
                WelcomeSketch()
                  .frame(height: clear.height * 0.75)
                  .frame(height: clear.height)
                  .padding(.bottom, 56)
              } else if size.height > 480 || !typeSize.isAccessibilitySize {
                WelcomeSketch()
                  .frame(height: size.height * (typeSize.isAccessibilitySize ? 0.16 : 0.31))
                  .padding(.bottom, 24)
              }
              welcome
                .frame(maxWidth: size.height < 480 ? 530 : 420)
                .frame(minHeight: tabletop ? size.height - clear.height - 80 : nil)
            }
            .padding(.top, tabletop ? 0 : 20)
            .padding(.bottom, 24)
            .padding(.horizontal, gutter)
            .frame(maxWidth: .infinity, minHeight: size.height)
          }
        }
        .scrollBounceBehavior(.basedOnSize)
        .onChange(of: failure) { _, failure in
          if failure != nil { scroll.scrollTo("sign-in-failure", anchor: .top) }
        }
      }
    }
    .toolbar(.hidden, for: .navigationBar)
    .alert("Signed out", message: $model.notice)
  }

  private var welcome: some View {
    VStack(spacing: 12) {
      Text("Lexidraw")
        .font(.headline)
        .foregroundStyle(Color.ink)
      Text("A place for your ideas")
        .font(.largeTitle.bold())
        .accessibilityAddTraits(.isHeader)
      Text("Your documents and drawings, together.")
        .font(.title3)
        .foregroundStyle(Color.supportingText)
      if let failure {
        VStack(spacing: 8) {
          Label("Couldn’t sign in", systemImage: "exclamationmark.circle")
            .font(.headline)
          Text(failure).foregroundStyle(Color.supportingText)
        }
        .accessibilityElement(children: .contain)
        .id("sign-in-failure")
      }
      Button {
        Task { await signIn() }
      } label: {
        HStack {
          if signingIn { ProgressView().tint(.white) }
          Text(signingIn ? "Signing in…" : "Sign In")
            .font(.headline)
        }
        .frame(maxWidth: .infinity, minHeight: 26)
      }
      .buttonStyle(.borderedProminent)
      .controlSize(.large)
      .tint(Color(red: 0.12, green: 0.30, blue: 0.77))
      .foregroundStyle(.white)
      .disabled(signingIn)
      .padding(.top, 12)
      Text("Sign in securely in your browser.")
        .font(.footnote)
        .foregroundStyle(Color.supportingText)
    }
    .multilineTextAlignment(.center)
    .fixedSize(horizontal: false, vertical: true)
  }

  private func signIn() async {
    guard !signingIn else { return }
    signingIn = true
    defer { signingIn = false }
    failure = nil
    let browser = webAuthenticationSession
    do {
      model.state = .signedIn(
        try await model.account.signIn(deviceName: UIDevice.current.model) { @MainActor url in
          try await browser.authenticate(
            using: url,
            callback: .customScheme("lexidraw"),
            // Shares the browser's cookies, so someone signed in to the web
            // there only has to approve.
            preferredBrowserSession: .shared,
            additionalHeaderFields: [:]
          )
        })
    } catch ASWebAuthenticationSessionError.canceledLogin {
      return
    } catch SignInError.refused {
      failure = "The sign-in expired or couldn’t be approved. Please try again."
    } catch SignInError.noCode {
      failure = "The browser didn’t complete sign-in. Please try again."
    } catch {
      failure = "Sign-in couldn’t be completed on this device. Check your connection and try again."
    }
  }
}

/// A small sheet of writing turning into a freehand stroke.
private struct WelcomeSketch: View {
  var body: some View {
    Canvas { context, size in
      let scale = min(size.width / 300, size.height / 220)
      context.translateBy(x: size.width / 2, y: size.height / 2)
      context.scaleBy(x: scale, y: scale)
      for x in -7...7 {
        for y in -5...5 {
          let dot = CGRect(x: x * 19, y: y * 19, width: 3, height: 3)
          context.fill(Path(ellipseIn: dot), with: .color(.ink.opacity(0.20)))
        }
      }
      context.rotate(by: .degrees(-8))
      let paper = Path(roundedRect: CGRect(x: -84, y: -88, width: 148, height: 176), cornerRadius: 16)
      context.drawLayer { layer in
        layer.addFilter(.shadow(color: .black.opacity(0.14), radius: 8, y: 6))
        layer.fill(paper, with: .color(Color(uiColor: .secondarySystemGroupedBackground)))
      }
      context.stroke(paper, with: .color(.ink.opacity(0.22)), lineWidth: 1)
      for (index, length) in [62, 100, 82].enumerated() {
        let line = CGRect(x: -62, y: -62 + index * 19, width: length, height: 7)
        context.fill(Path(roundedRect: line, cornerRadius: 4), with: .color(.ink.opacity(index == 0 ? 0.9 : 0.25)))
      }
      var stroke = Path()
      stroke.move(to: CGPoint(x: -106, y: 43))
      stroke.addCurve(to: CGPoint(x: -22, y: 28), control1: CGPoint(x: -60, y: 95), control2: CGPoint(x: -8, y: -29))
      stroke.addCurve(to: CGPoint(x: 32, y: 35), control1: CGPoint(x: -36, y: 79), control2: CGPoint(x: 4, y: 25))
      context.stroke(stroke, with: .color(.ink), style: StrokeStyle(lineWidth: 6, lineCap: .round))
      context.translateBy(x: 79, y: -6)
      context.rotate(by: .degrees(4))
      var pencil = context.resolve(Image(systemName: "pencil"))
      pencil.shading = .color(.ink)
      context.draw(pencil, in: CGRect(x: -55, y: -55, width: 110, height: 110))
    }
    .aspectRatio(300.0 / 220, contentMode: .fit)
    .accessibilityHidden(true)
  }
}
