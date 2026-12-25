import { describe, expect, it, vi } from 'vitest';
import { createScreenWakeLock } from '../js/wake-lock.js';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function setup({ request, bridge } = {}) {
    let onVisibility;
    const doc = { visibilityState: 'visible', addEventListener: (type, listener) => { onVisibility = listener; } };
    const locks = [];
    const nav = {
        wakeLock: {
            request: request || vi.fn(async () => {
                const lock = { released: false, release: vi.fn(async () => { lock.released = true; }) };
                locks.push(lock);
                return lock;
            })
        }
    };
    const win = bridge ? { webkit: { messageHandlers: { tallonScreen: bridge } } } : {};
    const setVisibility = state => { doc.visibilityState = state; onVisibility(); };
    return { screen: createScreenWakeLock({ win, doc, nav }), nav, locks, setVisibility };
}

describe('maintien de l’écran allumé', () => {
    it('suit la session et ne demande qu’un verrou', async () => {
        const { screen, nav, locks } = setup();
        screen.enable();
        screen.enable();
        await flush();
        expect(nav.wakeLock.request).toHaveBeenCalledTimes(1);
        screen.disable();
        expect(locks[0].release).toHaveBeenCalledTimes(1);
    });

    it('reprend le verrou au retour sur la page, seulement pendant une session', async () => {
        const { screen, nav, locks, setVisibility } = setup();
        setVisibility('visible');
        expect(nav.wakeLock.request).not.toHaveBeenCalled();
        screen.enable();
        await flush();
        locks[0].released = true;
        setVisibility('hidden');
        await flush();
        expect(nav.wakeLock.request).toHaveBeenCalledTimes(1);
        setVisibility('visible');
        await flush();
        expect(nav.wakeLock.request).toHaveBeenCalledTimes(2);
        screen.disable();
        setVisibility('visible');
        await flush();
        expect(nav.wakeLock.request).toHaveBeenCalledTimes(2);
    });

    it('rend un verrou obtenu après la clôture', async () => {
        const lock = { released: false, release: vi.fn(async () => {}) };
        let grant;
        const { screen } = setup({ request: () => new Promise(resolve => { grant = resolve; }) });
        screen.enable();
        screen.disable();
        grant(lock);
        await flush();
        expect(lock.release).toHaveBeenCalledTimes(1);
    });

    it('tolère un refus et une API absente', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        const refused = setup({ request: async () => { throw new Error('refus'); } });
        refused.screen.enable();
        await flush();
        refused.screen.disable();
        const absent = setup();
        delete absent.nav.wakeLock;
        absent.screen.enable();
        absent.screen.disable();
        expect(info).toHaveBeenCalledTimes(1);
        info.mockRestore();
    });

    it('passe par le conteneur iOS quand il est présent', async () => {
        const bridge = { postMessage: vi.fn() };
        const { screen, nav } = setup({ bridge });
        screen.enable();
        screen.disable();
        await flush();
        expect(bridge.postMessage.mock.calls.map(([message]) => message.keepAwake)).toEqual([true, false]);
        expect(nav.wakeLock.request).not.toHaveBeenCalled();
    });
});
