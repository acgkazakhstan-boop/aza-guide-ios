import SwiftUI
import WebKit
import Capacitor

/// Capacitor view controller plus one thing: it injects www/native-bridge.js (bundled in the app)
/// at document start, for the app host only. The script is local to the phone and changes nothing on the server.
final class AzaBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        guard
            let url = Bundle.main.url(forResource: "native-bridge", withExtension: "js", subdirectory: "public"),
            let source = try? String(contentsOf: url, encoding: .utf8)
        else { return }
        // The script itself is a no-op outside app.acg-kz.com; the guard below keeps it off other hosts as well.
        let guarded = "if (location.hostname === 'app.acg-kz.com') {\n" + source + "\n}"
        let script = WKUserScript(source: guarded, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        webView?.configuration.userContentController.addUserScript(script)
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        AzaBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
