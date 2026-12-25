// tests/trainTunnel.test.js
// Traversée de tunnel en mode train : position figée, silence, reprise.

import { describe, expect, it } from 'vitest';
import { STATE as STATE_SHAPE, createSessionState } from '../js/state.js';
import { acceptFix, getLocationStatus, recordSignalLossTick, startSession } from '../js/tracking-session.js';
import { FROZEN_FIX_GUARD } from '../js/train-config.js';

const T0 = new Date(2026, 10, 15, 10, 0, 0, 0).getTime();
const KM_PER_DEG_LAT = 111.195;

function startedState() {
    const state = structuredClone({ ...STATE_SHAPE, points: {}, trajets: [], railCorridor: null });
    state.session = createSessionState();
    startSession(state, T0);
    return state;
}

/** Fix à `km` au sud de l'origine, à la seconde `s`. */
const send = (state, s, km, { method = 'geo', speed, accuracy = 10 } = {}) => acceptFix(state, {
    coords: { latitude: 48 - km / KM_PER_DEG_LAT, longitude: 4, accuracy, speed }
}, T0 + s * 1000, { locationMethod: method });

const kmAt = (s, kmh = 300) => s * kmh / 3600;
const lastSpeed = state => state.session.samples.at(-1).v;

function cruise(state, from, to, opts = {}) {
    for (let s = from; s <= to; s++) send(state, s, kmAt(s), opts);
}

describe.each([
    ['GPS du téléphone', { method: 'geo' }, { method: 'geo' }],
    ['WiFi SNCF, vitesse nulle en tunnel', { method: 'sncf', speed: 300 }, { method: 'sncf', speed: 0 }],
    ['WiFi SNCF, dernière vitesse répétée', { method: 'sncf', speed: 300 }, { method: 'sncf', speed: 300 }]
])('tunnel à 300 km/h, position figée : %s', (_, open, inside) => {
    it('ne fait pas chuter la vitesse, signale la perte, reprend aussitôt', () => {
        const state = startedState();
        cruise(state, 0, 30, open);
        for (let s = 31; s <= 90; s++) {
            const jitterKm = (s % 2) * 0.005;
            expect(send(state, s, kmAt(30) + jitterKm, inside)).toEqual({ accepted: false, reason: 'frozen' });
            recordSignalLossTick(state, T0 + s * 1000);
            expect(lastSpeed(state)).toBeCloseTo(300, 0);
        }
        expect(getLocationStatus(state, T0 + 90_000).signal).toBe('lost');

        for (let s = 91; s <= 100; s++) {
            const { accepted, sample } = send(state, s, kmAt(s), open);
            expect(accepted).toBe(true);
            expect(sample.v).toBeCloseTo(300, 0);
            expect(sample.speedReliable).toBe(true);
        }
        expect(getLocationStatus(state, T0 + 100_000).signal).not.toBe('lost');
    });
});

describe('reprise après un silence', () => {
    it('adopte sans rampe une vitesse différente de celle d’entrée', () => {
        const state = startedState();
        cruise(state, 0, 30);
        for (let s = 91; s <= 100; s++) send(state, s, kmAt(30) + kmAt(s - 30, 160));
        expect(lastSpeed(state)).toBeCloseTo(160, 0);
    });

    it('au lancement en pleine vitesse, n’accélère pas depuis zéro', () => {
        const state = startedState();
        cruise(state, 0, 2);
        expect(lastSpeed(state)).toBeCloseTo(300, 0);
    });

    it('un fix cellulaire imprécis en tunnel ne donne pas de vitesse', () => {
        const state = startedState();
        cruise(state, 0, 30);
        const { accepted, sample } = send(state, 65, kmAt(65) + 1.5, { accuracy: 2000 });
        expect(accepted).toBe(true);
        expect(sample.speedReliable).toBe(false);
        expect(sample.v).toBeCloseTo(300, 0);
        cruise(state, 70, 75);
        expect(lastSpeed(state)).toBeCloseTo(300, 0);
    });

    it('un fix rejeté pour imprécision n’entretient pas le signal', () => {
        const state = startedState();
        cruise(state, 0, 30);
        for (let s = 31; s <= 50; s++) expect(send(state, s, kmAt(s), { accuracy: 2000 }).reason).toBe('accuracy');
        expect(getLocationStatus(state, T0 + 50_000).signal).toBe('lost');
    });
});

describe('arrêts réels', () => {
    it.each([0.5, 0.8, 1.1])('suit un freinage à %s m/s² jusqu’à l’arrêt', decel => {
        const state = startedState();
        cruise(state, 0, 30);
        const v0 = 300 / 3.6;
        const stopS = v0 / decel;
        for (let s = 31; s <= 30 + stopS + 160; s++) {
            const t = Math.min(s - 30, stopS);
            const result = send(state, s, kmAt(30) + (v0 * t - decel * t * t / 2) / 1000);
            expect(result.accepted).toBe(true);
        }
        expect(lastSpeed(state)).toBe(0);
    });

    it('distingue un arrêt en gare d’une position figée malgré le bruit GPS', () => {
        // Générateur déterministe : le test doit être reproductible.
        let seed = 7;
        const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
        for (let run = 0; run < 40; run++) {
            const state = startedState();
            let v = 60;
            let km = 0;
            let rejectedRun = 0;
            for (let s = 0; s < 160; s++) {
                if (s > 30) v = Math.max(0, v - 0.8);
                km += v / 1000;
                const { accepted } = send(state, s, km + (random() - 0.5) * 0.06, { accuracy: 25 });
                rejectedRun = accepted ? 0 : rejectedRun + 1;
                expect(rejectedRun).toBeLessThan(10);
            }
        }
    });

    it('ne rejette pas indéfiniment une position immobile', () => {
        const state = startedState();
        cruise(state, 0, 30);
        const after = 30 + FROZEN_FIX_GUARD.maxMs / 1000 + 1;
        expect(send(state, after, kmAt(30)).accepted).toBe(true);
        expect(lastSpeed(state)).toBe(0);
    });
});
