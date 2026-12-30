// js/tick-worker.js
// Horloge hors de la page (voir background-ticker.js) : reçoit sa cadence, puis
// émet un message par battement jusqu'à sa terminaison.
self.onmessage = ({ data }) => {
    setInterval(() => self.postMessage(null), data.intervalMs);
};
