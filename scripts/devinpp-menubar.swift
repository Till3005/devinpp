import AppKit
import Foundation

final class AppDelegate: NSObject, NSApplicationDelegate {
  private var statusItem: NSStatusItem!
  private var latestState: [String: Any]?
  private var latestCloud: [String: Any]?
  private var polling = false
  private let baseURL = "http://127.0.0.1:3426"

  func applicationDidFinishLaunching(_ notification: Notification) {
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

  private func fetchJSON(_ path: String, completion: @escaping ([String: Any]?) -> Void) {
    guard let url = URL(string: baseURL + path) else {
      completion(nil)
      return
    }
    var request = URLRequest(url: url)
    request.timeoutInterval = 2.5
    URLSession.shared.dataTask(with: request) { data, response, _ in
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
    fetchJSON("/api/state") { [weak self] state in
      guard let self else { return }
      self.fetchJSON("/api/cloud") { cloud in
        self.polling = false
        self.latestState = state
        self.latestCloud = cloud
        self.update()
      }
    }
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
    guard latestState != nil else {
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
    guard let state = latestState else {
      addDisabled(menu, "Devin++ daemon offline")
      let open = NSMenuItem(title: "Open Devin++ Console", action: #selector(openConsole), keyEquivalent: "")
      open.target = self
      menu.addItem(open)
      menu.addItem(.separator())
      addQuit(menu)
      statusItem.menu = menu
      return
    }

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

    menu.addItem(.separator())
    let console = NSMenuItem(title: "Open Devin++ Console", action: #selector(openConsole), keyEquivalent: "")
    console.target = self
    menu.addItem(console)
    if FileManager.default.fileExists(atPath: "/Applications/Devin++.app") {
      let devin = NSMenuItem(title: "Open Devin++.app", action: #selector(openDevinApp), keyEquivalent: "")
      devin.target = self
      menu.addItem(devin)
    }
    let probe = NSMenuItem(title: "Probe Rate Limit…", action: #selector(probeRateLimit), keyEquivalent: "")
    probe.target = self
    menu.addItem(probe)
    let cancel = NSMenuItem(title: "Cancel Pending Queue…", action: #selector(cancelPendingQueue), keyEquivalent: "")
    cancel.target = self
    menu.addItem(cancel)
    menu.addItem(.separator())
    addQuit(menu)
    statusItem.menu = menu
  }

  private func addQuit(_ menu: NSMenu) {
    let quit = NSMenuItem(title: "Quit Devin++ Menu", action: #selector(quit), keyEquivalent: "q")
    quit.target = self
    menu.addItem(quit)
  }

  @objc private func openConsole() {
    if let url = URL(string: baseURL + "/") { NSWorkspace.shared.open(url) }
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

  @objc private func probeRateLimit() {
    guard confirm("Probe rate limit with one minimal free-model prompt?") else { return }
    post("/api/probe", json: ["confirm": true])
  }

  @objc private func cancelPendingQueue() {
    guard confirm("Cancel all pending Devin++ queue items? Already-sent prompts cannot be withdrawn.") else { return }
    post("/api/queue/cancel", json: ["all": true])
  }

  @objc private func quit() {
    NSApplication.shared.terminate(nil)
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
