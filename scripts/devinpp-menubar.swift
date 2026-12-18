import AppKit
import WebKit
import Foundation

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
  let img = drawDevinppMark(size: 18, padding: 1)
  img.isTemplate = true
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

// MARK: - Tray popover content

final class TrayViewController: NSViewController, WKNavigationDelegate, WKScriptMessageHandler {
  private var webView: WKWebView!
  private let baseURL = "http://127.0.0.1:3426"
  var trayLoaded = false
  var onAction: ((String, [String: Any]?) -> Void)?

  override func loadView() {
    let config = WKWebViewConfiguration()
    config.userContentController.add(self, name: "devinpp")
    webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 368, height: 540), configuration: config)
    webView.navigationDelegate = self
    webView.setValue(false, forKey: "drawsBackground")
    self.view = webView
  }

  func loadTray() {
    guard let url = URL(string: baseURL + "/tray") else { return }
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
    let html = """
    <!doctype html><html><head><meta charset="utf-8"><style>
    :root { color-scheme: light dark; }
    body { margin: 0; font: 13px/1.5 -apple-system, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; text-align: center; padding: 24px; box-sizing: border-box; }
    @media (prefers-color-scheme: dark) { body { background: hsl(240 2% 8.4%); color: hsl(0 0% 90%); } .hint { color: hsl(240 2% 54%); } button { background: hsl(0 0% 94%); color: hsl(240 3% 9%); } }
    @media (prefers-color-scheme: light) { body { background: white; color: hsl(0 0% 10%); } .hint { color: hsl(0 0% 42%); } button { background: hsl(0 0% 9%); color: white; } }
    button { border: none; border-radius: 8px; height: 34px; padding: 0 18px; font-size: 13px; font-weight: 600; cursor: pointer; margin-top: 14px; }
    .hint { font-size: 11.5px; margin-top: 14px; }
    </style></head><body>
    <div style="font-size:15px;font-weight:600">Devin++ 后台服务未运行</div>
    <div class="hint">菜单栏图标还在，但本地服务没有响应</div>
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

// MARK: - App delegate

final class AppDelegate: NSObject, NSApplicationDelegate {
  private var statusItem: NSStatusItem!
  private var popover: NSPopover!
  private var trayVC: TrayViewController!
  private var latestState: [String: Any]?
  private var latestHealth: [String: Any]?
  private var consecutiveHealthFails = 0
  private var polling = false
  private var latestCloud: [String: Any]?
  private var cloudFetchedAt: TimeInterval = 0
  private let baseURL = "http://127.0.0.1:3426"
  private let cliPath = NSHomeDirectory() + "/.local/bin/devinpp"

  func applicationDidFinishLaunching(_ notification: Notification) {
    let running = NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "ai.devinpp.menubar")
    for app in running where app.processIdentifier != ProcessInfo.processInfo.processIdentifier {
      NSLog("devinpp-menubar: another instance is already running (pid \(app.processIdentifier)); exiting")
      NSApplication.shared.terminate(nil)
      return
    }
    NSApplication.shared.setActivationPolicy(.accessory)
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    if let button = statusItem.button {
      button.image = trayTemplateIcon()
      button.imagePosition = .imageLeading
      button.sendAction(on: [.leftMouseUp, .rightMouseUp])
      button.action = #selector(statusItemClicked(_:))
      button.target = self
    }
    trayVC = TrayViewController()
    trayVC.onAction = { [weak self] action, body in self?.handleTrayAction(action, body: body) }
    popover = NSPopover()
    popover.contentSize = NSSize(width: 368, height: 540)
    popover.behavior = .transient
    popover.animates = true
    popover.contentViewController = trayVC
    poll()
    Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
      self?.poll()
    }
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

  private func togglePopover() {
    guard let button = statusItem.button else { return }
    if popover.isShown {
      popover.performClose(nil)
    } else {
      NSApp.activate(ignoringOtherApps: true)
      popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
      if self.trayVC.trayLoaded {
        self.trayVC.refreshContent()
      } else {
        self.trayVC.loadTray()
      }
    }
  }

  private func showContextMenu() {
    let menu = NSMenu()
    let console = NSMenuItem(title: "打开 Devin++ 主控制台", action: #selector(openConsole), keyEquivalent: "")
    console.target = self
    menu.addItem(console)
    let mount = NSMenuItem(title: "启动 / 挂载 Devin Desktop", action: #selector(launchOrMountDesktop), keyEquivalent: "")
    mount.target = self
    menu.addItem(mount)
    let doctor = NSMenuItem(title: "打开配置体检", action: #selector(openDoctor), keyEquivalent: "")
    doctor.target = self
    menu.addItem(doctor)
    let restart = NSMenuItem(title: "重启后台服务", action: #selector(restartDaemon), keyEquivalent: "")
    restart.target = self
    menu.addItem(restart)
    menu.addItem(.separator())
    let quit = NSMenuItem(title: "退出菜单栏图标", action: #selector(quitApp), keyEquivalent: "")
    quit.target = self
    menu.addItem(quit)
    if let button = statusItem.button {
      statusItem.menu = menu
      button.performClick(nil)
      statusItem.menu = nil
    }
  }

  // MARK: tray actions from WKWebView

  private func handleTrayAction(_ action: String, body: [String: Any]?) {
    switch action {
    case "openConsole":
      let path = body?["path"] as? String ?? "/"
      if let url = URL(string: baseURL + path) { NSWorkspace.shared.open(url) }
      popover.performClose(nil)
    case "startDaemon":
      trayVC.trayLoaded = false
      runCli(["start"])
      DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
        self?.trayVC.loadTray()
        self?.poll()
      }
    case "restartDaemon":
      trayVC.trayLoaded = false
      runCli(["restart"])
      DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
        self?.trayVC.loadTray()
        self?.poll()
      }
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

  // MARK: polling & badge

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
    fetchJSON("/api/health", timeout: 3.0) { [weak self] health in
      guard let self else { return }
      if let health {
        self.consecutiveHealthFails = 0
        self.latestHealth = health
        if Date().timeIntervalSince1970 - self.cloudFetchedAt > 15 {
          self.cloudFetchedAt = Date().timeIntervalSince1970
          self.fetchJSON("/api/cloud", timeout: 6.0) { cloud in
            if let cloud { self.latestCloud = cloud }
            self.updateBadge()
          }
        }
        self.fetchJSON("/api/state", timeout: 8.0) { state in
          self.polling = false
          if let state { self.latestState = state }
          self.updateBadge()
        }
      } else {
        self.consecutiveHealthFails += 1
        self.polling = false
        self.updateBadge()
      }
    }
  }

  private func daemonOnline() -> Bool {
    consecutiveHealthFails < 3
  }

  private func runtimeHealth() -> [String: Any]? {
    latestHealth?["runtimeHealth"] as? [String: Any]
  }

  private func devinAppInfo() -> [String: Any]? {
    runtimeHealth()?["devinApp"] as? [String: Any]
  }

  private func desktopUnattached() -> Bool {
    devinAppInfo()?["unattached"] as? Bool ?? false
  }

  private func locals() -> [[String: Any]] {
    latestState?["locals"] as? [[String: Any]] ?? []
  }

  private func status(of local: [String: Any]) -> String {
    (local["assessment"] as? [String: Any])?["status"] as? String ?? "unknown"
  }

  private func attentionCount() -> Int {
    let attentionStatuses: Set<String> = ["waiting_question", "waiting_permission", "needs_rescue"]
    return locals().filter { attentionStatuses.contains(status(of: $0)) }.count
  }

  func menubarMode() -> String {
    let mode = UserDefaults.standard.string(forKey: "devinpp.menubarDisplayMode") ?? "metrics"
    return mode == "icon_only" ? "icon_only" : "metrics"
  }

  func setMenubarMode(_ mode: String) {
    UserDefaults.standard.set(mode == "icon_only" ? "icon_only" : "metrics", forKey: "devinpp.menubarDisplayMode")
    updateBadge()
  }

  private func quotaPct() -> Int? {
    guard let quota = latestCloud?["quota"] as? [String: Any], let pct = quota["weekly_percentage"] as? NSNumber else { return nil }
    return pct.intValue
  }

  private func activeTurnsCount() -> Int {
    if let count = devinAppInfo()?["activeTurnsCount"] as? NSNumber { return count.intValue }
    if let turns = latestState?["activeTurns"] as? [[String: Any]] { return turns.count }
    return locals().filter { status(of: $0) == "working" }.count
  }

  private func setBadge(_ title: String, color: NSColor) {
    let font = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium)
    statusItem.button?.attributedTitle = NSAttributedString(string: title, attributes: [.foregroundColor: color, .font: font])
  }

  private func updateBadge() {
    guard let button = statusItem.button else { return }
    let metrics = menubarMode() == "metrics"
    let pct = quotaPct()
    let pctSuffix = pct != nil ? " · \(pct!)%" : ""
    let attention = attentionCount()
    let running = activeTurnsCount()
    let daemonLine: String
    if !daemonOnline() {
      setBadge(metrics ? " 离线" : " !", color: .systemRed)
      daemonLine = "后台服务：离线"
    } else if attention > 0 {
      setBadge(metrics ? " \(attention)待\(pctSuffix)" : " \(attention)", color: .systemOrange)
      daemonLine = "后台服务：正常"
    } else if running > 0 {
      setBadge(metrics ? " \(running)跑\(pctSuffix)" : "", color: .labelColor)
      daemonLine = "后台服务：正常"
    } else if desktopUnattached() {
      setBadge(metrics ? " 待挂载\(pctSuffix)" : " •", color: .systemOrange)
      daemonLine = "后台服务：正常"
    } else {
      setBadge(metrics && pct != nil ? " \(pct!)%" : "", color: .labelColor)
      daemonLine = "后台服务：正常"
    }
    let lines = [
      daemonLine,
      pct != nil ? "周额度：已用 \(pct!)%" : "周额度：未知",
      "活跃回合：\(running)",
      "待处理：\(attention)",
      desktopUnattached() ? "Devin 桌面端：运行中 · 未挂载增强" : "Devin 桌面端：\(devinAppInfo()?["status"] as? String ?? "未知")",
    ]
    button.toolTip = lines.joined(separator: "\n")
    button.image = trayTemplateIcon()
    button.imagePosition = .imageLeading
  }

  // MARK: actions

  @objc private func openConsole() {
    if let url = URL(string: baseURL + "/") { NSWorkspace.shared.open(url) }
  }

  @objc private func openDoctor() {
    if let url = URL(string: baseURL + "/?tab=settings&sub=doctor") { NSWorkspace.shared.open(url) }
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
    guard FileManager.default.fileExists(atPath: cliPath) else { return }
    DispatchQueue.global(qos: .utility).async {
      let process = Process()
      process.executableURL = URL(fileURLWithPath: self.cliPath)
      process.arguments = arguments
      process.standardOutput = FileHandle.nullDevice
      process.standardError = FileHandle.nullDevice
      try? process.run()
    }
  }

  @objc private func restartDaemon() {
    runCli([daemonOnline() ? "restart" : "start"])
    consecutiveHealthFails = 0
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in self?.poll() }
  }

  @objc private func launchOrMountDesktop() {
    let appStatus = devinAppInfo()?["status"] as? String ?? "unknown"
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
