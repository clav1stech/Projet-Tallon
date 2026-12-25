import UIKit
import WebKit

/// Maintien de l'écran allumé pendant une session de suivi (js/wake-lock.js) :
/// `webkit.messageHandlers.tallonScreen.postMessage({ keepAwake: true })`.
final class ScreenBridge: NSObject, WKScriptMessageHandler {
    static let name = "tallonScreen"

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.protocol == BundleSchemeHandler.scheme,
              let body = message.body as? [String: Any],
              let keepAwake = body["keepAwake"] as? Bool else { return }
        UIApplication.shared.isIdleTimerDisabled = keepAwake
    }
}
