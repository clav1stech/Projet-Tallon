// js/wake-lock.js
// Écran maintenu allumé pendant une session, commun aux modes train et voiture.
// Un écran verrouillé gèle la page : plus aucune position n'est acquise.
//
// Deux voies : le conteneur iOS (ios/Tallon/ScreenBridge.swift), dont la page
// n'est pas servie dans un contexte où l'API web est garantie, et l'API Screen
// Wake Lock partout ailleurs. Sans l'une ni l'autre, le suivi fonctionne
// normalement et l'écran suit les réglages de l'appareil.

export function createScreenWakeLock({ win = window, doc = document, nav = navigator } = {}) {
    let wanted = false;
    let sentinel = null;
    let pending = false;

    const bridge = () => win.webkit?.messageHandlers?.tallonScreen;

    async function acquire() {
        if (!wanted || pending || (sentinel && !sentinel.released) || !nav.wakeLock || doc.visibilityState !== 'visible') return;
        pending = true;
        try {
            const lock = await nav.wakeLock.request('screen');
            // La session a pu se clore pendant la demande.
            if (wanted) sentinel = lock;
            else await lock.release();
        } catch (error) {
            // Refus ordinaire (économie d'énergie, page masquée entre-temps).
            console.info(`[Écran] Maintien allumé refusé (${error.name || error.message})`);
        } finally {
            pending = false;
        }
    }

    // Le système lève le verrou dès que la page est masquée, sans le rendre au retour.
    doc.addEventListener('visibilitychange', acquire);

    return {
        enable() {
            if (wanted) return;
            wanted = true;
            if (bridge()) bridge().postMessage({ keepAwake: true });
            else acquire();
        },
        disable() {
            if (!wanted) return;
            wanted = false;
            if (bridge()) bridge().postMessage({ keepAwake: false });
            const lock = sentinel;
            sentinel = null;
            lock?.release().catch(() => { /* déjà levé par le système */ });
        }
    };
}
