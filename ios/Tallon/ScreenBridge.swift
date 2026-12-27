import UIKit
import WebKit

/// Réglages d'écran demandés par la page, via
/// `webkit.messageHandlers.tallonScreen.postMessage(…)` :
/// `{ keepAwake }` pendant une session de suivi (js/wake-lock.js),
/// `{ darkPage }` au passage du thème de nuit voiture (js/car-ui.js).
final class ScreenBridge: NSObject, WKScriptMessageHandler {
    static let name = "tallonScreen"

    var onDarkPage: ((Bool) -> Void)?

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.protocol == BundleSchemeHandler.scheme,
              let body = message.body as? [String: Any] else { return }
        if let keepAwake = body["keepAwake"] as? Bool {
            UIApplication.shared.isIdleTimerDisabled = keepAwake
        }
        if let darkPage = body["darkPage"] as? Bool {
            onDarkPage?(darkPage)
        }
    }
}
