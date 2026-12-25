// tests/trainTunnelProgress.test.js
// Tunnels des trajets réels et progression estimée du cockpit train.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STATE as STATE_SHAPE, createSessionState } from '../js/state.js';
import { MAIN_ROUTES } from '../js/routes-config.js';
import { buildCarouselModel, buildCockpitModel, ingestFix, installTripPlan, startSession } from '../js/tracking-session.js';
import { TRAIN_TUNNEL } from '../js/train-config.js';
import { buildTripPlan } from '../js/trip-config.js';
import { estimateTunnelProgress } from '../js/tunnel-progress.js';

const data = JSON.parse(readFileSync(new URL('../data/masterRoutes.normalized.json', import.meta.url)));
const DEP = new Date(2026, 10, 15, 9, 58, 0, 0).getTime();
const planOf = key => buildTripPlan({ mainRouteKey: key, departureTime: '09:58' }, data, DEP);
const tunnelOf = (plan, id) => plan.tunnels.find(t => t.id === id);

/** Suivi à vitesse constante, un fix par seconde, de `fromKm` à `toKm`. */
function drive(plan, fromKm, toKm, kmh, state = null, startTs = DEP + 600_000) {
    if (!state) {
        state = structuredClone({ ...STATE_SHAPE, points: {}, trajets: [], railCorridor: null });
        state.session = createSessionState();
        startSession(state, startTs);
        installTripPlan(state, plan);
    }
    let ts = startTs;
    for (let km = fromKm; km <= toKm; km += kmh / 3600, ts += 1000) ingestFix(state, fixAt(plan, km), ts, { locationMethod: 'geo' });
    return { state, ts: ts - 1000 };
}

function fixAt(plan, km, accuracy = 10) {
    let i = 0;
    while (i < plan.route.length - 2 && plan.cumKm[i + 1] <= km) i++;
    const [a, b] = [plan.route[i], plan.route[i + 1]];
    const t = (km - plan.cumKm[i]) / (plan.cumKm[i + 1] - plan.cumKm[i]);
    return { coords: { latitude: a.lat + (b.lat - a.lat) * t, longitude: a.lon + (b.lon - a.lon) * t, accuracy } };
}

describe('tunnels des trajets', () => {
    it.each(Object.keys(MAIN_ROUTES))('%s : bornes ordonnées et longueurs conformes aux données', key => {
        const plan = planOf(key);
        expect(plan.tunnels.length).toBeGreaterThan(0);
        plan.tunnels.forEach((tunnel, i) => {
            const km = tunnel.endKm - tunnel.startKm;
            expect(km).toBeGreaterThan(0.5);
            expect(km).toBeLessThan(9);
            const declaredM = data.points[tunnel.id].longueur;
            if (declaredM) expect(Math.abs(km - declaredM / 1000)).toBeLessThan(0.35);
            if (i) expect(tunnel.startKm).toBeGreaterThanOrEqual(plan.tunnels[i - 1].endKm);
        });
    });
});

describe('cockpit en tunnel', () => {
    const plan = planOf('PARIS_TO_MARSEILLE');
    const tunnel = tunnelOf(plan, 'TUNNEL_DE_TARTAIGUILLE');
    const enter = () => drive(plan, tunnel.startKm - 5, tunnel.startKm + 0.05, 270);

    it('avance à la vitesse d’entrée sans rien constater, puis se fige', () => {
        const { state, ts } = enter();
        const entry = buildCockpitModel(state, ts);
        const before = structuredClone(state);
        expect(entry.progress.estimated).toBe(false);

        const inside = buildCockpitModel(state, ts + 20_000);
        expect(inside.location.signal).toBe('tunnel');
        expect(inside.tunnel.name).toContain('Tartaiguille');
        expect(inside.speedReliable).toBe(false);
        expect(inside.progress.doneKm - entry.progress.doneKm).toBeCloseTo(1.5, 1);
        expect(inside.nextStop.distanceKm).toBeLessThan(entry.nextStop.distanceKm - 1);
        expect(buildCarouselModel(state, inside, ts + 20_000).some(p => p.estimatedTs != null)).toBe(true);

        const lost = buildCockpitModel(state, ts + 140_000);
        expect(lost.location.signal).toBe('lost');
        expect(lost.tunnel).toBeNull();
        expect(lost.progress.doneKm).toBeCloseTo(tunnel.endKm + 270 / 3600 * TRAIN_TUNNEL.exitGraceMs / 1000, 1);
        expect(buildCockpitModel(state, ts + 200_000).progress.doneKm).toBe(lost.progress.doneKm);
        expect(state).toEqual(before);
    });

    it('raccroche à la mesure dès la sortie', () => {
        const { state, ts } = enter();
        const outTs = ts + 40_000;
        const outKm = tunnel.startKm + 0.05 + 270 / 3600 * 40;
        const estimated = buildCockpitModel(state, outTs);
        ingestFix(state, fixAt(plan, outKm), outTs, { locationMethod: 'geo' });
        const measured = buildCockpitModel(state, outTs);
        expect(measured.progress.estimated).toBe(false);
        expect(measured.location.signal).toBe('ok');
        expect(Math.abs(measured.progress.doneKm - estimated.progress.doneKm)).toBeLessThan(0.15);
        expect(measured.speedKmh).toBeCloseTo(270, -1);
    });

    it('garde l’estimation malgré un fix cellulaire imprécis ou une position hors trajet', () => {
        const { state, ts } = enter();
        ingestFix(state, fixAt(plan, tunnel.startKm + 1, 2000), ts + 31_000, { locationMethod: 'geo' });
        const model = buildCockpitModel(state, ts + 32_000);
        expect(model.location.signal).toBe('tunnel');
        expect(model.progress.doneKm).toBeCloseTo(tunnel.startKm + 0.05 + 270 / 3600 * 32, 0);
    });

    it('hors tunnel, une perte de signal n’invente aucune progression', () => {
        const { state, ts } = drive(plan, tunnel.startKm - 60, tunnel.startKm - 55, 270);
        const model = buildCockpitModel(state, ts + 60_000);
        expect(model.progress.estimated).toBe(false);
        expect(model.location.signal).toBe('lost');
    });

    it('enchaîne Limeil et Villecresnes, trop proches pour raccrocher', () => {
        const lyon = planOf('PARIS_TO_LPD');
        const first = tunnelOf(lyon, 'TUNNEL_DE_LIMEIL_BREVANNES');
        const second = tunnelOf(lyon, 'TRANCHEE_COUVERTE_DE_VILLECRESNE');
        const ms = ((second.startKm + second.endKm) / 2 - first.startKm) / 220 * 3_600_000;
        const estimate = estimateTunnelProgress(lyon.tunnels, lyon.totalKm, first.startKm, 220, ms, TRAIN_TUNNEL);
        expect(estimate.phase).toBe('tunnel');
        expect(estimate.tunnel.name).toBe(second.name);
    });
});
