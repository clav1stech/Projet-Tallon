// js/tracking-session.js
// Session de tracking du mode train, sans DOM : acquisition des fixes,
// accrochage au trajet appliqué, rejeu, et vues de données pour l'affichage.
//
// Deux étages volontairement séparés :
//   acceptFix()      fix brut → échantillon. Ne dépend QUE des acquisitions
//                    passées (précision, anti-téléportation, vitesse) : aucune
//                    reconfiguration du trajet ne l'affecte.
//   advanceOnRoute() échantillon × trajet appliqué → résultats dérivés
//                    (segment, franchissements, retard). Déterministe : rejouer
//                    les mêmes échantillons sur le même trajet redonne le même
//                    état, ce qui fonde replaySession().
//
// Toutes les fonctions reçoivent l'état (forme de STATE, js/state.js) en
// paramètre : testables sans singleton ni navigateur.

import { createSessionState } from './state.js';
import { haversineDistance } from './geo.js';
import {
    computeCurrentDelay,
    computeSegmentIndexAndDistance,
    computeSegmentRatio,
    findNearestSegmentIndex,
    getSegmentLength,
    projectPositionOnRouteSegment
} from './functions.js';
import {
    MAX_ACCEPTABLE_ACCURACY_M, evaluateTeleport, filterSpeedSpike, isFrozenFix, medianStepSpeed,
    netSpeedKmh, noiseFloorKmh, shouldAcceptAccuracy
} from './tracking.js';
import { estimateTunnelProgress } from './tunnel-progress.js';
import { alignDelayForDisplay } from './utils.js';
import {
    ARRIVAL_SNAP_KM,
    FROZEN_FIX_GUARD,
    MAX_TRAIN_SPEED_KMH,
    POSITION_WINDOW_SIZE,
    ROUTE_JUMP_GUARD,
    SESSION_MAX_SAMPLES,
    SIGNAL_LOSS_MAX_MS,
    SIGNAL_LOSS_MIN_MS,
    SNCF_POSITION_LAG_MS,
    SPEED_RESYNC,
    TRAIN_TUNNEL
} from './train-config.js';

// ───────────────────────── Cycle de vie ─────────────────────────

/** Remet à zéro les seuls résultats dérivés ; les acquisitions sont intactes. */
export function resetDerivedTracking(state) {
    state.lastSegmentIndex = null;
    state.lastRouteFix = null;
    state.routeJumpBudgetKm = 0;
    state.passageTimes = {};
    state.passedPoints = {};
    state.passedPointMarkers = [];
    state.currentDelay = 0;
    state.trackingSnapshot = null;
}

/** Installe un plan de trajet (trip-config.js) comme trajet suivi. */
export function installTripPlan(state, plan) {
    state.tripPlan = plan;
    state.planRevision = (state.planRevision || 0) + 1;
    state.currentRoute = plan.route;
    state.direction = plan.direction;
    state.selectedPatternId = plan.patternId;
    state.departureTime = plan.config?.departureTime || '';
    state.departureTimestamp = plan.departureTimestamp;
    state.globalDeltaSeconds = plan.config?.globalDeltaSeconds || 0;
}

export function clearTripPlan(state) {
    state.tripPlan = null;
    state.planRevision = (state.planRevision || 0) + 1;
    state.currentRoute = [];
    state.selectedPatternId = '';
    state.departureTime = '';
    state.departureTimestamp = null;
    state.globalDeltaSeconds = 0;
}

export function startSession(state, nowTs = Date.now()) {
    state.session = createSessionState();
    state.session.active = true;
    state.session.startedAt = nowTs;
    resetDerivedTracking(state);
}

export function endSession(state) {
    state.session = createSessionState();
    resetDerivedTracking(state);
}

function pushSample(session, sample) {
    session.samples.push(sample);
    if (session.samples.length > SESSION_MAX_SAMPLES) session.samples.shift();
}

/**
 * Avance une position projetée de `leadKm` le long du trajet, en franchissant
 * au besoin les points suivants ; bornée au terminus.
 */
function advanceAlongRoute(route, segmentIndex, distanceFromSegmentStart, distanceToNextPointKm, leadKm) {
    let idx = segmentIndex;
    let fromStart = distanceFromSegmentStart;
    let toNext = distanceToNextPointKm;
    let remaining = leadKm;
    while (remaining > toNext && idx < route.length - 2) {
        remaining -= toNext;
        idx += 1;
        fromStart = 0;
        toNext = getSegmentLength(route[idx], route[idx + 1]) || 0;
    }
    const step = Math.min(remaining, toNext);
    return { segmentIndex: idx, distanceFromSegmentStart: fromStart + step, distanceToNextPointKm: toNext - step };
}

function lastSampleSpeed(session) {
    const last = session.samples[session.samples.length - 1];
    return last ? last.v : null;
}

// ───────────────────────── Acquisition ─────────────────────────

/**
 * Filtre un fix (format navigator.geolocation) et l'ajoute à l'historique.
 * Chaîne : précision → position figée → anti-téléportation (avec ré-ancrage) →
 * vitesse médiane → plancher de bruit → anti-pic → clamp. Un fix rejeté
 * n'entretient pas le signal : un tunnel finit en perte de signal.
 *
 * @param {object} opts
 * @param {string}   opts.locationMethod - source active ('geo' | 'sncf')
 * @param {number}   [opts.speedDivisor] - positions accélérées ×N (fakeGeoSim)
 * @returns {{accepted:false, reason:'inactive'|'invalid'|'accuracy'|'frozen'|'teleport', accuracyMeters?:number}
 *         | {accepted:true, sample:object}}
 */
export function acceptFix(state, position, nowTs = Date.now(), opts = {}) {
    const session = state.session;
    if (!session.active) return { accepted: false, reason: 'inactive' };

    const lat = position?.coords?.latitude;
    const lon = position?.coords?.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { accepted: false, reason: 'invalid' };
    // (0, 0) : position par défaut d'un récepteur sans fix, jamais un train.
    if (lat === 0 && lon === 0) return { accepted: false, reason: 'invalid' };

    const accuracyMeters = Number(position.coords.accuracy);

    // Rebonds imprécis (positionnement cellulaire post-tunnel) rejetés, sauf
    // en mode dégradé (disette de fix prolongée).
    if (!shouldAcceptAccuracy(accuracyMeters, session.lastAcceptedFixMs || 0, nowTs)) {
        return { accepted: false, reason: 'accuracy', accuracyMeters };
    }

    // Vitesse de référence seulement une fois établie, et jamais la vitesse
    // lissée : en retard au freinage, elle ferait passer un train arrêté en
    // gare pour une position figée.
    const prevSpeed = lastSampleSpeed(session);
    const anchor = session.lastPositions[session.lastPositions.length - 1] ?? null;
    if (session.speedResyncFixes === 0 && isFrozenFix(anchor, netSpeedKmh(session.lastPositions), lat, lon, nowTs, FROZEN_FIX_GUARD)) {
        return { accepted: false, reason: 'frozen' };
    }

    // Positions physiquement impossibles ignorées ; si elles persistent (app
    // suspendue par iOS puis réveillée ailleurs), le suivi est ré-ancré.
    const verdict = evaluateTeleport(session.lastTrustedPosition, lat, lon, nowTs, session.teleportRejections || 0);
    session.teleportRejections = verdict.rejections;
    if (!verdict.accept) {
        session.gpsRecoveryMode = true;
        return { accepted: false, reason: 'teleport' };
    }
    session.gpsRecoveryMode = false;
    session.lastTrustedPosition = { lat, lon, ts: nowTs };
    session.lastAcceptedFixMs = nowTs;
    session.lastGpsUpdateMs = nowTs;

    // Un fix imprécis (mode dégradé) situe le train mais ne mesure pas sa vitesse.
    const measuresSpeed = !(accuracyMeters > MAX_ACCEPTABLE_ACCURACY_M);
    if (verdict.reseeded) {
        session.lastPositions = [];
        session.speedResyncFixes = SPEED_RESYNC.fixes;
    } else if (measuresSpeed && anchor && nowTs - anchor.ts > SPEED_RESYNC.gapMs) {
        // La dernière position d'avant le silence est conservée : la première
        // vitesse de reprise est la moyenne sur la zone sans signal.
        session.lastPositions = [anchor];
        session.speedResyncFixes = SPEED_RESYNC.fixes;
    }
    if (measuresSpeed) {
        session.lastPositions.push({ lat, lon, ts: nowTs });
        if (session.lastPositions.length > POSITION_WINDOW_SIZE) session.lastPositions.shift();
    }

    // Vitesse fournie par le train (WiFi SNCF) : une valeur absente n'est pas
    // une vitesse nulle.
    const rawSpeed = position.coords.speed;
    const reportedSpeed = Number(rawSpeed);
    const hasDirectSpeed = opts.locationMethod === 'sncf' && rawSpeed != null && rawSpeed !== '' &&
        Number.isFinite(reportedSpeed) && reportedSpeed >= 0;

    const hasStepSpeed = !hasDirectSpeed && measuresSpeed && session.lastPositions.length >= 2;

    // Sans mesure, la dernière vitesse connue est reportée, non fiable.
    let speed = hasDirectSpeed ? reportedSpeed : (prevSpeed ?? 0);
    if (hasStepSpeed) {
        speed = medianStepSpeed(session.lastPositions);
        // À l'arrêt en gare, le jitter GPS produit une vitesse fantôme
        // (±30 m sur 10 s ≈ 11 km/h) : sous le plancher, vitesse nulle.
        const first = session.lastPositions[0];
        const last = session.lastPositions[session.lastPositions.length - 1];
        if (speed < noiseFloorKmh(accuracyMeters, (last.ts - first.ts) / 1000)) speed = 0;
    }

    const divisor = Number(opts.speedDivisor) || 1;
    if (divisor !== 1 && (hasDirectSpeed || hasStepSpeed)) speed = speed / divisor;

    if (session.speedResyncFixes > 0) {
        if (hasDirectSpeed || hasStepSpeed) session.speedResyncFixes -= 1;
    } else {
        speed = filterSpeedSpike(prevSpeed ?? speed, speed);
    }
    speed = Math.max(0, Math.min(MAX_TRAIN_SPEED_KMH, speed));

    const sample = {
        ts: nowTs,
        v: speed,
        reliable: true,
        lat,
        lon,
        accuracyM: Number.isFinite(accuracyMeters) && accuracyMeters > 0 ? accuracyMeters : null,
        speedReliable: hasDirectSpeed || (opts.locationMethod === 'geo' && hasStepSpeed),
        reseeded: verdict.reseeded,
        // Avance le long du trajet compensant le retard de la position WiFi
        // SNCF ; portée par l'échantillon pour un rejeu à l'identique.
        leadKm: opts.locationMethod === 'sncf' ? speed * SNCF_POSITION_LAG_MS / 3_600_000 : 0,
        routeKm: null
    };
    pushSample(session, sample);
    return { accepted: true, sample };
}

/**
 * À appeler à chaque tick : sans fix depuis SIGNAL_LOSS_MIN_MS, prolonge
 * l'historique d'un échantillon non fiable (dernière vitesse connue).
 * @returns {boolean} true si un échantillon de perte a été ajouté
 */
export function recordSignalLossTick(state, nowTs = Date.now()) {
    const session = state.session;
    if (!session.active || !(session.lastGpsUpdateMs > 0)) return false;
    const silence = nowTs - session.lastGpsUpdateMs;
    if (silence <= SIGNAL_LOSS_MIN_MS || silence >= SIGNAL_LOSS_MAX_MS) return false;
    pushSample(session, { ts: nowTs, v: lastSampleSpeed(session) ?? 0, reliable: false });
    return true;
}

// ───────────────────────── Accrochage au trajet ─────────────────────────

/**
 * Budget de distance le long du trajet depuis la dernière position retenue,
 * augmenté de l'intervalle écoulé jusqu'à `sample`. Sans dernière position,
 * aucune borne (premier accrochage).
 */
function routeJumpBudgetKm(state, sample) {
    const last = state.lastRouteFix;
    if (!last) return Infinity;
    const dtMs = Math.max(0, sample.ts - last.ts);
    const measured = sample.speedReliable && Number.isFinite(sample.v) && Number.isFinite(last.v)
        ? Math.max(sample.v, last.v) * ROUTE_JUMP_GUARD.speedRatio + ROUTE_JUMP_GUARD.speedMarginKmh
        : MAX_TRAIN_SPEED_KMH;
    const rateKmh = dtMs > ROUTE_JUMP_GUARD.gapMs ? MAX_TRAIN_SPEED_KMH : Math.min(measured, MAX_TRAIN_SPEED_KMH);
    return state.routeJumpBudgetKm + rateKmh * dtMs / 3_600_000;
}

/**
 * Applique un échantillon de position au trajet appliqué et met à jour les
 * résultats dérivés. Les instants utilisés sont ceux de l'échantillon, jamais
 * l'horloge : la fonction donne le même résultat en direct et au rejeu.
 *
 * @param {object} [opts] - { onPassage(point, delayMs) } : notification des
 *   franchissements (journalisation en direct, omise au rejeu)
 * @returns {object|null} snapshot affichable, ou null si la position est hors
 *   du trajet (l'état dérivé précédent est alors conservé)
 */
export function advanceOnRoute(state, sample, opts = {}) {
    const route = state.currentRoute;
    const plan = state.tripPlan;
    if (!plan || !route || route.length < 2 || state.departureTimestamp == null) return null;

    const { lat, lon, ts } = sample;
    sample.routeKm = null;

    // Premier fix ou ré-ancrage : recherche par projection sur tout le trajet
    // (le voyageur peut démarrer le suivi en cours de route ; l'app a pu être
    // suspendue). Un ré-ancrage ne lève ni le garde-fou unidirectionnel ni la
    // borne de saut : une position aberrante persistante (routeur WiFi en
    // tunnel) ne doit franchir aucun point.
    const previousIndex = state.lastSegmentIndex;
    const searchFrom = previousIndex === null || sample.reseeded
        ? findNearestSegmentIndex(route, lat, lon)
        : previousIndex;

    let { segmentIndex, distanceFromSegmentStart, distanceToNextPointKm } = computeSegmentIndexAndDistance(
        route, lat, lon, searchFrom, sample.accuracyM, state.direction
    );
    if (segmentIndex === null || segmentIndex < 0) return null;

    // Garde-fou unidirectionnel : l'index de segment ne recule jamais. Les
    // distances sont reprojetées sur le segment retenu, sinon le retard
    // utiliserait une distance mesurée sur un autre segment.
    if (previousIndex !== null && segmentIndex < previousIndex) {
        segmentIndex = previousIndex;
        const projection = projectPositionOnRouteSegment(route, segmentIndex, lat, lon);
        distanceFromSegmentStart = projection.distanceFromSegmentStart;
        distanceToNextPointKm = projection.distanceToNextPointKm;
    }

    // Position réelle estimée à l'instant de l'échantillon : la position
    // mesurée avancée de la distance parcourue pendant le retard de la source.
    if (sample.leadKm > 0) {
        ({ segmentIndex, distanceFromSegmentStart, distanceToNextPointKm } = advanceAlongRoute(
            route, segmentIndex, distanceFromSegmentStart, distanceToNextPointKm, sample.leadKm
        ));
    }

    // Saut le long du trajet hors de portée du train depuis la dernière
    // position retenue : hors trajet, l'état dérivé est conservé. Le budget
    // croît avec le temps, une vraie avance finit donc toujours par passer.
    const routeKm = plan.cumKm[segmentIndex] + distanceFromSegmentStart;
    const budgetKm = routeJumpBudgetKm(state, sample);
    const lastRouteKm = state.lastRouteFix ? state.lastRouteFix.routeKm : routeKm;
    if (routeKm - lastRouteKm > budgetKm + ROUTE_JUMP_GUARD.toleranceKm) {
        if (state.lastRouteFix) {
            state.routeJumpBudgetKm = budgetKm;
            state.lastRouteFix = { ...state.lastRouteFix, ts: sample.ts };
        }
        return null;
    }
    state.lastRouteFix = { ts: sample.ts, routeKm: Math.max(routeKm, lastRouteKm), v: sample.v };
    state.routeJumpBudgetKm = 0;
    if (state.lastSegmentIndex === null) state.lastSegmentIndex = searchFrom;

    const theoreticalTs = (idx) => state.departureTimestamp + plan.offsetsSeconds[idx] * 1000;
    const recordPassage = (idx, withMarker) => {
        const point = route[idx];
        if (!point || Object.prototype.hasOwnProperty.call(state.passageTimes, point.id)) return;
        state.passageTimes[point.id] = ts;
        state.passedPoints[point.id] = ts - theoreticalTs(idx);
        if (withMarker) state.passedPointMarkers.push({ pointId: point.id, name: point.name, ts });
        if (opts.onPassage) opts.onPassage(point, state.passedPoints[point.id]);
    };

    for (let i = state.lastSegmentIndex + 1; i <= segmentIndex; i++) recordPassage(i, true);
    if (segmentIndex > state.lastSegmentIndex) state.lastSegmentIndex = segmentIndex;

    let currentDelayMs = computeCurrentDelay(route, segmentIndex, distanceFromSegmentStart, state.departureTimestamp, ts);

    // Arrivée : sur le dernier segment et tout près du terminus, celui-ci
    // devient le point actif.
    const lastRouteIdx = route.length - 1;
    let displayIdx = segmentIndex;
    if (segmentIndex === lastRouteIdx - 1 && distanceToNextPointKm < ARRIVAL_SNAP_KM) {
        displayIdx = lastRouteIdx;
        recordPassage(lastRouteIdx, false);
    }

    // Gel du retard à l'arrivée : une fois le terminus franchi, le retard est
    // celui constaté au passage — sinon il croîtrait tant que le train reste à quai.
    const terminus = route[lastRouteIdx];
    if (terminus && state.passedPoints[terminus.id] != null) {
        currentDelayMs = state.passedPoints[terminus.id];
    }
    state.currentDelay = currentDelayMs;

    const anchor = route[displayIdx];
    sample.routeKm = routeKm;

    state.trackingSnapshot = {
        ts,
        lat,
        lon,
        accuracyM: sample.accuracyM,
        segmentIndex,
        displayIdx,
        progress: { distanceFromSegmentStart, distanceToNextPointKm },
        routeKm: sample.routeKm,
        lastPointDistanceKm: anchor && typeof anchor.lat === 'number'
            ? haversineDistance(anchor.lat, anchor.lon, lat, lon)
            : 0,
        speedKmh: sample.v,
        speedReliable: sample.speedReliable,
        currentDelayMs
    };
    return state.trackingSnapshot;
}

/**
 * Point d'entrée d'un fix en direct : acquisition puis accrochage.
 * @returns {{accepted:boolean, reason?:string, sample?:object, snapshot?:object|null}}
 *   `snapshot: null` avec `accepted: true` = position hors du trajet prévu
 */
export function ingestFix(state, position, nowTs = Date.now(), opts = {}) {
    const result = acceptFix(state, position, nowTs, opts);
    if (!result.accepted) return result;
    return { ...result, snapshot: advanceOnRoute(state, result.sample, opts) };
}

/**
 * Recalcule tous les résultats dérivés à partir de l'historique brut et du
 * trajet actuellement installé. C'est la stratégie de resynchronisation après
 * une reconfiguration : franchissements, écarts et position sont réévalués
 * contre le nouveau plan avec les instants réellement observés, sans qu'un
 * seul échantillon ni l'état des garde-fous d'acquisition ne soit touché.
 */
export function replaySession(state) {
    resetDerivedTracking(state);
    for (const sample of state.session.samples) {
        if (Number.isFinite(sample.lat)) advanceOnRoute(state, sample);
    }
    return state.trackingSnapshot;
}

// ───────────────────────── Vues de données ─────────────────────────

/**
 * État de la localisation.
 * `signal` : 'idle' (pas de session) | 'waiting' (aucun fix reçu) | 'lost'
 * | 'recovering' (positions incohérentes en cours de rejet) | 'off-route'
 * | 'ok'.
 */
export function getLocationStatus(state, nowTs = Date.now()) {
    const session = state.session;
    const base = { source: state.locationMethod, signal: 'idle', lastFixTs: null, ageMs: null, accuracyM: null };
    if (!session.active) return base;
    if (!(session.lastGpsUpdateMs > 0)) return { ...base, signal: 'waiting' };

    const ageMs = nowTs - session.lastGpsUpdateMs;
    let lastFix = null;
    for (let i = session.samples.length - 1; i >= 0 && !lastFix; i--) {
        if (Number.isFinite(session.samples[i].lat)) lastFix = session.samples[i];
    }
    let signal = 'ok';
    if (ageMs > SIGNAL_LOSS_MIN_MS) signal = 'lost';
    else if (session.gpsRecoveryMode) signal = 'recovering';
    else if (lastFix && lastFix.routeKm == null) signal = 'off-route';
    return { source: state.locationMethod, signal, lastFixTs: session.lastGpsUpdateMs, ageMs, accuracyM: lastFix?.accuracyM ?? null };
}

/**
 * Franchissements constatés, dans l'ordre du trajet appliqué, avec leur écart
 * historique à l'horaire.
 */
export function getPassageLog(state) {
    const plan = state.tripPlan;
    if (!plan) return [];
    const log = [];
    plan.route.forEach((point, idx) => {
        if (!Object.prototype.hasOwnProperty.call(state.passageTimes, point.id)) return;
        log.push({
            pointId: point.id,
            name: point.name,
            isStop: !!point.isStop,
            routeIndex: idx,
            km: plan.cumKm[idx],
            ts: state.passageTimes[point.id],
            theoreticalTs: state.departureTimestamp + plan.offsetsSeconds[idx] * 1000,
            delayMs: state.passedPoints[point.id]
        });
    });
    return log;
}

/**
 * Données du graphe de vitesse intégral.
 *  - `samples` : tout l'historique de la session (référence directe, lecture
 *    seule) — `ts`, `v`, `reliable`, `routeKm` (null hors trajet / sans signal) ;
 *  - `planned` : vitesse moyenne prévue par l'horaire sur chaque segment ;
 *  - `stops` : gares desservies, pour graduer l'axe en km ;
 *  - `passages` : écarts constatés aux points franchis.
 */
export function buildSpeedProfile(state) {
    const plan = state.tripPlan;
    const samples = state.session.samples;
    if (!plan) return { samples, planned: [], stops: [], passages: [], totalKm: 0, currentKm: null, maxKmh: 0 };

    const planned = [];
    for (let i = 0; i < plan.route.length - 1; i++) {
        const seconds = plan.offsetsSeconds[i + 1] - plan.offsetsSeconds[i];
        const km = plan.cumKm[i + 1] - plan.cumKm[i];
        planned.push({ fromKm: plan.cumKm[i], toKm: plan.cumKm[i + 1], kmh: seconds > 0 ? km / seconds * 3600 : 0 });
    }
    const stops = [];
    plan.route.forEach((point, idx) => {
        if (point.isStop) stops.push({ id: point.id, name: point.name, km: plan.cumKm[idx] });
    });
    let maxKmh = 0;
    for (const s of samples) if (s.reliable && s.v > maxKmh) maxKmh = s.v;

    return {
        samples,
        planned,
        stops,
        passages: getPassageLog(state),
        totalKm: plan.totalKm,
        currentKm: state.trackingSnapshot?.routeKm ?? null,
        maxKmh
    };
}

/**
 * Progression estimée depuis la dernière mesure, dans un tunnel du trajet.
 * Pure vue de l'état à `nowTs` : rien n'est historisé, aucun point n'est
 * constaté franchi et le retard reste celui de la dernière mesure.
 * @returns {object|null} null si la position mesurée reste la référence
 */
export function estimateTunnelPosition(state, nowTs = Date.now()) {
    const plan = state.tripPlan;
    const snapshot = state.trackingSnapshot;
    if (!plan?.tunnels?.length || !snapshot) return null;

    // Un fix cellulaire accepté en mode dégradé situe trop mal le train pour
    // servir de départ à l'estimation.
    const samples = state.session.samples;
    let from = null;
    for (let i = samples.length - 1; i >= 0 && !from; i--) {
        if (samples[i].routeKm != null && !(samples[i].accuracyM > MAX_ACCEPTABLE_ACCURACY_M)) from = samples[i];
    }
    if (!from || nowTs - from.ts < TRAIN_TUNNEL.afterMs) return null;

    const estimate = estimateTunnelProgress(plan.tunnels, plan.totalKm, from.routeKm, from.v, nowTs - from.ts, TRAIN_TUNNEL);
    if (!estimate || (estimate.phase === 'lost' && snapshot.ts > from.ts)) return null;

    let idx = 0;
    while (idx < plan.route.length - 2 && plan.cumKm[idx + 1] <= estimate.doneKm) idx++;
    return {
        phase: estimate.phase,
        tunnelName: estimate.tunnel.name,
        inExitGrace: estimate.inExitGrace,
        routeKm: estimate.doneKm,
        // Un repère déjà franchi ne redevient jamais le prochain.
        currentIdx: Math.max(idx, snapshot.displayIdx),
        distanceFromSegmentStart: estimate.doneKm - plan.cumKm[idx],
        distanceToNextPointKm: Math.max(0, plan.cumKm[idx + 1] - estimate.doneKm)
    };
}

/**
 * Modèle du cockpit : tout ce que la vue de suivi affiche hors carousel,
 * calculé depuis l'état — aucun horaire n'est à recalculer côté rendu.
 * @returns {object|null} null hors session
 */
export function buildCockpitModel(state, nowTs = Date.now()) {
    const plan = state.tripPlan;
    if (!plan || !state.session.active) return null;

    const snapshot = state.trackingSnapshot;
    const route = plan.route;
    const lastIdx = route.length - 1;
    const location = getLocationStatus(state, nowTs);
    const theoreticalTs = (idx) => plan.departureTimestamp + plan.offsetsSeconds[idx] * 1000;

    const arrived = Object.prototype.hasOwnProperty.call(state.passageTimes, route[lastIdx].id);
    const beforeDeparture = !arrived && nowTs < plan.departureTimestamp;
    const delayMs = snapshot ? state.currentDelay : 0;
    // Même règle que la pilule de retard et les heures projetées : sous les
    // seuils d'affichage, les heures restent théoriques.
    const displayDelayMs = beforeDeparture ? 0 : alignDelayForDisplay(delayMs);

    const estimate = arrived ? null : estimateTunnelPosition(state, nowTs);
    if (estimate?.phase === 'tunnel') location.signal = 'tunnel';
    const currentIdx = estimate ? estimate.currentIdx : snapshot ? snapshot.displayIdx : 0;
    const routeKm = estimate ? estimate.routeKm : snapshot ? snapshot.routeKm : null;
    const segment = estimate ?? snapshot?.progress;

    let nextStop = null;
    for (let i = currentIdx + 1; i <= lastIdx && !nextStop; i++) {
        if (!route[i].isStop) continue;
        const estimatedTs = theoreticalTs(i) + displayDelayMs;
        nextStop = {
            id: route[i].id,
            name: route[i].name,
            routeIndex: i,
            isTerminus: i === lastIdx,
            theoreticalTs: theoreticalTs(i),
            estimatedTs,
            distanceKm: routeKm == null ? null : Math.max(0, plan.cumKm[i] - routeKm),
            remainingSeconds: Math.max(0, Math.round((estimatedTs - nowTs) / 1000))
        };
    }

    // Statistiques mesurées sur la session (et non depuis l'origine : le
    // suivi peut avoir démarré en cours de route).
    let maxKmh = 0;
    let first = null;
    let last = null;
    for (const s of state.session.samples) {
        if (s.reliable && s.v > maxKmh) maxKmh = s.v;
        if (s.routeKm != null) { if (!first) first = s; last = s; }
    }
    const hours = first && last ? (last.ts - first.ts) / 3_600_000 : 0;

    return {
        phase: arrived ? 'arrived' : (beforeDeparture ? 'before-departure' : 'running'),
        speedKmh: snapshot ? snapshot.speedKmh : null,
        speedReliable: !!snapshot && snapshot.speedReliable && location.signal !== 'lost' && location.signal !== 'tunnel',
        delayMs,
        displayDelayMs,
        departure: { theoreticalTs: plan.departureTimestamp },
        arrival: { theoreticalTs: theoreticalTs(lastIdx), estimatedTs: theoreticalTs(lastIdx) + displayDelayMs },
        progress: {
            currentIdx,
            doneKm: routeKm,
            leftKm: routeKm == null ? null : Math.max(0, plan.totalKm - routeKm),
            totalKm: plan.totalKm,
            segmentRatio: segment ? computeSegmentRatio(segment.distanceFromSegmentStart, segment.distanceToNextPointKm) : 0,
            estimated: !!estimate,
            ratio: routeKm == null || plan.totalKm <= 0 ? 0 : Math.max(0, Math.min(1, routeKm / plan.totalKm))
        },
        tunnel: estimate?.phase === 'tunnel' ? { name: estimate.tunnelName, inExitGrace: estimate.inExitGrace } : null,
        nextStop,
        stats: { maxKmh, avgKmh: hours > 0 ? (last.routeKm - first.routeKm) / hours : 0 },
        location
    };
}

/**
 * Points du carousel : l'heure théorique, la prévision et l'observation sont
 * distinctes. Aucun passage n'est inventé avant le premier fix ou lorsqu'un
 * suivi a démarré en cours de route.
 */
export function buildCarouselModel(state, cockpit = buildCockpitModel(state), nowTs = Date.now()) {
    if (!cockpit || !state.tripPlan) return [];
    const { route, offsetsSeconds, cumKm, departureTimestamp } = state.tripPlan;
    const canForecast = !!state.trackingSnapshot && ['ok', 'tunnel'].includes(cockpit.location.signal) && cockpit.phase !== 'before-departure';
    return route.map((point, index) => {
        const theoreticalTs = departureTimestamp + offsetsSeconds[index] * 1000;
        const observedTs = state.passageTimes[point.id] ?? null;
        const estimatedTs = observedTs == null && index > cockpit.progress.currentIdx && canForecast
            ? theoreticalTs + cockpit.displayDelayMs : null;
        return {
            id: point.id, name: point.name, isStop: !!point.isStop, index,
            theoreticalTs, observedTs, estimatedTs,
            delayMs: observedTs == null ? null : state.passedPoints[point.id],
            distanceKm: cockpit.progress.doneKm == null ? null : Math.abs(cumKm[index] - cockpit.progress.doneKm),
            remainingSeconds: estimatedTs == null ? null : Math.max(0, (estimatedTs - nowTs) / 1000)
        };
    });
}
