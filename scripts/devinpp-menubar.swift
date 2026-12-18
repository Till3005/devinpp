import AppKit
import Foundation

final class AppDelegate: NSObject, NSApplicationDelegate {
  private var statusItem: NSStatusItem!
  private var latestState: [String: Any]?
  private var latestCloud: [String: Any]?
  private var latestHealth: [String: Any]?
  private var consecutiveHealthFails = 0
  private var polling = false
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
    setBadge("D++ …", color: .secondaryLabelColor)
    rebuildMenu()
    poll()
    Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
      self?.poll()
    }
  }

  private func setBadge(_ title: String, color: NSColor) {
    statusItem.button?.attributedTitle = NSAttributedString(string: title, attributes: [.foregroundColor: color])
  }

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
        self.fetchJSON("/api/state", timeout: 8.0) { state in
          self.fetchJSON("/api/cloud", timeout: 3.0) { cloud in
            self.polling = false
            if let state { self.latestState = state }
            if let cloud { self.latestCloud = cloud }
            self.update()
          }
        }
      } else {
        self.consecutiveHealthFails += 1
        self.polling = false
        self.update()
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

  private func autoTakeoverInfo() -> [String: Any]? {
    latestHealth?["autoTakeover"] as? [String: Any]
  }

  private func locals() -> [[String: Any]] {
    latestState?["locals"] as? [[String: Any]] ?? []
  }

  private func status(of local: [String: Any]) -> String {
    (local["assessment"] as? [String: Any])?["status"] as? String ?? "unknown"
  }

  private func count(_ status: String) -> Int {
    locals().filter { self.status(of: $0) == status }.count
  }

  private func update() {
    if !daemonOnline() {
      setBadge("D++ off", color: .systemRed)
      rebuildMenu()
      return
    }
    let questions = count("waiting_question")
    let permissions = count("waiting_permission")
    let rescue = count("needs_rescue")
    let running = count("working") + count("possibly_active")
    let risk = count("at_risk")
    var parts: [String] = []
    if questions > 0 { parts.append("\(questions)问") }
    if permissions > 0 { parts.append("\(permissions)权") }
    if rescue > 0 { parts.append("\(rescue)救") }
    if running > 0 { parts.append("\(running)跑") }
    if parts.isEmpty && risk > 0 { parts.append("\(risk)险") }
    if parts.isEmpty && desktopUnattached() {
      setBadge("D++ 待挂载", color: .systemOrange)
      rebuildMenu()
      return
    }
    let title = "D++ " + (parts.isEmpty ? "稳" : parts.joined(separator: " "))
    let color: NSColor
    if questions > 0 || permissions > 0 || rescue > 0 {
      color = .systemOrange
    } else if risk > 0 {
      color = .systemRed
    } else if running > 0 {
      color = .systemBlue
    } else {
      color = .systemGreen
    }
    setBadge(title, color: color)
    rebuildMenu()
  }

  private func addDisabled(_ menu: NSMenu, _ title: String) {
    let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
    item.isEnabled = false
    menu.addItem(item)
  }

  private func projectName(_ local: [String: Any]) -> String {
    guard let path = local["working_directory"] as? String, !path.isEmpty else { return "" }
    return URL(fileURLWithPath: path).lastPathComponent
  }

  private func sessionTitle(_ local: [String: Any]) -> String {
    let id = local["id"] as? String ?? "unknown"
    let title = (local["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
    let project = projectName(local)
    if let title, !title.isEmpty { return project.isEmpty ? title : "\(title) · \(project)" }
    return project.isEmpty ? id : "\(id) · \(project)"
  }

  private func detail(_ local: [String: Any]) -> String {
    let hook = local["liveHook"] as? [String: Any]
    let pieces = [hook?["toolName"] as? String, hook?["toolSummary"] as? String].compactMap { $0 }.filter { !$0.isEmpty }
    if !pieces.isEmpty { return pieces.joined(separator: " · ") }
    return (local["assessment"] as? [String: Any])?["label"] as? String ?? ""
  }

  private func addSessionItems(_ menu: NSMenu, title: String, sessions: [[String: Any]]) {
    if sessions.isEmpty { return }
    menu.addItem(.separator())
    addDisabled(menu, title)
    for local in sessions {
      let suffix = detail(local)
      let item = NSMenuItem(title: sessionTitle(local) + (suffix.isEmpty ? "" : " — \(suffix)"), action: #selector(openSession(_:)), keyEquivalent: "")
      item.target = self
      item.representedObject = local["id"] as? String ?? ""
      menu.addItem(item)
    }
  }

  private func rebuildMenu() {
    let menu = NSMenu()

    if !daemonOnline() {
      addDisabled(menu, "Daemon: 已离线")
    } else if let health = latestHealth {
      let lag = health["eventLoopLagMs"] as? NSNumber ?? 0
      let port = health["port"] as? NSNumber ?? 3426
      addDisabled(menu, "Daemon: 运行中 (:\(port) · 滞后 \(lag)ms)")
    } else {
      addDisabled(menu, "Daemon: 状态未知")
    }
    let daemonAction = NSMenuItem(title: daemonOnline() ? "重启 Daemon" : "启动 / 重启 Daemon", action: #selector(restartDaemon), keyEquivalent: "")
    daemonAction.target = self
    menu.addItem(daemonAction)

    let appInfo = devinAppInfo()
    let appStatus = appInfo?["status"] as? String ?? "unknown"
    if daemonOnline() {
      switch appStatus {
      case "running_attached":
        addDisabled(menu, "Devin Desktop: 已挂载 HUD")
      case "running_unattached":
        addDisabled(menu, "Devin Desktop: 运行中（未挂载）")
      case "stopped":
        addDisabled(menu, "Devin Desktop: 未运行")
      default:
        addDisabled(menu, "Devin Desktop: 状态未知")
      }
      if appStatus == "running_unattached" {
        let mount = NSMenuItem(title: "重启并挂载 Devin Desktop…", action: #selector(mountDesktop), keyEquivalent: "")
        mount.target = self
        menu.addItem(mount)
      } else if appStatus != "running_attached" {
        let launch = NSMenuItem(title: "启动 Devin Desktop", action: #selector(launchDesktop), keyEquivalent: "")
        launch.target = self
        menu.addItem(launch)
      }
      let takeover = NSMenuItem(title: "自动接管 Devin Desktop", action: #selector(toggleAutoTakeover), keyEquivalent: "")
      takeover.target = self
      takeover.state = (autoTakeoverInfo()?["enabled"] as? Bool ?? false) ? .on : .off
      menu.addItem(takeover)
    }

    if let state = latestState, daemonOnline() {
      menu.addItem(.separator())
      let questions = count("waiting_question")
      let permissions = count("waiting_permission")
      let rescue = count("needs_rescue")
      let running = count("working") + count("possibly_active")
      let risk = count("at_risk")
      addDisabled(menu, "等答 \(questions) · 等权 \(permissions) · 要救 \(rescue) · 运行 \(running) · 风险 \(risk)")
      if let policy = state["policy"] as? [String: Any], let mode = policy["mode"] as? String {
        addDisabled(menu, "Cost Guard \(mode)")
      }
      if let quota = latestCloud?["quota"] as? [String: Any], let weekly = quota["weekly_percentage"] as? NSNumber {
        addDisabled(menu, String(format: "Weekly Quota %.0f%%", weekly.doubleValue))
      }
      let attentionStatuses: Set<String> = ["waiting_question", "waiting_permission", "needs_rescue"]
      let attention = locals().filter { attentionStatuses.contains(status(of: $0)) }.prefix(8)
      addSessionItems(menu, title: "Attention", sessions: Array(attention))
      let activeStatuses: Set<String> = ["working", "possibly_active"]
      let active = locals().filter { activeStatuses.contains(status(of: $0)) }.prefix(6)
      addSessionItems(menu, title: "Active", sessions: Array(active))
    }

    menu.addItem(.separator())
    let console = NSMenuItem(title: "打开 Devin++ 首页", action: #selector(openConsole), keyEquivalent: "")
    console.target = self
    menu.addItem(console)
    let doctor = NSMenuItem(title: "打开配置体检", action: #selector(openDoctor), keyEquivalent: "")
    doctor.target = self
    menu.addItem(doctor)
    if FileManager.default.fileExists(atPath: "/Applications/Devin++.app") {
      let devin = NSMenuItem(title: "Open Devin++.app", action: #selector(openDevinApp), keyEquivalent: "")
      devin.target = self
      menu.addItem(devin)
    }
    let probe = NSMenuItem(title: "Probe Rate Limit…", action: #selector(probeRateLimit), keyEquivalent: "")
    probe.target = self
    probe.isEnabled = daemonOnline()
    menu.addItem(probe)
    let cancel = NSMenuItem(title: "Cancel Pending Queue…", action: #selector(cancelPendingQueue), keyEquivalent: "")
    cancel.target = self
    cancel.isEnabled = daemonOnline()
    menu.addItem(cancel)
    menu.addItem(.separator())
    addQuit(menu)
    statusItem.menu = menu
  }

  private func addQuit(_ menu: NSMenu) {
    let quit = NSMenuItem(title: "Quit Devin++ Menu", action: #selector(quitApp), keyEquivalent: "q")
    quit.target = self
    menu.addItem(quit)
  }

  @objc private func openConsole() {
    if let url = URL(string: baseURL + "/") { NSWorkspace.shared.open(url) }
  }

  @objc private func openDoctor() {
    if let url = URL(string: baseURL + "/?tab=settings&sub=doctor") { NSWorkspace.shared.open(url) }
  }

  @objc private func openSession(_ sender: NSMenuItem) {
    guard let id = sender.representedObject as? String, !id.isEmpty else { return }
    if let url = URL(string: baseURL + "/#session-" + id) { NSWorkspace.shared.open(url) }
  }

  @objc private func openDevinApp() {
    NSWorkspace.shared.open(URL(fileURLWithPath: "/Applications/Devin++.app"))
  }

  private func confirm(_ message: String) -> Bool {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = message
    alert.addButton(withTitle: "OK")
    alert.addButton(withTitle: "Cancel")
    return alert.runModal() == .alertFirstButtonReturn
  }

  private func post(_ path: String, json: [String: Any]) {
    guard let url = URL(string: baseURL + path), let body = try? JSONSerialization.data(withJSONObject: json) else { return }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.httpBody = body
    URLSession.shared.dataTask(with: request) { _, _, _ in }.resume()
  }

  private func runCli(_ arguments: [String]) {
    guard FileManager.default.fileExists(atPath: cliPath) else { return }
    let process = Process()
    process.executableURL = URL(fileURLWithPath: cliPath)
    process.arguments = arguments
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try? process.run()
  }

  @objc private func restartDaemon() {
    runCli([daemonOnline() ? "restart" : "start"])
    consecutiveHealthFails = 0
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in self?.poll() }
  }

  @objc private func launchDesktop() {
    post("/api/desktop/launch", json: ["restartIfUnattached": false])
    DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [weak self] in self?.poll() }
  }

  @objc private func mountDesktop() {
    guard confirm("Devin Desktop 正在运行但未开启调试端口。平滑退出并带调试参数重启？未保存的回合输出可能受影响。") else { return }
    post("/api/desktop/launch", json: ["restartIfUnattached": true])
    DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [weak self] in self?.poll() }
  }

  @objc private func toggleAutoTakeover() {
    let current = autoTakeoverInfo()?["enabled"] as? Bool ?? false
    post("/api/desktop/auto-takeover", json: ["enabled": !current])
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in self?.poll() }
  }

  @objc private func probeRateLimit() {
    guard confirm("Probe rate limit with one minimal free-model prompt?") else { return }
    post("/api/probe", json: ["confirm": true])
  }

  @objc private func cancelPendingQueue() {
    guard confirm("Cancel all pending Devin++ queue items? Already-sent prompts cannot be withdrawn.") else { return }
    post("/api/queue/cancel", json: ["all": true])
  }

  @objc private func quitApp() {
    NSApplication.shared.terminate(nil)
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
