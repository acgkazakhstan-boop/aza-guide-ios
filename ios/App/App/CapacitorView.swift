import SwiftUI
import AuthenticationServices
import WebKit
import CoreLocation
import Capacitor
import StoreKit

/// Capacitor view controller plus two things:
/// 1) it injects www/native-bridge.js (bundled in the app) at document start, for the app host only;
/// 2) it answers navigator.geolocation from the app itself (CoreLocation), so the user sees only the one
///    iOS system prompt and never the extra per-launch WebKit prompt "app.acg-kz.com would like to use your location".
final class AzaBridgeViewController: CAPBridgeViewController {
    private let geo = AzaGeoHandler()
    private let iap = AzaIAPHandler()

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        guard let webView = webView else { return }
        // Keep every layer under the page white, like LaunchScreen.storyboard, until app.acg-kz.com paints.
        view.backgroundColor = .white
        webView.isOpaque = true
        webView.backgroundColor = .white
        webView.scrollView.backgroundColor = .white
        webView.underPageBackgroundColor = .white
        let ucc = webView.configuration.userContentController
        geo.webView = webView
        ucc.add(geo, name: "azaGeo")
        iap.webView = webView
        // 1.5: native Sign in with Apple, exposed to the web app as window.Capacitor.Plugins.SignInWithApple.
        bridge?.registerPluginInstance(AzaSignInWithApplePlugin())
        ucc.add(iap, name: "azaIAP")
        iap.start()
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

/// Premium: in-app subscriptions through StoreKit 2 for the web app (main frame of app.acg-kz.com only). No third-party SDK.
/// JS (native-bridge.js, window.AzaIAP) sends {op, id, args}; answers go to window.__azaIapCb(id, ok, data).
/// Transactions that arrive outside a purchase call (renewals, Ask to Buy, interrupted purchases) go to window.__azaIapUpdate(item).
/// Prices come from the App Store (Product.displayPrice). The signed transaction (JWS) is verified by our server
/// (POST /api/iap/apple/verify); the app finishes the transaction only after the server has accepted it (op "finish").
final class AzaIAPHandler: NSObject, WKScriptMessageHandler {
    weak var webView: WKWebView?
    private var updates: Task<Void, Never>?
    @MainActor private var products: [String: Product] = [:]

    enum Failure: LocalizedError {
        case badRequest, notFound, unverified
        var errorDescription: String? {
            switch self {
            case .badRequest: return "Bad request"
            case .notFound: return "Товар не найден в App Store"
            case .unverified: return "App Store не подтвердил покупку"
            }
        }
    }

    func start() {
        guard updates == nil else { return }
        updates = Task.detached { [weak self] in
            for await result in StoreKit.Transaction.updates {
                await self?.deliver(result)
            }
        }
    }

    deinit { updates?.cancel() }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.host == "app.acg-kz.com",
              let body = message.body as? [String: Any],
              let op = body["op"] as? String,
              let id = (body["id"] as? NSNumber)?.intValue
        else { return }
        let args = body["args"] as? [String: Any] ?? [:]
        Task { @MainActor in
            do {
                let out = try await self.handle(op, args)
                self.reply(id, ok: true, out)
            } catch {
                self.reply(id, ok: false, ["message": error.localizedDescription])
            }
        }
    }

    @MainActor private func handle(_ op: String, _ args: [String: Any]) async throws -> Any {
        switch op {
        case "products":
            let ids = args["ids"] as? [String] ?? []
            var out: [[String: Any]] = []
            for p in try await Product.products(for: ids) {
                products[p.id] = p
                if let sub = p.subscription {
                    var trialDays = 0
                    if await sub.isEligibleForIntroOffer, let intro = sub.introductoryOffer, intro.paymentMode == .freeTrial {
                        trialDays = Self.days(intro.period)
                    }
                    out.append(["id": p.id, "title": p.displayName, "price": p.displayPrice,
                                "kind": "subscription",
                                "period": sub.subscriptionPeriod.unit == .year ? "year" : "month", "trialDays": trialDays])
                } else if p.type == .consumable {
                    out.append(["id": p.id, "title": p.displayName, "price": p.displayPrice,
                                "kind": "consumable", "period": "once", "trialDays": 0])
                }
            }
            return out
        case "purchase":
            guard let pid = args["id"] as? String else { throw Failure.badRequest }
            var product = products[pid]
            if product == nil { product = try await Product.products(for: [pid]).first }
            guard let product else { throw Failure.notFound }
            var options: Set<Product.PurchaseOption> = []
            if let t = args["token"] as? String, let u = UUID(uuidString: t) { options.insert(.appAccountToken(u)) } // links the purchase to the Aza Guide account
            switch try await product.purchase(options: options) {
            case .success(let verification):
                guard case .verified(let tx) = verification else { throw Failure.unverified }
                var item = Self.item(tx, verification.jwsRepresentation)
                item["status"] = "ok"
                return item
            case .pending:
                return ["status": "pending"]
            case .userCancelled:
                return ["status": "cancelled"]
            @unknown default:
                return ["status": "cancelled"]
            }
        case "restore":
            try? await AppStore.sync() // explicit "Restore purchases" tap: may ask for the Apple ID password
            var out: [[String: Any]] = []
            for await v in StoreKit.Transaction.currentEntitlements {
                if case .verified(let tx) = v, tx.productType == .autoRenewable { out.append(Self.item(tx, v.jwsRepresentation)) }
            }
            for await v in StoreKit.Transaction.unfinished {
                if case .verified(let tx) = v, tx.productType == .consumable { out.append(Self.item(tx, v.jwsRepresentation)) }
            }
            return out
        case "pending":
            var out: [[String: Any]] = []
            for await v in StoreKit.Transaction.unfinished {
                if case .verified(let tx) = v, (tx.productType == .autoRenewable || tx.productType == .consumable) {
                    out.append(Self.item(tx, v.jwsRepresentation))
                }
            }
            return out
        case "finish":
            if let s = args["tid"] as? String, let tid = UInt64(s) {
                for await v in StoreKit.Transaction.unfinished {
                    if case .verified(let tx) = v, tx.id == tid { await tx.finish() }
                }
            }
            return ["ok": true]
        default:
            throw Failure.badRequest
        }
    }

    @MainActor private func deliver(_ result: VerificationResult<StoreKit.Transaction>) {
        guard case .verified(let tx) = result, (tx.productType == .autoRenewable || tx.productType == .consumable),
              let json = Self.json(Self.item(tx, result.jwsRepresentation)) else { return }
        webView?.evaluateJavaScript("window.__azaIapUpdate&&window.__azaIapUpdate(" + json + ")", completionHandler: nil)
    }

    @MainActor private func reply(_ id: Int, ok: Bool, _ data: Any) {
        let json = Self.json(data) ?? "null"
        webView?.evaluateJavaScript("window.__azaIapCb&&window.__azaIapCb(\(id)," + (ok ? "true" : "false") + "," + json + ")", completionHandler: nil)
    }

    private static func item(_ tx: StoreKit.Transaction, _ jws: String) -> [String: Any] {
        ["platform": "ios", "signed_transaction": jws, "transaction_id": String(tx.id), "product_id": tx.productID]
    }

    private static func json(_ o: Any) -> String? {
        guard JSONSerialization.isValidJSONObject(o), let d = try? JSONSerialization.data(withJSONObject: o) else { return nil }
        return String(data: d, encoding: .utf8)
    }

    private static func days(_ p: Product.SubscriptionPeriod) -> Int {
        switch p.unit {
        case .day: return p.value
        case .week: return p.value * 7
        case .month: return p.value * 30
        case .year: return p.value * 365
        @unknown default: return p.value
        }
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        AzaBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}


/// 1.5: native Sign in with Apple (AuthenticationServices). Same JS contract as @capacitor-community/apple-sign-in:
/// SignInWithApple.authorize({ clientId, scopes }) resolves { response: { user, email, givenName, familyName, identityToken, authorizationCode } }.
/// Written into the app target instead of the npm plugin, which is built for Capacitor 7 and pulls a second Capacitor via SPM.
@objc(AzaSignInWithApplePlugin)
public class AzaSignInWithApplePlugin: CAPPlugin, CAPBridgedPlugin, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    public let identifier = "AzaSignInWithApplePlugin"
    public let jsName = "SignInWithApple"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authorize", returnType: CAPPluginReturnPromise),
    ]
    private var pendingCall: CAPPluginCall?
    private var controller: ASAuthorizationController?

    @objc func authorize(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.pendingCall != nil {
                call.reject("Sign in with Apple is already in progress", "busy")
                return
            }
            let request = ASAuthorizationAppleIDProvider().createRequest()
            var scopes: [ASAuthorization.Scope] = []
            let scopesStr = call.getString("scopes") ?? "email name"
            if scopesStr.contains("name") { scopes.append(.fullName) }
            if scopesStr.contains("email") { scopes.append(.email) }
            request.requestedScopes = scopes.isEmpty ? nil : scopes
            if let state = call.getString("state") { request.state = state }
            if let nonce = call.getString("nonce") { request.nonce = nonce }
            self.pendingCall = call
            let c = ASAuthorizationController(authorizationRequests: [request])
            c.delegate = self
            c.presentationContextProvider = self
            self.controller = c
            c.performRequests()
        }
    }

    private func finish() -> CAPPluginCall? {
        let c = pendingCall
        pendingCall = nil
        controller = nil
        return c
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let call = finish() else { return }
        guard let cred = authorization.credential as? ASAuthorizationAppleIDCredential,
              let tokenData = cred.identityToken, let token = String(data: tokenData, encoding: .utf8) else {
            call.reject("No identity token from Apple", "no_token")
            return
        }
        var response: [String: Any] = ["user": cred.user, "identityToken": token]
        response["email"] = cred.email ?? NSNull()
        response["givenName"] = cred.fullName?.givenName ?? NSNull()
        response["familyName"] = cred.fullName?.familyName ?? NSNull()
        if let code = cred.authorizationCode, let s = String(data: code, encoding: .utf8) { response["authorizationCode"] = s }
        call.resolve(["response": response])
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        guard let call = finish() else { return }
        if let e = error as? ASAuthorizationError, e.code == .canceled {
            call.reject("canceled", "cancel")
            return
        }
        call.reject(error.localizedDescription, "apple_error", error)
    }

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        return bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}
