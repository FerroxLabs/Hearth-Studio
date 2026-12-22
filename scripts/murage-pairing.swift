// The bridge supplies a fresh challenge over a private pipe. No logging or persistence.
import AppKit
guard let code = readLine(), code.utf8.count == 6, code.utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }) else { exit(1) }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let alert = NSAlert()
alert.messageText = "Pair with Hearth"
alert.informativeText = "Only continue if you started this connection. Keep this code private.\n\nEnter it in Hearth → Local MCP. Confirm pairing, then choose what the app can access. Keep the connection open until setup finishes.\n\n" + code
alert.addButton(withTitle: "Dismiss")
alert.window.level = .floating
alert.window.sharingType = .none
Timer.scheduledTimer(withTimeInterval: 58, repeats: false) { _ in NSApp.abortModal() }
alert.runModal()
