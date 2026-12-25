// js/train-tunnels.js
// Tunnels d'un trajet ferroviaire, bornés en km-route. Logique PURE.
//
// Un ouvrage directionnel porte l'entrée de chaque sens de circulation
// (V1/V2) : l'entrée d'un sens est la sortie de l'autre. Les deux bornes se
// lisent donc dans les points du trajet ; `longueur` est absente de plusieurs
// tunnels.

import { buildSegmentCandidate } from './functions.js';
import { TRAIN_TUNNEL } from './train-config.js';

function exitCoordinates(point) {
    const ends = [[point.lat_V1, point.lon_V1], [point.lat_V2, point.lon_V2]];
    if (!ends.flat().every(Number.isFinite)) return null;
    return point.lat === point.lat_V1 && point.lon === point.lon_V1 ? ends[1] : ends[0];
}

/**
 * @param {Array} route - points de buildEffectiveRoute, coordonnées de voie résolues
 * @param {number[]} cumKm - distance cumulée de chaque point
 * @returns {Array<{id:string, name:string, startKm:number, endKm:number}>}
 */
export function listTrainTunnels(route, cumKm) {
    const tunnels = [];
    route.forEach((point, idx) => {
        if (point.type !== 'ouvrage_art' || !TRAIN_TUNNEL.namePattern.test(point.name)) return;
        const exit = exitCoordinates(point);
        if (!exit) return;
        // La sortie peut se trouver au-delà du point suivant du trajet.
        let best = null;
        for (let i = idx; i < route.length - 1 && cumKm[i] - cumKm[idx] <= TRAIN_TUNNEL.maxLengthKm; i++) {
            const candidate = buildSegmentCandidate(route[i], route[i + 1], exit[0], exit[1]);
            if (candidate && (!best || candidate.offsetKm < best.offsetKm)) {
                best = { offsetKm: candidate.offsetKm, endKm: cumKm[i] + candidate.distanceFromSegmentStart };
            }
        }
        // Là où le tracé du moteur coupe une courbe, la projection raccourcit
        // l'ouvrage : la longueur déclarée, si elle existe, sert de minimum.
        const startKm = cumKm[idx];
        const endKm = Math.max(best ? best.endKm : startKm, startKm + (Number(point.longueur) || 0) / 1000);
        if (endKm > startKm) tunnels.push({ id: point.id, name: point.name, startKm, endKm });
    });
    return tunnels;
}
