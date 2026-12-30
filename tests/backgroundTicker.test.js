import { describe, expect, it, vi } from 'vitest';
import { startBackgroundTicker } from '../js/background-ticker.js';

function setup({ WorkerClass } = {}) {
    const listeners = new Set();
    const win = { setInterval: vi.fn(() => 7), clearInterval: vi.fn(), Worker: WorkerClass };
    const doc = {
        visibilityState: 'visible',
        addEventListener: (_, fn) => listeners.add(fn),
        removeEventListener: (_, fn) => listeners.delete(fn)
    };
    const onTick = vi.fn();
    const ticker = startBackgroundTicker(onTick, 1000, { win, doc });
    return { win, doc, onTick, ticker, listeners, changeVisibility: state => { doc.visibilityState = state; listeners.forEach(fn => fn()); } };
}

function fakeWorkerClass() {
    return class FakeWorker {
        static last = null;
        constructor() { FakeWorker.last = this; this.postMessage = vi.fn(); this.terminate = vi.fn(); }
    };
}

describe('startBackgroundTicker', () => {
    it('garde le minuteur de la page tant que le Worker est muet', () => {
        const { win } = setup({ WorkerClass: fakeWorkerClass() });
        expect(win.setInterval).toHaveBeenCalledWith(expect.any(Function), 1000);
        expect(win.clearInterval).not.toHaveBeenCalled();
    });

    it('passe au Worker dès son premier battement, sans double cadence', () => {
        const WorkerClass = fakeWorkerClass();
        const { win, onTick } = setup({ WorkerClass });
        expect(WorkerClass.last.postMessage).toHaveBeenCalledWith({ intervalMs: 1000 });
        WorkerClass.last.onmessage();
        WorkerClass.last.onmessage();
        expect(win.clearInterval).toHaveBeenCalledTimes(1);
        expect(onTick).toHaveBeenCalledTimes(2);
    });

    it('fonctionne sans Worker ou si sa création échoue', () => {
        expect(setup().win.setInterval).toHaveBeenCalledTimes(1);
        const refused = setup({ WorkerClass: class { constructor() { throw new Error('refusé'); } } });
        expect(refused.win.clearInterval).not.toHaveBeenCalled();
    });

    it('actualise au retour au premier plan, pas au masquage', () => {
        const { onTick, changeVisibility } = setup();
        changeVisibility('hidden');
        expect(onTick).not.toHaveBeenCalled();
        changeVisibility('visible');
        expect(onTick).toHaveBeenCalledTimes(1);
    });

    it('ne bat plus après l\'arrêt, même pour un message déjà émis', () => {
        const WorkerClass = fakeWorkerClass();
        const { win, onTick, ticker, listeners } = setup({ WorkerClass });
        ticker.stop();
        WorkerClass.last.onmessage();
        expect(onTick).not.toHaveBeenCalled();
        expect(win.clearInterval).toHaveBeenCalledWith(7);
        expect(WorkerClass.last.terminate).toHaveBeenCalled();
        expect(listeners.size).toBe(0);
    });
});
