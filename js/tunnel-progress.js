// js/tunnel-progress.js
// Progression estimée sans signal dans un tunnel déclaré, commune aux modes
// train et voiture. Logique PURE : les tunnels sont donnés en km-route
// croissants, quel que soit le mode qui les a bornés.

/**
 * Prolonge une dernière progression mesurée à vitesse constante lorsqu'elle
 * atteint un tunnel. La progression continue jusqu'à la sortie puis pendant le
 * délai de raccrochage ; au-delà, la distance retournée est figée. Un tunnel
 * atteint pendant ce délai prolonge l'estimation : le récepteur n'a pas eu le
 * temps de raccrocher entre les deux.
 * @param {Array<{name:string, startKm:number, endKm:number}>} tunnels
 * @param {{entryToleranceM?:number, exitGraceMs?:number}} options
 * @returns {{phase:'tunnel'|'lost', doneKm:number, tunnel:object, inExitGrace:boolean,
 *   exitElapsedMs:number, graceEndElapsedMs:number}|null} null hors tunnel
 */
export function estimateTunnelProgress(tunnels, totalKm, startRouteKm, speedKmh, elapsedMs, options = {}) {
    if (!Array.isArray(tunnels) || !Number.isFinite(startRouteKm) || !Number.isFinite(speedKmh) || speedKmh <= 0 ||
        !Number.isFinite(elapsedMs) || elapsedMs < 0) return null;

    const entryToleranceKm = Math.max(0, Number(options.entryToleranceM) || 0) / 1000;
    const exitGraceMs = Math.max(0, Number(options.exitGraceMs) || 0);
    const speedKmPerMs = speedKmh / 3_600_000;
    const predictedKm = startRouteKm + speedKmPerMs * elapsedMs;
    const reached = item => predictedKm >= item.startKm - entryToleranceKm;

    let index = tunnels.findIndex(item => startRouteKm <= item.endKm && reached(item));
    if (index < 0) return null;
    const graceKm = speedKmPerMs * exitGraceMs;
    while (index + 1 < tunnels.length && reached(tunnels[index + 1]) &&
        tunnels[index + 1].startKm - entryToleranceKm <= tunnels[index].endKm + graceKm) index += 1;
    const tunnel = tunnels[index];

    const exitElapsedMs = Math.max(0, (tunnel.endKm - startRouteKm) / speedKmPerMs);
    const graceEndElapsedMs = exitElapsedMs + exitGraceMs;
    const simulatedElapsedMs = Math.min(elapsedMs, graceEndElapsedMs);

    return {
        phase: elapsedMs <= graceEndElapsedMs ? 'tunnel' : 'lost',
        doneKm: Math.min(totalKm, startRouteKm + speedKmPerMs * simulatedElapsedMs),
        tunnel,
        inExitGrace: elapsedMs > exitElapsedMs && elapsedMs <= graceEndElapsedMs,
        exitElapsedMs,
        graceEndElapsedMs
    };
}
