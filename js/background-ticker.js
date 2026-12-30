// js/background-ticker.js
// Horloge périodique qui garde sa cadence quand la page est masquée (autre
// onglet, autre espace plein écran, fenêtre recouverte). Les navigateurs y
// ralentissent les minuteurs de la page, jusqu'à un battement par minute, mais
// pas ceux d'un Worker ni les messages qu'il envoie.
//
// Le minuteur de la page démarre toujours et ne s'efface qu'au premier message
// du Worker : un Worker absent, refusé ou muet (schéma `tallon://` du conteneur
// iOS) laisse donc un suivi normal au premier plan.
//
// Hors de portée : une page gelée par le système (téléphone verrouillé) et la
// géolocalisation native, que le navigateur suspend dans une page masquée.

/**
 * @param {() => void} onTick
 * @param {number} intervalMs
 * @returns {{stop: () => void}}
 */
export function startBackgroundTicker(onTick, intervalMs, { win = window, doc = document } = {}) {
    let worker = null;
    let stopped = false;
    let pageTimer = win.setInterval(onTick, intervalMs);

    const clearPageTimer = () => {
        if (pageTimer !== null) win.clearInterval(pageTimer);
        pageTimer = null;
    };

    if (typeof win.Worker === 'function') {
        try {
            worker = new win.Worker(new URL('./tick-worker.js', import.meta.url));
            worker.onmessage = () => {
                // Un message déjà en file peut arriver après l'arrêt.
                if (stopped) return;
                clearPageTimer();
                onTick();
            };
            worker.postMessage({ intervalMs });
        } catch (error) {
            console.info(`[Horloge] Worker indisponible (${error.name || error.message}), minuteur de la page conservé`);
        }
    }

    // Retour au premier plan : affichage à jour sans attendre le battement suivant.
    const onVisibility = () => { if (doc.visibilityState === 'visible') onTick(); };
    doc.addEventListener('visibilitychange', onVisibility);

    return {
        stop() {
            stopped = true;
            clearPageTimer();
            worker?.terminate();
            doc.removeEventListener('visibilitychange', onVisibility);
        }
    };
}
