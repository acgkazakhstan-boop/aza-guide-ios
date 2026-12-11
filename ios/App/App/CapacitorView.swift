import SwiftUI
import WebKit
import CoreLocation
import Capacitor

/// Capacitor view controller plus two things:
/// 1) it injects www/native-bridge.js (bundled in the app) at document start, for the app host only;
/// 2) it answers navigator.geolocation from the app itself (CoreLocation), so the user sees only the one
///    iOS system prompt and never the extra per-launch WebKit prompt "app.acg-kz.com would like to use your location".
final class AzaBridgeViewController: CAPBridgeViewController {
    private let geo = AzaGeoHandler()

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        guard let webView = webView else { return }
        let ucc = webView.configuration.userContentController
        geo.webView = webView
        ucc.add(geo, name: "azaGeo")
        guard
            let url = Bundle.main.url(forResource: "native-bridge", withExtension: "js", subdirectory: "public"),
            let source = try? String(contentsOf: url, encoding: .utf8)
        else { return }
        // The script itself is a no-op outside app.acg-kz.com; the guard below keeps it off other hosts as well.
        let guarded = "if (location.hostname === 'app.acg-kz.com') {\n" + source + "\n}"
        let script = WKUserScript(source: guarded, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        ucc.addUserScript(script)
    }
}

/// Location for the web app (main frame of app.acg-kz.com only), "when in use" only.
/// JS sends {op: "get", id} / {op: "watch"} / {op: "clear"}; answers go to window.__azaGeoCb.
final class AzaGeoHandler: NSObject, WKScriptMessageHandler, CLLocationManagerDelegate {
    weak var webView: WKWebView?
    private let manager = CLLocationManager()
    private var pending: [Int] = []
    private var watching = false
    private var running = false

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.host == "app.acg-kz.com",
              let body = message.body as? [String: Any],
              let op = body["op"] as? String
        else { return }
        switch op {
        case "get":
            if let id = (body["id"] as? NSNumber)?.intValue { pending.append(id) }
            start()
        case "watch":
            watching = true
            start()
        case "clear":
            watching = false
            if pending.isEmpty { stop() }
        default:
            break
        }
    }

    private func start() {
        switch manager.authorizationStatus {
        case .notDetermined:
            manager.requestWhenInUseAuthorization()
        case .denied, .restricted:
            fail(code: 1)
        default:
            if !running { running = true; manager.startUpdatingLocation() }
        }
    }

    private func stop() {
        if running { running = false; manager.stopUpdatingLocation() }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        switch manager.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways:
            if !pending.isEmpty || watching { start() }
        case .denied, .restricted:
            if !pending.isEmpty || watching { fail(code: 1) }
        default:
            break
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let l = locations.last else { return }
        let ids = pending
        pending.removeAll()
        let js = "window.__azaGeoCb&&window.__azaGeoCb({ok:true,ids:" + list(ids)
            + ",lat:" + num(l.coordinate.latitude) + ",lng:" + num(l.coordinate.longitude)
            + ",acc:" + num(l.horizontalAccuracy)
            + ",alt:" + (l.verticalAccuracy >= 0 ? num(l.altitude) : "null")
            + ",altAcc:" + (l.verticalAccuracy >= 0 ? num(l.verticalAccuracy) : "null")
            + ",hdg:" + (l.course >= 0 ? num(l.course) : "null")
            + ",spd:" + (l.speed >= 0 ? num(l.speed) : "null")
            + ",ts:" + num((l.timestamp.timeIntervalSince1970 * 1000).rounded()) + "})"
        send(js)
        if !watching { stop() }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let code = (error as? CLError)?.code
        if code == .locationUnknown { return } // iOS keeps trying; the JS timeout decides
        fail(code: code == .denied ? 1 : 2)
    }

    private func fail(code: Int) {
        let ids = pending
        pending.removeAll()
        stop()
        if code == 1 { watching = false }
        send("window.__azaGeoCb&&window.__azaGeoCb({ok:false,code:\(code),ids:" + list(ids) + "})")
    }

    private func send(_ js: String) {
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func list(_ ids: [Int]) -> String { "[" + ids.map { String($0) }.joined(separator: ",") + "]" }
    private func num(_ d: Double) -> String { d.isFinite ? String(d) : "null" }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        AzaBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
