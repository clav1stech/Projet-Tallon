import UIKit
import WebKit

/// Réglages d'écran demandés par la page, via
/// `webkit.messageHandlers.tallonScreen.postMessage(…)` :
/// `{ keepAwake }` pendant une session de suivi (js/wake-lock.js),
/// `{ darkPage }` au passage du thème de nuit voiture (js/car-ui.js).
final class ScreenBridge: NSObject, WKScriptMessageHandler {
    static let name = "tallonScreen"

    var onDarkPage: ((Bool) -> Void)?

    #if targetEnvironment(macCatalyst)
    private static var activity: NSObjectProtocol?
    #endif

    static func setKeepAwake(_ keepAwake: Bool) {
        #if targetEnvironment(macCatalyst)
        // Sur Mac, la veille de l'écran se retient par une activité déclarée au système.
        if keepAwake, activity == nil {
            activity = ProcessInfo.processInfo.beginActivity(
                options: [.userInitiated, .idleDisplaySleepDisabled], reason: "Session de suivi")
        } else if !keepAwake, let current = activity {
            ProcessInfo.processInfo.endActivity(current)
            activity = nil
        }
        #else
        UIApplication.shared.isIdleTimerDisabled = keepAwake
        #endif
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.protocol == BundleSchemeHandler.scheme,
              let body = message.body as? [String: Any] else { return }
        if let keepAwake = body["keepAwake"] as? Bool {
            Self.setKeepAwake(keepAwake)
        }
        if let darkPage = body["darkPage"] as? Bool {
            onDarkPage?(darkPage)
        }
    }
}
