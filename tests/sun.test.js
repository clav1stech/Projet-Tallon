import { describe, it, expect } from 'vitest';
import { sunElevationDeg } from '../js/sun.js';
import { CAR_NIGHT_CONFIG } from '../js/car-config.js';

const { referencePosition: { lat, lon }, sunElevationDeg: threshold } = CAR_NIGHT_CONFIG;
const night = iso => sunElevationDeg(Date.parse(iso), lat, lon) < threshold;

describe('crépuscule civil sur le trajet', () => {
    it('bascule en hiver vers 17 h 40, heure de Paris', () => {
        expect(night('2026-12-27T17:25:00+01:00')).toBe(false);
        expect(night('2026-12-27T17:55:00+01:00')).toBe(true);
    });

    it('bascule en été vers 22 h 10, heure de Paris', () => {
        expect(night('2026-06-21T21:55:00+02:00')).toBe(false);
        expect(night('2026-06-21T22:30:00+02:00')).toBe(true);
    });

    it('reste de nuit jusqu’à l’aube civile', () => {
        expect(night('2026-12-27T07:15:00+01:00')).toBe(true);
        expect(night('2026-12-27T08:00:00+01:00')).toBe(false);
    });
});
