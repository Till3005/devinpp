import AppKit
import WebKit
import Foundation
import ServiceManagement

// MARK: - Vector tray icon (exact geometry of design/devinpp-logo.svg, 128x128 viewBox)

func drawDevinppMark(size: CGFloat, padding: CGFloat) -> NSImage {
  let image = NSImage(size: NSSize(width: size, height: size), flipped: true) { rect in
    guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
    let scale = min((rect.width - padding * 2) / 128.0, (rect.height - padding * 2) / 128.0)
    let dx = (rect.width - 128.0 * scale) / 2.0
    let dy = (rect.height - 128.0 * scale) / 2.0
    ctx.translateBy(x: dx, y: dy)
    ctx.scaleBy(x: scale, y: scale)

    func hexPath(_ pts: [(CGFloat, CGFloat)]) -> CGPath {
      let path = CGMutablePath()
      path.move(to: CGPoint(x: pts[0].0, y: pts[0].1))
      for p in pts.dropFirst() { path.addLine(to: CGPoint(x: p.0, y: p.1)) }
      path.closeSubpath()
      return path
    }
    let hexes: [[(CGFloat, CGFloat)]] = [
      [(44, 17), (63.3, 28), (63.3, 50), (44, 61), (24.7, 50), (24.7, 28)],
      [(44, 67), (63.3, 78), (63.3, 100), (44, 111), (24.7, 100), (24.7, 78)],
      [(87.5, 42), (106.8, 53), (106.8, 75), (87.5, 86), (68.2, 75), (68.2, 53)],
    ]
    ctx.setFillColor(NSColor.black.cgColor)
    for hex in hexes { ctx.addPath(hexPath(hex)); ctx.fillPath() }

    ctx.setBlendMode(.clear)
    for (cx, cy, r) in [(70.5, 38.2, 10.5), (57.2, 62.2, 7.8), (70.5, 89.8, 10.5)] as [(CGFloat, CGFloat, CGFloat)] {
      ctx.fillEllipse(in: CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2))
    }
    // the + cross inside the right hexagon (rounded rect corners via filled rects with rx ~2.75)
    for rectSpec in [(84.75, 55.0, 5.5, 18.0), (78.5, 61.0, 18.0, 5.5)] as [(CGFloat, CGFloat, CGFloat, CGFloat)] {
      let r = CGRect(x: rectSpec.0, y: rectSpec.1, width: rectSpec.2, height: rectSpec.3)
      ctx.addPath(CGPath(roundedRect: r, cornerWidth: 2.75, cornerHeight: 2.75, transform: nil))
      ctx.fillPath()
    }
    return true
  }
  return image
}

func trayTemplateIcon() -> NSImage {
  // exact Devin Desktop icon (from the installed app) + a small plus badge —
  // user-specified branding: "devin desktop 一模一样的图标加一个加号"
  let size: CGFloat = 18
  guard let devin = NSImage(contentsOfFile: "/Applications/Devin.app/Contents/Resources/Devin.icns")
         ?? NSImage(contentsOfFile: "/Applications/Devin.app/Contents/Resources/Devin.default.icns") else {
    let img = drawDevinppMark(size: size, padding: 1)
    img.isTemplate = true
    return img
  }
  let img = NSImage(size: NSSize(width: size, height: size), flipped: false) { rect in
    // the tile, slightly inset so the badge can overlap its corner
    devin.draw(in: NSRect(x: 0, y: 1.5, width: size - 3, height: size - 3),
               from: .zero, operation: .sourceOver, fraction: 1)
    // plus badge: white ring circle + black plus, bottom-right
    let badgeD: CGFloat = 9
    let badge = NSRect(x: size - badgeD, y: 0, width: badgeD, height: badgeD)
    NSColor.white.setFill()
    NSBezierPath(ovalIn: badge).fill()
    NSColor.black.setStroke()
    let cx = badge.midX, cy = badge.midY
    let arm: CGFloat = 2.6
    let plus = NSBezierPath()
    plus.lineWidth = 1.4
    plus.lineCapStyle = .round
    plus.move(to: NSPoint(x: cx - arm, y: cy))
    plus.line(to: NSPoint(x: cx + arm, y: cy))
    plus.move(to: NSPoint(x: cx, y: cy - arm))
    plus.line(to: NSPoint(x: cx, y: cy + arm))
    plus.stroke()
    return true
  }
  return img
}

func exportIconPNG(path: String, size: CGFloat) -> Bool {
  let img = drawDevinppMark(size: size, padding: size / 18.0)
  guard let tiff = img.tiffRepresentation,
        let rep = NSBitmapImageRep(data: tiff),
        let png = rep.representation(using: .png, properties: [:]) else { return false }
  do {
    try png.write(to: URL(fileURLWithPath: path))
    return true
  } catch {
    return false
  }
}

// MARK: - NativeWebView: strips browser chrome, matches devin canvas, no white flash

final class NativeWebView: WKWebView {
  var lastLeftMouseDown: NSEvent?

  override func mouseDown(with event: NSEvent) {
    lastLeftMouseDown = event
    super.mouseDown(with: event)
  }

  override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
    // strip every browser item; keep only editing items when relevant
    let keep: Set<String> = ["WKMenuItemIdentifierCut", "WKMenuItemIdentifierCopy", "WKMenuItemIdentifierPaste", "WKMenuItemIdentifierSelectAll"]
    for item in menu.items {
      guard let id = item.identifier?.rawValue, keep.contains(id) else {
        item.isHidden = true
        continue
      }
    }
    // remove hidden/separator debris so right-click on chrome shows nothing at all
    var index = menu.items.count - 1
    while index >= 0 {
      let item = menu.items[index]
      if item.isHidden || item.isSeparatorItem || item.identifier == nil {
        menu.removeItem(at: index)
      }
      index -= 1
    }
  }
}

func makeNativeWebView(frame: NSRect, handler: WKScriptMessageHandler) -> NativeWebView {
  let config = WKWebViewConfiguration()
  config.userContentController.add(handler, name: "devinpp")
  let wv = NativeWebView(frame: frame, configuration: config)
  wv.allowsBackForwardNavigationGestures = false
  wv.allowsMagnification = false
  wv.setValue(false, forKey: "drawsBackground")
  return wv
}

// MARK: - TitlebarDragView: native drag fallback strip beside traffic lights

final class TitlebarDragView: NSView {
  override func mouseDown(with event: NSEvent) {
    if event.clickCount == 2 {
      window?.performZoom(nil)
    } else {
      window?.performDrag(with: event)
    }
  }
  override var acceptsFirstResponder: Bool { false }
}

// MARK: - appearance helper

func htmlEscape(_ s: String) -> String {
  s.replacingOccurrences(of: "&", with: "&amp;")
    .replacingOccurrences(of: "<", with: "&lt;")
    .replacingOccurrences(of: ">", with: "&gt;")
}

func canvasColor(for appearance: NSAppearance?) -> NSColor {
  let dark = appearance?.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
  return dark ? NSColor(red: 20/255, green: 20/255, blue: 20/255, alpha: 1)
              : NSColor(red: 252/255, green: 252/255, blue: 252/255, alpha: 1)
}

// MARK: - tray popover content

final class TrayViewController: NSViewController, WKNavigationDelegate, WKScriptMessageHandler {
  private var webView: NativeWebView!
  private let baseURL = "http://127.0.0.1:3426"
  var trayLoaded = false
  var onAction: ((String, [String: Any]?) -> Void)?

  override func loadView() {
    // transparent-panel glass: the hosting TrayPanel is non-opaque, so this is the
    // only backdrop layer. state = .active is load-bearing — the LG spec documents
    // that inactive-state material flattens, and the panel resigns key on every
    // outside click before it closes, so followsWindowActiveState would die flat.
    // TRAY_MATERIAL env picks the backdrop for tuning: none|popover|hudWindow|
    // toolTip|contentBackground|underWindowBackground|fullScreenUI|menu
    let frame = NSRect(x: 0, y: 0, width: 360, height: 440)
    let root: NSView
    let matName = ProcessInfo.processInfo.environment["TRAY_MATERIAL"] ?? "popover"
    if matName == "none" {
      root = NSView(frame: frame)
    } else {
      let effect = NSVisualEffectView(frame: frame)
      effect.material = [
        "popover": NSVisualEffectView.Material.popover,
        "hudWindow": .hudWindow,
        "toolTip": .toolTip,
        "contentBackground": .contentBackground,
        "underWindowBackground": .underWindowBackground,
        "fullScreenUI": .fullScreenUI,
        "menu": .menu,
      ][matName] ?? .popover
      effect.blendingMode = .behindWindow
      effect.state = .active
      effect.maskImage = TrayViewController.roundedMaskImage(size: frame.size, radius: 13)
      root = effect
    }
    // continuous 13px corner + the spec's material-fallback 0.5pt outline
    root.wantsLayer = true
    root.layer?.cornerRadius = 13
    root.layer?.cornerCurve = .continuous
    root.layer?.masksToBounds = true
    root.layer?.borderWidth = 0.5
    root.layer?.borderColor = NSColor.white.withAlphaComponent(0.24).cgColor
    root.layer?.backgroundColor = NSColor.clear.cgColor
    webView = makeNativeWebView(frame: root.bounds, handler: self)
    webView.navigationDelegate = self
    webView.autoresizingMask = [.width, .height]
    root.addSubview(webView)
    self.view = root
  }

  static func roundedMaskImage(size: NSSize, radius: CGFloat) -> NSImage {
    let img = NSImage(size: size)
    img.lockFocus()
    NSColor.black.setFill()
    NSBezierPath(roundedRect: NSRect(origin: .zero, size: size), xRadius: radius, yRadius: radius).fill()
    img.unlockFocus()
    img.capInsets = NSEdgeInsets(top: radius, left: radius, bottom: radius, right: radius)
    img.resizingMode = .stretch
    return img
  }

  func loadTray() {
    guard let url = URL(string: baseURL + "/tray?native=1") else { return }
    trayLoaded = false
    webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 6))
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    trayLoaded = true
    injectMenubarMode()
  }

  func injectMenubarMode() {
    let appDelegate = NSApp.delegate as? AppDelegate
    let mode = appDelegate?.menubarMode() ?? "metrics"
    webView.evaluateJavaScript("window.__devinppMenubarMode = '\(mode)'; window.__devinppMenubarModeChanged && window.__devinppMenubarModeChanged('\(mode)')") { _, _ in }
  }

  func refreshContent() {
    webView.evaluateJavaScript("window.__devinppTrayRefresh && window.__devinppTrayRefresh()") { _, _ in }
  }

  private func loadOfflineFallback() {
    trayLoaded = false
    let cliError = (NSApp.delegate as? AppDelegate)?.lastCliError ?? ""
    let errorHtml = cliError.isEmpty ? "" : "<div class=\"err\">\(htmlEscape(cliError))</div>"
    let html = """
    <!doctype html><html><head><meta charset="utf-8"><style>
    :root { color-scheme: light dark; }
    body { margin: 0; font: 13px/1.5 -apple-system, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; text-align: center; padding: 24px; box-sizing: border-box; background: transparent; user-select: none; }
    @media (prefers-color-scheme: dark) { body { color: rgb(255 255 255 / .9); } .hint { color: rgb(255 255 255 / .52); } .err { color: rgb(255 149 128 / .85); } button { background: rgb(249 249 249); color: black; } }
    @media (prefers-color-scheme: light) { body { color: rgb(25 25 25); } .hint { color: rgb(25 25 25 / .56); } .err { color: rgb(180 60 50 / .9); } button { background: rgb(54 54 54); color: white; } }
    button { border: none; border-radius: 8px; height: 34px; padding: 0 18px; font-size: 13px; font-weight: 600; cursor: pointer; margin-top: 14px; }
    .hint { font-size: 11.5px; margin-top: 14px; }
    .err { font: 11px/1.45 ui-monospace, monospace; margin-top: 12px; max-width: 300px; word-break: break-all; }
    </style></head><body>
    <div style="font-size:15px;font-weight:600">Devin++ 后台服务未运行</div>
    <div class="hint">菜单栏图标还在，正在自动拉起本地服务…</div>
    \(errorHtml)
    <button onclick="window.webkit.messageHandlers.devinpp.postMessage({action:'startDaemon'})">一键启动 Devin++ 后台服务</button>
    <div class="hint">或在终端运行 <b>devinpp start</b> 排查</div>
    </body></html>
    """
    webView.loadHTMLString(html, baseURL: nil)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    loadOfflineFallback()
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    loadOfflineFallback()
  }

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any], let action = body["action"] as? String else { return }
    onAction?(action, body)
  }
}

// MARK: - glass tray panel (transparent borderless panel; NSPopover's private
// window cannot be made non-opaque, so real desktop refraction needs our own)

final class TrayPanel: NSPanel {
  // Borderless panels default canBecomeKey=false. The LG spec forbids
  // .nonactivatingPanel for windows that take input — key-capable keeps the
  // webview interactive and the material in its active state.
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
}

// MARK: - standalone native main window (magpie architecture, zero chrome)

final class MainWindowController: NSObject, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
  private(set) var window: NSWindow?
  private var webView: NativeWebView?
  private var offlineDragStrip: TitlebarDragView?
  private var glassView: NSVisualEffectView?
  private var a11yObserver: NSObjectProtocol?
  private let baseURL = "http://127.0.0.1:3426"
  var onAction: ((String, [String: Any]?) -> Void)?
  private(set) var loaded = false
  private var lastLoadURL: URL?

  // MARK: real liquid glass — an NSVisualEffectView is the window's backdrop.
  // WebKit backdrop-filter cannot sample the desktop through a transparent
  // window (proven on the tray); only the window-server material can. The
  // material renders behind the window's own surface, so layer cornerRadius
  // cannot clip it — maskImage does, same pattern as the tray popover. The
  // page keeps chrome zones transparent; dense surfaces keep matte cards.
  // MAIN_GLASS=0 opts out; MAIN_MATERIAL picks the backdrop for tuning:
  // underWindowBackground|hudWindow|popover|menu|contentBackground|fullScreenUI|toolTip

  private var mainGlassOn: Bool {
    ProcessInfo.processInfo.environment["MAIN_GLASS"] != "0" && !reduceTransparencyEnabled
  }

  private var reduceTransparencyEnabled: Bool {
    if #available(macOS 14.0, *) {
      return NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
    }
    return (CFPreferencesCopyAppValue("reduceTransparency" as CFString, "com.apple.universalaccess" as CFString) as? Bool) ?? false
  }

  private func installGlass(_ win: NSWindow) {
    guard let content = win.contentView else { return }
    let effect = NSVisualEffectView(frame: content.bounds)
    let matName = ProcessInfo.processInfo.environment["MAIN_MATERIAL"] ?? "underWindowBackground"
    effect.material = [
      "underWindowBackground": NSVisualEffectView.Material.underWindowBackground,
      "hudWindow": .hudWindow,
      "popover": .popover,
      "menu": .menu,
      "contentBackground": .contentBackground,
      "fullScreenUI": .fullScreenUI,
      "toolTip": .toolTip,
    ][matName] ?? .underWindowBackground
    effect.blendingMode = .behindWindow
    // default .followsWindowActiveState: a main window frosting flat when
    // backgrounded is the native focus cue. The tray pins .active only because
    // its panel resigns key on every outside click.
    effect.maskImage = TrayViewController.roundedMaskImage(size: content.bounds.size, radius: 12)
    effect.autoresizingMask = [.width, .height]
    content.addSubview(effect, positioned: .below, relativeTo: nil)
    glassView = effect
    applyWindowSurface(win)
    if a11yObserver == nil {
      a11yObserver = NotificationCenter.default.addObserver(
        forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,
        object: nil, queue: .main
      ) { [weak self] _ in
        guard let self, let win = self.window else { return }
        self.applyWindowSurface(win)
      }
    }
  }

  /// Transparent window + live material when glass is on; opaque canvas fallback
  /// when macOS "Reduce transparency" is on (the page's prefers-reduced-transparency
  /// rules restore opaque fills to match).
  private func applyWindowSurface(_ win: NSWindow) {
    let glass = mainGlassOn
    win.isOpaque = !glass
    win.backgroundColor = glass ? .clear : canvasColor(for: win.effectiveAppearance)
    glassView?.isHidden = !glass
  }

  private func makeWindow() -> NSWindow {
    let rect = NSRect(x: 0, y: 0, width: 1180, height: 780)
    let win = NSWindow(contentRect: rect, styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
    win.titlebarAppearsTransparent = true
    win.titleVisibility = .hidden
    win.isMovableByWindowBackground = false
    win.isReleasedWhenClosed = false
    win.minSize = NSSize(width: 900, height: 600)
    win.collectionBehavior = [.moveToActiveSpace, .fullScreenPrimary]
    restoreFrame(win)
    win.delegate = self
    installGlass(win)
    attachWebView(to: win)
    return win
  }

  /// Builds the WKWebView + offline drag strip inside an existing window.
  /// Used by makeWindow and by lightweight-mode rebuild on reopen.
  private func attachWebView(to win: NSWindow) {
    guard let content = win.contentView else { return }
    let wv = makeNativeWebView(frame: content.bounds, handler: self)
    wv.navigationDelegate = self
    wv.autoresizingMask = [.width, .height]
    content.addSubview(wv)
    // D2 offline-only drag fallback (bench-proven: a permanent blind overlay eats 1/3
    // right-side header buttons at every width): visible while loading/offline, hidden
    // on didFinish so the DOM hit-test path owns 100% of header interaction
    let dragWidth = max(146, content.bounds.width - 170)
    let strip = TitlebarDragView(frame: NSRect(x: 74, y: content.bounds.height - 42, width: dragWidth, height: 42))
    strip.autoresizingMask = [.width, .minYMargin]
    strip.isHidden = false
    content.addSubview(strip, positioned: .above, relativeTo: wv)
    offlineDragStrip = strip
    self.webView = wv
  }

  // MARK: geometry persistence (codex++ lightweight.rs): size always restores;
  // position only when a point near the title bar sits on a connected screen,
  // so an unplugged monitor never reopens the window off-screen.

  private let savedFrameKey = "devinpp.mainWindowFrame"

  private func restoreFrame(_ win: NSWindow) {
    guard let saved = UserDefaults.standard.string(forKey: savedFrameKey) else {
      win.center()
      return
    }
    let frame = NSRectFromString(saved)
    guard frame.width > 0, frame.height > 0 else {
      win.center()
      return
    }
    let titleBarPoint = NSPoint(x: frame.minX + 40, y: frame.maxY - 10)
    if NSScreen.screens.contains(where: { NSMouseInRect(titleBarPoint, $0.frame, false) }) {
      win.setFrame(frame, display: false)
    } else {
      win.setFrame(NSRect(origin: win.frame.origin, size: frame.size), display: false)
      win.center()
    }
  }

  private func persistFrame() {
    // minimized origins are bogus and a zoomed frame would lose the pre-zoom geometry
    guard let win = window, !win.isMiniaturized, !win.isZoomed else { return }
    UserDefaults.standard.set(NSStringFromRect(win.frame), forKey: savedFrameKey)
  }

  // MARK: lightweight mode (codex++ lightweight.rs): on close, hide first and
  // destroy the WKWebView after a delay to free the renderer process (100-400MB).
  // The delay covers in-flight saves/navigation; a generation token cancels the
  // destroy when the window reopens first. Default-on; opt out with
  // `defaults write ai.devinpp.app devinpp.lightweightOnClose -bool false`.

  private var releaseGeneration = 0
  private let releaseDelay: TimeInterval = 3
  private let releaseMaxRetries = 4

  private var lightweightOnClose: Bool {
    UserDefaults.standard.object(forKey: "devinpp.lightweightOnClose") as? Bool ?? true
  }

  /// Any funnel entry that shows the window cancels a pending destroy.
  func cancelPendingRelease() {
    releaseGeneration += 1
  }

  private func scheduleWebViewRelease() {
    guard lightweightOnClose else { return }
    releaseGeneration += 1
    let generation = releaseGeneration
    DispatchQueue.main.asyncAfter(deadline: .now() + releaseDelay) { [weak self] in
      self?.releaseIfHidden(generation: generation, attempt: 0)
    }
  }

  private func releaseIfHidden(generation: Int, attempt: Int) {
    guard generation == releaseGeneration,
          lightweightOnClose,
          (NSApp.delegate as? AppDelegate)?.isTerminating != true else { return }
    guard let win = window, !win.isVisible, webView != nil else { return }
    // a load still in flight can carry an unsent save; give it a few more rounds
    if webView?.isLoading == true, attempt < releaseMaxRetries {
      DispatchQueue.main.asyncAfter(deadline: .now() + releaseDelay) { [weak self] in
        self?.releaseIfHidden(generation: generation, attempt: attempt + 1)
      }
      return
    }
    offlineDragStrip?.removeFromSuperview()
    offlineDragStrip = nil
    webView?.stopLoading()
    webView?.navigationDelegate = nil
    webView?.configuration.userContentController.removeScriptMessageHandler(forName: "devinpp")
    webView?.removeFromSuperview()
    webView = nil
    loaded = false
    NSLog("devinpp-app: lightweight mode released main webview")
  }

  func windowDidMove(_ notification: Notification) {
    persistFrame()
  }

  func windowDidResize(_ notification: Notification) {
    persistFrame()
  }

  func windowDidEndLiveResize(_ notification: Notification) {
    persistFrame()
  }

  // fullscreen windows go square-cornered; a stale rounded mask would leave the
  // material visibly clipped inside the square frame
  func windowWillEnterFullScreen(_ notification: Notification) {
    glassView?.maskImage = nil
  }

  func windowDidExitFullScreen(_ notification: Notification) {
    guard let content = window?.contentView else { return }
    glassView?.maskImage = TrayViewController.roundedMaskImage(size: content.bounds.size, radius: 12)
  }

  func startNativeDrag() {
    let ev = (NSApp.currentEvent?.type == .leftMouseDown ? NSApp.currentEvent : webView?.lastLeftMouseDown)
    guard let event = ev, let win = window else { return }
    win.performDrag(with: event)
  }

  func zoomWindow() {
    window?.performZoom(nil)
  }

  func applyTheme(_ theme: String) {
    guard let win = window else { return }
    switch theme {
    case "dark":
      win.appearance = NSAppearance(named: .darkAqua)
    case "light":
      win.appearance = NSAppearance(named: .aqua)
    default:
      win.appearance = nil
    }
    applyWindowSurface(win)
  }

  func openMainWindow(query: String?) {
    cancelPendingRelease()
    if window == nil { window = makeWindow() }
    guard let win = window else { return }
    // lightweight mode may have destroyed the webview while closed; rebuild it
    if webView == nil { attachWebView(to: win) }
    guard let wv = webView else { return }
    NSApp.unhide(nil)
    if NSApp.activationPolicy() != .regular {
      NSApp.setActivationPolicy(.regular)
    }
    applyWindowSurface(win)
    let q = (query?.isEmpty == false) ? query! : "native=1"
    let urlString = baseURL + "/?" + q + (q.contains("native=") ? "" : "&native=1")
    if loaded, let current = wv.url, current.host == "127.0.0.1", let q2 = query, q2.contains("tab=") {
      let tab = URLComponents(string: "?" + q2)?.queryItems?.first(where: { $0.name == "tab" })?.value ?? ""
      let sub = URLComponents(string: "?" + q2)?.queryItems?.first(where: { $0.name == "sub" })?.value ?? ""
      wv.evaluateJavaScript("window.__devinppNavigate && window.__devinppNavigate('\(tab)','\(sub)')") { _, _ in }
    } else if !loaded || wv.url == nil || wv.url?.host != "127.0.0.1" {
      if let url = URL(string: urlString) {
        lastLoadURL = url
        wv.load(URLRequest(url: url, timeoutInterval: 8))
      }
    } else if let q2 = query, !q2.isEmpty, let url = URL(string: urlString), wv.url?.absoluteString != urlString {
      lastLoadURL = url
      wv.load(URLRequest(url: url, timeoutInterval: 8))
    }
    if win.isMiniaturized { win.deminiaturize(nil) }
    // activate BEFORE ordering the window: an accessory app ordering windows
    // before activation can leave them ordered but never composited
    NSRunningApplication.current.activate(options: [.activateAllWindows])
    NSApp.activate(ignoringOtherApps: true)
    win.orderFrontRegardless()
    win.makeKeyAndOrderFront(nil)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) {
      NSRunningApplication.current.activate(options: [.activateAllWindows])
      NSApp.activate(ignoringOtherApps: true)
      win.orderFrontRegardless()
      win.makeKeyAndOrderFront(nil)
    }
  }

  func windowWillClose(_ notification: Notification) {
    persistFrame()
    // exact magpie behavior: hide back to menu-bar-only mode without quitting
    NSApp.setActivationPolicy(.accessory)
    // lightweight mode: destroy the webview shortly after hide to free renderer memory
    scheduleWebViewRelease()
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    loaded = true
    offlineDragStrip?.isHidden = true
  }

  private func loadOfflineFallback() {
    loaded = false
    offlineDragStrip?.isHidden = false
    let cliError = (NSApp.delegate as? AppDelegate)?.lastCliError ?? ""
    let errorHtml = cliError.isEmpty ? "" : "<div class=\"err\">\(htmlEscape(cliError))</div>"
    let html = """
    <!doctype html><html><head><meta charset="utf-8"><style>
    :root { color-scheme: light dark; }
    body { margin: 0; font: 14px/1.6 -apple-system, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; text-align: center; padding: 40px; box-sizing: border-box; background: transparent; user-select: none; }
    @media (prefers-color-scheme: dark) { body { color: rgb(255 255 255 / .9); } .hint { color: rgb(255 255 255 / .52); } .err { color: rgb(255 149 128 / .85); } button { background: rgb(249 249 249); color: black; } button.ghost { background: transparent; color: rgb(255 255 255 / .75); box-shadow: inset 0 0 0 1px rgb(255 255 255 / .25); } }
    @media (prefers-color-scheme: light) { body { color: rgb(25 25 25); } .hint { color: rgb(25 25 25 / .56); } .err { color: rgb(180 60 50 / .9); } button { background: rgb(54 54 54); color: white; } button.ghost { background: transparent; color: rgb(25 25 25 / .75); box-shadow: inset 0 0 0 1px rgb(25 25 25 / .22); } }
    button { border: none; border-radius: 9px; height: 36px; padding: 0 20px; font-size: 13.5px; font-weight: 600; cursor: pointer; margin-top: 16px; }
    button.ghost { margin-left: 10px; }
    .hint { font-size: 12px; margin-top: 16px; }
    .err { font: 11.5px/1.5 ui-monospace, monospace; margin-top: 16px; max-width: 560px; word-break: break-all; text-align: left; }
    </style></head><body>
    <div style="font-size:19px;font-weight:700">Devin++ 后台服务未运行</div>
    <div class="hint">主窗口连不上本地 daemon（127.0.0.1:3426）— 菜单栏图标仍在自动拉起</div>
    \(errorHtml)
    <div>
    <button onclick="window.webkit.messageHandlers.devinpp.postMessage({action:'startDaemon'})">一键启动 Devin++ 后台服务</button>
    <button class="ghost" onclick="window.webkit.messageHandlers.devinpp.postMessage({action:'retryLoad'})">重试连接</button>
    </div>
    <div class="hint">或在终端运行 <b>devinpp start</b> / <b>devinpp doctor</b> 排查</div>
    </body></html>
    """
    webView?.loadHTMLString(html, baseURL: nil)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    offlineDragStrip?.isHidden = false
    if (error as NSError).code == NSURLErrorCancelled { return }
    loadOfflineFallback()
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    offlineDragStrip?.isHidden = false
    if (error as NSError).code == NSURLErrorCancelled { return }
    loadOfflineFallback()
  }

  func reload() {
    loaded = false
    offlineDragStrip?.isHidden = false
    if let url = webView?.url, url.host == "127.0.0.1" {
      webView?.reload()
    } else {
      let url = lastLoadURL ?? URL(string: baseURL + "/?native=1")!
      webView?.load(URLRequest(url: url, timeoutInterval: 8))
    }
  }

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any], let action = body["action"] as? String else { return }
    onAction?(action, body)
  }
}

// MARK: - app delegate

final class AppDelegate: NSObject, NSApplicationDelegate {
  private var statusItem: NSStatusItem!
  private var trayPanel: TrayPanel!
  private var trayVC: TrayViewController!
  private let mainWC = MainWindowController()
  private var latestHud: [String: Any]?
  private var consecutiveHealthFails = 0
  private var polling = false
  private let baseURL = "http://127.0.0.1:3426"
  private let cliPath = NSHomeDirectory() + "/.local/bin/devinpp"
  private var launchedInBackground = false
  var lastCliError: String?
  // open/reopen/deep-link events can arrive before didFinishLaunching finishes
  // building popover/statusItem (observed: cold `open devinpp://open` SIGTRAP'd on
  // the nil popover inside openMainWindow). Queue them, drain once booted.
  private var booted = false
  private var pendingBootActions: [() -> Void] = []
  private let processStartedAt = Date()
  // codex++ window-activation request file: a second instance writes a token here,
  // the running instance polls it — survives delivery while the app is still booting
  private let activationRequestPath = NSHomeDirectory() + "/.config/devinpp/window-activation.request"
  private var lastActivationToken = ""
  private var shutdownWatchdogArmed = false
  private(set) var isTerminating = false

  private func afterBoot(_ action: @escaping () -> Void) {
    if booted { action() } else { pendingBootActions.append(action) }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    let args = CommandLine.arguments
    launchedInBackground = args.contains("--background") || args.contains("--menubar-only") || args.contains("--autostart")
    let running = NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "ai.devinpp.app")
    for app in running where app.processIdentifier != ProcessInfo.processInfo.processIdentifier {
      if !launchedInBackground {
        writeActivationRequest()
        DistributedNotificationCenter.default().postNotificationName(NSNotification.Name("ai.devinpp.openMainWindow"), object: nil)
      }
      NSLog("devinpp-app: another instance is already running (pid \(app.processIdentifier)); signaled it and exiting")
      NSApplication.shared.terminate(nil)
      return
    }
    NSApplication.shared.setActivationPolicy(.accessory)
    // a menubar app with zero windows gets reaped by Automatic Termination
    // (observed: NSTerminateNow ~6s after the last window closed) — opt out
    ProcessInfo.processInfo.automaticTerminationSupportEnabled = false
    installLoginItem()
    installMenus()
    // fixed 44pt footprint: variableLength pads to ~50pt even for a 4-char title,
    // and macOS overflow-hides items too wide for the space left of the notch.
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    if let button = statusItem.button {
      button.image = trayTemplateIcon()
      button.imagePosition = .imageLeading
      button.sendAction(on: [.leftMouseUp, .rightMouseUp])
      button.action = #selector(statusItemClicked(_:))
      button.target = self
    }
    trayVC = TrayViewController()
    trayVC.onAction = { [weak self] action, body in self?.handleWebAction(action, body: body) }
    mainWC.onAction = { [weak self] action, body in self?.handleWebAction(action, body: body) }
    // transparent borderless panel replaces NSPopover: the popover's private
    // window stays opaque no matter what the content does, which is why the
    // wallpaper never refracted through. isOpaque=false + clear background is
    // what lets the .behindWindow vibrancy reach the desktop.
    trayPanel = TrayPanel(contentRect: NSRect(x: 0, y: 0, width: 360, height: 440), styleMask: [.borderless], backing: .buffered, defer: false)
    trayPanel.isOpaque = false
    trayPanel.backgroundColor = .clear
    // spec lists hasShadow=false for glass windows; kept true deliberately —
    // the tray reads over arbitrary wallpaper and needs the drop shadow.
    trayPanel.hasShadow = true
    trayPanel.level = .popUpMenu
    trayPanel.isReleasedWhenClosed = false
    trayPanel.hidesOnDeactivate = false
    trayPanel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
    trayPanel.contentViewController = trayVC
    // transient popover semantics: resigning key (outside click, app switch)
    // closes the panel
    NotificationCenter.default.addObserver(self, selector: #selector(trayPanelResignedKey), name: NSWindow.didResignKeyNotification, object: trayPanel)
    // belt-and-braces dismissal: if activation is denied (deep-link open with no
    // user activity), the panel can be visible without ever becoming key, so
    // resignKey never fires — a global outside-click monitor covers that case.
    NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
      guard let self, self.trayShown else { return }
      let loc = NSEvent.mouseLocation
      let inPanel = self.trayPanel.frame.contains(loc)
      let inStatusItem = self.statusItem.button?.window?.frame.contains(loc) ?? false
      if !inPanel && !inStatusItem { self.trayPanel.close() }
    }
    DistributedNotificationCenter.default().addObserver(self, selector: #selector(distributedOpenMainWindow), name: NSNotification.Name("ai.devinpp.openMainWindow"), object: nil)
    // auto-bootstrap daemon in background so the user never sees a dead screen
    bootstrapDaemon()
    if args.contains("--desktop") {
      post("/api/desktop/launch", json: ["restartIfUnattached": args.contains("--restart")])
    }
    if args.contains("--window") || !launchedInBackground {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.openMainWindow(nil) }
    }
    poll()
    Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
      self?.poll()
    }
    startActivationRequestPoller()
    booted = true
    let pending = pendingBootActions
    pendingBootActions.removeAll()
    for action in pending { action() }
  }

  // MARK: login item + activation request file (codex++ watcher/lightweight patterns)

  /// SMAppService.mainApp cannot pass argv to the login launch, so the login item is a
  /// LaunchAgent plist that adds --autostart (same as codex++ watcher.rs). Written only
  /// when missing or stale; the legacy SMAppService registration is removed once.
  private func installLoginItem() {
    if #available(macOS 13.0, *) {
      try? SMAppService.mainApp.unregister()
    }
    guard let executable = Bundle.main.executablePath else { return }
    let plist = """
    <?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
    <plist version="1.0">
    <dict>
      <key>Label</key><string>ai.devinpp.app</string>
      <key>ProgramArguments</key>
      <array>
        <string>\(executable)</string>
        <string>--autostart</string>
      </array>
      <key>RunAtLoad</key><true/>
      <key>ProcessType</key><string>Interactive</string>
    </dict>
    </plist>
    """
    let path = NSHomeDirectory() + "/Library/LaunchAgents/ai.devinpp.app.plist"
    if (try? String(contentsOfFile: path, encoding: .utf8)) != plist {
      do {
        try plist.write(toFile: path, atomically: true, encoding: .utf8)
      } catch {
        NSLog("devinpp-app: login agent write failed: \(error.localizedDescription)")
      }
    }
  }

  private func writeActivationRequest() {
    let dir = (activationRequestPath as NSString).deletingLastPathComponent
    try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
    let token = String(UInt64(Date().timeIntervalSince1970 * 1_000_000_000))
    try? token.write(toFile: activationRequestPath, atomically: true, encoding: .utf8)
  }

  /// Polls the request file every 300ms like codex++ start_window_activation_listener.
  /// A token written while we were still booting (mtime newer than our start) is
  /// honored, not treated as baseline — that is exactly the lost-event window.
  private func startActivationRequestPoller() {
    lastActivationToken = (try? String(contentsOfFile: activationRequestPath, encoding: .utf8)) ?? ""
    let attrs = try? FileManager.default.attributesOfItem(atPath: activationRequestPath)
    if let mtime = attrs?[.modificationDate] as? Date, mtime > processStartedAt, !lastActivationToken.isEmpty {
      afterBoot { [weak self] in self?.openMainWindow(nil) }
    }
    Timer.scheduledTimer(withTimeInterval: 0.3, repeats: true) { [weak self] _ in
      guard let self else { return }
      guard let token = try? String(contentsOfFile: self.activationRequestPath, encoding: .utf8),
            !token.isEmpty, token != self.lastActivationToken else { return }
      self.lastActivationToken = token
      self.openMainWindow(nil)
    }
  }

  // MARK: shutdown watchdog (codex++ shutdown_watchdog.rs): force-exit on a timer
  // regardless of cleanup completion, so a stuck terminate can't wedge the process.

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    armShutdownWatchdog()
    return .terminateNow
  }

  private func armShutdownWatchdog() {
    guard !shutdownWatchdogArmed else { return }
    shutdownWatchdogArmed = true
    isTerminating = true
    DispatchQueue.global(qos: .utility).async {
      Thread.sleep(forTimeInterval: 4)
      NSLog("devinpp-app: shutdown watchdog forcing exit")
      exit(0)
    }
  }

  // MARK: daemon auto-bootstrap (ported from the legacy C launcher)

  private func bootstrapDaemon() {
    DispatchQueue.global(qos: .utility).async { [weak self] in
      guard let self else { return }
      if self.healthUp() { return }
      let uid = getuid()
      // never `kickstart -k` a live pid: a stalled-but-alive daemon fails a short
      // probe exactly like a dead one, and killing it turns a stall into an outage.
      if !self.serviceRunning(uid: uid) && !self.portAnswers() {
        let kick = Process()
        kick.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        kick.arguments = ["kickstart", "gui/\(uid)/ai.devinpp.daemon"]
        kick.standardOutput = FileHandle.nullDevice
        kick.standardError = FileHandle.nullDevice
        try? kick.run()
        kick.waitUntilExit()
      }
      var attempts = 0
      while attempts < 30 {
        usleep(300_000)
        if self.healthUp() {
          DispatchQueue.main.async { self.poll() }
          return
        }
        attempts += 1
        if attempts == 10 { self.runCli(["start"]) }
      }
      NSLog("devinpp-app: daemon still unreachable after bootstrap patience")
    }
  }

  private func serviceRunning(uid: uid_t) -> Bool {
    let probe = Process()
    probe.executableURL = URL(fileURLWithPath: "/bin/launchctl")
    probe.arguments = ["print", "gui/\(uid)/ai.devinpp.daemon"]
    let pipe = Pipe()
    probe.standardOutput = pipe
    probe.standardError = FileHandle.nullDevice
    guard (try? probe.run()) != nil else { return false }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    probe.waitUntilExit()
    let out = String(data: data, encoding: .utf8) ?? ""
    return probe.terminationStatus == 0 && out.contains("state = running")
  }

  private func portAnswers() -> Bool {
    guard let url = URL(string: baseURL + "/api/identity") else { return false }
    var request = URLRequest(url: url)
    request.timeoutInterval = 2.0
    let semaphore = DispatchSemaphore(value: 0)
    var answered = false
    URLSession.shared.dataTask(with: request) { _, response, _ in
      if response != nil { answered = true }
      semaphore.signal()
    }.resume()
    _ = semaphore.wait(timeout: .now() + 2.5)
    return answered
  }

  private func healthUp() -> Bool {
    guard let url = URL(string: baseURL + "/api/health") else { return false }
    var request = URLRequest(url: url)
    request.timeoutInterval = 3.0
    let semaphore = DispatchSemaphore(value: 0)
    var ok = false
    URLSession.shared.dataTask(with: request) { data, response, _ in
      // codex++ identity-probe pattern: port-open is not proof the daemon is ours.
      // A foreign process squatting the port must read as down so the nanny heals.
      if let http = response as? HTTPURLResponse, http.statusCode == 200, let data,
         let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
         body["service"] as? String == "devinpp" { ok = true }
      semaphore.signal()
    }.resume()
    _ = semaphore.wait(timeout: .now() + 3.5)
    return ok
  }

  // MARK: minimal standard menus (clipboard/undo inside wkwebview work natively)

  private func installMenus() {
    let mainMenu = NSMenu()
    let appMenuItem = NSMenuItem()
    mainMenu.addItem(appMenuItem)
    let appMenu = NSMenu()
    let openItem = NSMenuItem(title: "打开主窗口", action: #selector(menuOpenMainWindow), keyEquivalent: "o")
    openItem.target = self
    appMenu.addItem(openItem)
    appMenu.addItem(.separator())
    let quitItem = NSMenuItem(title: "退出 Devin++", action: #selector(quitApp), keyEquivalent: "q")
    quitItem.target = self
    appMenu.addItem(quitItem)
    appMenuItem.submenu = appMenu
    let editMenuItem = NSMenuItem()
    mainMenu.addItem(editMenuItem)
    let editMenu = NSMenu(title: "编辑")
    editMenu.addItem(NSMenuItem(title: "撤销", action: #selector(UndoManager.undo), keyEquivalent: "z"))
    editMenu.addItem(NSMenuItem(title: "重做", action: #selector(UndoManager.redo), keyEquivalent: "Z"))
    editMenu.addItem(.separator())
    editMenu.addItem(NSMenuItem(title: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x"))
    editMenu.addItem(NSMenuItem(title: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c"))
    editMenu.addItem(NSMenuItem(title: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v"))
    editMenu.addItem(NSMenuItem(title: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"))
    editMenuItem.submenu = editMenu
    let windowMenuItem = NSMenuItem()
    mainMenu.addItem(windowMenuItem)
    let windowMenu = NSMenu(title: "窗口")
    let closeItem = NSMenuItem(title: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    windowMenu.addItem(closeItem)
    let miniItem = NSMenuItem(title: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windowMenu.addItem(miniItem)
    let reloadItem = NSMenuItem(title: "重新加载", action: #selector(reloadMainWindow), keyEquivalent: "r")
    reloadItem.target = self
    windowMenu.addItem(reloadItem)
    windowMenuItem.submenu = windowMenu
    NSApp.mainMenu = mainMenu
  }

  // MARK: reopen + devinpp:// url scheme + distributed notifications

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    afterBoot { [weak self] in self?.openMainWindow(nil) }
    return true
  }

  func application(_ application: NSApplication, open urls: [URL]) {
    for url in urls {
      guard url.scheme == "devinpp" else { continue }
      afterBoot { [weak self] in self?.handleOpenURL(url) }
    }
  }

  private func handleOpenURL(_ url: URL) {
    let host = url.host ?? "open"
    if host == "popover" {
      togglePopover()
      return
    }
    let tab = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "tab" })?.value
    if let tab, !tab.isEmpty {
      openMainWindow("tab=\(tab)&native=1")
    } else {
      openMainWindow(nil)
    }
  }

  @objc private func distributedOpenMainWindow() {
    afterBoot { [weak self] in self?.openMainWindow(nil) }
  }

  @objc private func reloadMainWindow() {
    mainWC.reload()
  }

  func openMainWindow(_ query: String?) {
    if trayShown { trayPanel.close() }
    mainWC.openMainWindow(query: query)
  }

  // MARK: status item click routing

  @objc private func statusItemClicked(_ sender: Any?) {
    guard let event = NSApp.currentEvent else { return }
    if event.type == .rightMouseUp {
      showContextMenu()
    } else {
      togglePopover()
    }
  }

  private var trayShown: Bool { trayPanel?.isVisible == true }


  private func togglePopover() {
    guard let button = statusItem.button else { return }
    if trayShown {
      trayPanel.close()
      return
    }
    // same activation pair as openMainWindow: activate(ignoringOtherApps:) alone
    // is ignored on modern macOS without a fresh user event, leaving the panel
    // visible-but-keyless and dead to clicks.
    NSRunningApplication.current.activate(options: [.activateAllWindows])
    NSApp.activate(ignoringOtherApps: true)
    // anchor under the status item like a menu extra; the button lives in the
    // system status-bar window, whose frame is already in screen coordinates
    if let buttonWindow = button.window, buttonWindow.frame.width > 0 {
      var x = buttonWindow.frame.midX - trayPanel.frame.width / 2
      if let screen = buttonWindow.screen {
        let v = screen.visibleFrame
        x = min(max(x, v.minX + 4), v.maxX - trayPanel.frame.width - 4)
      }
      trayPanel.setFrameTopLeftPoint(NSPoint(x: x, y: buttonWindow.frame.minY - 4))
    } else if let screen = NSScreen.main {
      // status item overflow-hidden: fall back to the menubar's right edge
      let v = screen.visibleFrame
      trayPanel.setFrameTopLeftPoint(NSPoint(x: v.maxX - trayPanel.frame.width - 8, y: v.maxY))
    }
    trayPanel.makeKeyAndOrderFront(nil)
    if trayVC.trayLoaded {
      trayVC.refreshContent()
    } else {
      trayVC.loadTray()
    }
  }

  @objc private func trayPanelResignedKey(_ notification: Notification) {
    if trayShown { trayPanel.close() }
  }

  private func showContextMenu() {
    let menu = NSMenu()
    let items: [(String, Selector, String)] = [
      ("打开主窗口", #selector(menuOpenMainWindow), "o"),
      ("启动 / 挂载桌面增强", #selector(launchOrMountDesktop), ""),
      ("服务体检", #selector(openDoctor), ""),
      ("重启后台服务", #selector(restartDaemon), ""),
      ("在浏览器打开", #selector(openConsole), ""),
    ]
    for (title, action, key) in items {
      let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
      item.target = self
      menu.addItem(item)
    }
    menu.addItem(.separator())
    let quit = NSMenuItem(title: "退出 Devin++", action: #selector(quitApp), keyEquivalent: "")
    quit.target = self
    menu.addItem(quit)
    if let button = statusItem.button {
      statusItem.menu = menu
      button.performClick(nil)
      statusItem.menu = nil
    }
  }

  @objc private func menuOpenMainWindow() {
    openMainWindow(nil)
  }

  // MARK: web message actions

  private func handleWebAction(_ action: String, body: [String: Any]?) {
    switch action {
    case "openWindow":
      let tab = body?["tab"] as? String ?? ""
      let sub = body?["sub"] as? String ?? ""
      var q = "native=1"
      if !tab.isEmpty { q = "tab=\(tab)&native=1" + (sub.isEmpty ? "" : "&sub=\(sub)") }
      openMainWindow(q)
    case "startDrag":
      mainWC.startNativeDrag()
    case "zoomWindow":
      mainWC.zoomWindow()
    case "setTheme":
      if let theme = body?["theme"] as? String {
        mainWC.applyTheme(theme)
      }
    case "openBrowser":
      if let urlString = body?["url"] as? String, let url = URL(string: urlString) {
        NSWorkspace.shared.open(url)
      }
    case "openConsole":
      let path = body?["path"] as? String ?? "/"
      if let url = URL(string: baseURL + path), let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) {
        var q = (comps.query ?? "")
        if !q.isEmpty { q += "&" }
        q += "native=1"
        openMainWindow(q)
      } else {
        openMainWindow(nil)
      }
    case "closePopover":
      if trayShown { trayPanel.close() }
    case "startDaemon":
      runCli(["start"])
      consecutiveHealthFails = 0
      DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
        self?.trayVC.loadTray()
        self?.mainWC.reload()
        self?.poll()
      }
      // daemon can take several seconds to come up; retry once more before giving up
      DispatchQueue.main.asyncAfter(deadline: .now() + 7.0) { [weak self] in
        guard let self, !self.mainWC.loaded else { return }
        self.mainWC.reload()
        self.poll()
      }
    case "retryLoad":
      consecutiveHealthFails = 0
      mainWC.reload()
      bootstrapDaemon()
      poll()
    case "restartDaemon":
      restartDaemon()
    case "quit":
      NSApplication.shared.terminate(nil)
    case "setMenubarMode":
      if let mode = body?["mode"] as? String {
        setMenubarMode(mode)
        trayVC.injectMenubarMode()
      }
    default:
      break
    }
  }

  // MARK: polling & badge (hud-state: sub-millisecond daemon reads)

  private func fetchJSON(_ path: String, timeout: TimeInterval, completion: @escaping ([String: Any]?) -> Void) {
    guard let url = URL(string: baseURL + path) else {
      completion(nil)
      return
    }
    var request = URLRequest(url: url)
    request.timeoutInterval = timeout
    URLSession.shared.dataTask(with: request) { data, _, _ in
      var value: [String: Any]?
      if let data, let object = try? JSONSerialization.jsonObject(with: data), let dictionary = object as? [String: Any] {
        value = dictionary
      }
      DispatchQueue.main.async { completion(value) }
    }.resume()
  }

  private func poll() {
    if polling { return }
    polling = true
    fetchJSON("/api/hud-state", timeout: 2.5) { [weak self] hud in
      guard let self else { return }
      if let hud, hud["ok"] as? Bool == true {
        self.consecutiveHealthFails = 0
        self.latestHud = hud
        self.polling = false
        self.updateBadge()
      } else {
        self.fetchJSON("/api/health", timeout: 3.0) { health in
          self.polling = false
          if health != nil {
            self.consecutiveHealthFails = 0
          } else {
            self.consecutiveHealthFails += 1
          }
          self.updateBadge()
        }
      }
    }
  }

  private func daemonOnline() -> Bool {
    consecutiveHealthFails < 3
  }

  private func attentionCount() -> Int {
    if let n = latestHud?["waitingCount"] as? NSNumber { return n.intValue }
    if let n = latestHud?["pendingInteractionsCount"] as? NSNumber { return n.intValue }
    return 0
  }

  func menubarMode() -> String {
    let mode = UserDefaults.standard.string(forKey: "devinpp.menubarMode") ?? "metrics"
    return mode == "icon" || mode == "icon_only" ? "icon" : "metrics"
  }

  func setMenubarMode(_ mode: String) {
    UserDefaults.standard.set(mode == "icon" || mode == "icon_only" ? "icon" : "metrics", forKey: "devinpp.menubarMode")
    updateBadge()
  }

  private func quotaPct() -> Int? {
    guard let pct = latestHud?["weeklyQuotaPct"] as? NSNumber else { return nil }
    return pct.intValue
  }

  private func activeTurnsCount() -> Int {
    if let count = latestHud?["activeTurnsCount"] as? NSNumber, count.intValue > 0 { return count.intValue }
    if let count = latestHud?["runningCount"] as? NSNumber { return count.intValue }
    return 0
  }

  private func desktopNeedsMount() -> Bool {
    (latestHud?["devinAppStatus"] as? String) == "running_unattached"
  }

  private func setBadge(_ title: String, color: NSColor) {
    // Crowded menubars overflow-hide wide items with no API to prevent it
    // (measured here: 24pt icon-only item survives, 65pt metrics item got hidden).
    // The item is pinned at 44pt, so budget the title under ~34pt to avoid clipping.
    func attr(_ s: String, _ size: CGFloat) -> NSAttributedString {
      NSAttributedString(string: s, attributes: [
        .foregroundColor: color,
        .font: NSFont.monospacedDigitSystemFont(ofSize: size, weight: .medium),
      ])
    }
    var text = title
    var size: CGFloat = 10.5
    var best = attr(text, size)
    while best.size().width > 34, size > 9.5 {
      size -= 0.5
      best = attr(text, size)
    }
    // 3-digit percent + 2-digit count cannot fit even shrunk: drop the count tail
    // (it remains visible in the tooltip and the tray popover).
    if best.size().width > 34, let sep = text.firstIndex(of: "·") {
      text = String(text[..<sep])
      size = 10.5
      best = attr(text, size)
      while best.size().width > 34, size > 9.5 {
        size -= 0.5
        best = attr(text, size)
      }
    }
    statusItem.button?.attributedTitle = best
  }

  private func updateBadge() {
    guard let button = statusItem.button else { return }
    let metrics = menubarMode() == "metrics"
    let pct = quotaPct()
    let pctShort = pct != nil ? "\(pct!)%" : ""
    let attention = attentionCount()
    let running = activeTurnsCount()
    let daemonLine: String
    let title: String
    let color: NSColor
    if !daemonOnline() {
      title = metrics ? "!" : " !"; color = .systemRed
      daemonLine = "后台服务：离线"
    } else if attention > 0 {
      title = metrics ? (pctShort.isEmpty ? "\(attention)" : "\(pctShort)·\(attention)") : " \(attention)"
      color = .systemOrange
      daemonLine = "后台服务：正常"
    } else if running > 0 {
      title = metrics ? (pctShort.isEmpty ? "\(running)" : "\(pctShort)·\(running)") : ""
      color = .labelColor
      daemonLine = "后台服务：正常"
    } else if desktopNeedsMount() {
      title = metrics ? (pctShort.isEmpty ? "•" : pctShort) : " •"; color = .systemOrange
      daemonLine = "后台服务：正常"
    } else {
      title = metrics ? pctShort : ""; color = .labelColor
      daemonLine = "后台服务：正常"
    }
    // metrics mode is text-only: the 18pt icon alone is most of the ~44pt width
    // budget, so the colored text itself carries the state signal. An empty
    // title (quota unknown, nothing running) falls back to the icon so the
    // item never collapses to zero width.
    button.image = trayTemplateIcon()
    button.imagePosition = .imageLeading
    setBadge(title, color: color)
    let lines = [
      daemonLine,
      pct != nil ? "周额度：已用 \(pct!)%" : "周额度：未知",
      "活跃回合：\(running)",
      "待处理：\(attention)",
      "Devin 桌面端：\(latestHud?["devinAppStatus"] as? String ?? "未知")",
    ]
    button.toolTip = lines.joined(separator: "\n")
  }

  // MARK: actions

  @objc private func openConsole() {
    if let url = URL(string: baseURL + "/") { NSWorkspace.shared.open(url) }
  }

  @objc private func openDoctor() {
    openMainWindow("tab=settings&sub=doctor&native=1")
  }

  private func post(_ path: String, json: [String: Any]) {
    guard let url = URL(string: baseURL + path), let bodyData = try? JSONSerialization.data(withJSONObject: json) else { return }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.httpBody = bodyData
    URLSession.shared.dataTask(with: request) { _, _, _ in }.resume()
  }

  private func runCli(_ arguments: [String]) {
    guard FileManager.default.fileExists(atPath: cliPath) else {
      lastCliError = "devinpp CLI 未安装：\(cliPath)"
      NSLog("devinpp-app: %@", lastCliError!)
      return
    }
    DispatchQueue.global(qos: .utility).async {
      let process = Process()
      process.executableURL = URL(fileURLWithPath: self.cliPath)
      process.arguments = arguments
      let outPipe = Pipe()
      let errPipe = Pipe()
      process.standardOutput = outPipe
      process.standardError = errPipe
      do {
        try process.run()
      } catch {
        let message = "devinpp \(arguments.joined(separator: " ")) 启动失败: \(error.localizedDescription)"
        NSLog("devinpp-app: %@", message)
        DispatchQueue.main.async { self.lastCliError = message }
        return
      }
      process.waitUntilExit()
      let stderr = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let stdout = String(data: outPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let detail = !stderr.isEmpty ? stderr : stdout
      NSLog("devinpp-app: devinpp %@ exited %d%@", arguments.joined(separator: " "), process.terminationStatus, detail.isEmpty ? "" : ": \(detail)")
      DispatchQueue.main.async {
        self.lastCliError = process.terminationStatus == 0
          ? nil
          : (detail.isEmpty ? "devinpp \(arguments.joined(separator: " ")) 退出码 \(process.terminationStatus)" : detail)
      }
    }
  }

  @objc private func restartDaemon() {
    runCli([daemonOnline() ? "restart" : "start"])
    consecutiveHealthFails = 0
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in self?.poll() }
  }

  @objc private func launchOrMountDesktop() {
    let appStatus = latestHud?["devinAppStatus"] as? String ?? "unknown"
    if appStatus == "running_unattached" {
      NSApp.activate(ignoringOtherApps: true)
      let alert = NSAlert()
      alert.messageText = "Devin Desktop 正在运行但未开启调试端口。平滑退出并带调试参数重启？未保存的回合输出可能受影响。"
      alert.addButton(withTitle: "重启并挂载")
      alert.addButton(withTitle: "取消")
      guard alert.runModal() == .alertFirstButtonReturn else { return }
      post("/api/desktop/launch", json: ["restartIfUnattached": true])
    } else if appStatus == "running_attached" {
      post("/api/desktop/activate", json: [:])
    } else {
      post("/api/desktop/launch", json: ["restartIfUnattached": false])
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [weak self] in self?.poll() }
  }

  @objc private func quitApp() {
    NSApplication.shared.terminate(nil)
  }
}

// MARK: - entry point

if CommandLine.arguments.count >= 3, CommandLine.arguments[1] == "--export-icon" {
  let ok = exportIconPNG(path: CommandLine.arguments[2], size: 36)
  FileHandle.standardOutput.write((ok ? "exported\n" : "failed\n").data(using: .utf8)!)
  exit(ok ? 0 : 1)
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
