// js/carousel-view.js
// Carrousel vertical commun aux cockpits train et voiture : ligne du parcours,
// tête de lecture interpolée entre deux repères, suivi automatique suspendu
// dès que l'utilisateur fait défiler, recentrage à la demande.
//
// Le contenu des repères (horaires du train, distances et ouvrages de la
// voiture) reste rendu par chaque mode : ce module ne connaît que la géométrie.

/**
 * @param {object} options
 * @param {HTMLElement} options.carousel - conteneur défilant
 * @param {HTMLElement} options.points - liste des repères, porte les variables CSS
 *   `--line-top`, `--line-height`, `--cursor-top`, `--past-ratio` et l'élément `.train-cursor`
 * @param {HTMLElement} options.recenterButton
 * @param {number} options.heroRatio - hauteur relative où se place le repère visé
 * @param {number} options.animationMs
 */
export function createCarouselView({ carousel, points, recenterButton, heroRatio, animationMs }) {
    let following = true;
    let scrollFrame = null;
    let lastPosition = null;
    let lastGeometry = '';

    function cancelScroll() {
        if (scrollFrame) cancelAnimationFrame(scrollFrame);
        scrollFrame = null;
    }

    /**
     * @param {{index:number, ratio:number, located:boolean}|null} position -
     *   dernier repère franchi, avancement 0→1 vers le suivant, et présence
     *   d'une position à montrer (sinon la tête de lecture est masquée)
     * @param {boolean} animate - défilement animé vers le repère visé
     */
    function layout(position = lastPosition, animate = false) {
        lastPosition = position;
        if (!position || !carousel.clientHeight) return;
        const all = points.querySelectorAll('.train-point');
        const first = all[0];
        if (!first) return;
        const y = node => node.offsetTop + node.offsetHeight / 2;
        const lineTop = y(first);
        const lineHeight = y(all[all.length - 1]) - lineTop;
        const from = all[position.index];
        const to = all[position.index + 1];
        const cursorTop = from ? y(from) + (to ? (y(to) - y(from)) * position.ratio : 0) : lineTop;
        // La tête ne glisse que si elle avance sur une ligne immobile. Repère
        // franchi, rotation ou nouveau trajet déplacent les repères d'un coup :
        // elle doit rester sur le sien, pas traverser l'écran pour le rejoindre.
        const geometry = `${position.index}|${lineTop}|${lineHeight}`;
        const moved = geometry !== lastGeometry;
        lastGeometry = geometry;
        if (moved) points.setAttribute('data-snap', '');
        points.style.setProperty('--line-top', `${lineTop}px`);
        points.style.setProperty('--line-height', `${lineHeight}px`);
        points.style.setProperty('--cursor-top', `${cursorTop}px`);
        points.style.setProperty('--past-ratio', lineHeight > 0 ? (cursorTop - lineTop) / lineHeight : 0);
        points.querySelector('.train-cursor').hidden = !position.located;
        if (moved) {
            // Les valeurs doivent être appliquées avant de rétablir la transition.
            void points.offsetWidth;
            points.removeAttribute('data-snap');
        }
        if (!following) return;
        const target = to || from || first;
        const top = Math.max(0, y(target) - carousel.clientHeight * heroRatio);
        cancelScroll();
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!animate || reducedMotion) { carousel.scrollTop = top; return; }
        const start = carousel.scrollTop;
        const startTime = performance.now();
        const step = now => {
            const t = Math.min(1, (now - startTime) / animationMs);
            carousel.scrollTop = start + (top - start) * (1 - (1 - t) ** 3);
            scrollFrame = t < 1 ? requestAnimationFrame(step) : null;
        };
        scrollFrame = requestAnimationFrame(step);
    }

    return {
        layout,
        cancelScroll,
        /** Consultation libre : un tick ordinaire ne reprend jamais la main. */
        pause() {
            following = false;
            recenterButton.hidden = false;
            cancelScroll();
        },
        recenter() {
            following = true;
            recenterButton.hidden = true;
            layout(lastPosition, true);
        },
        /** Nouvelle session : suivi automatique rétabli, sans défilement. */
        reset() {
            following = true;
            recenterButton.hidden = true;
        }
    };
}

/**
 * Écouteurs de consultation manuelle (toucher, souris, clavier) et de
 * recentrage d'un carrousel.
 */
export function bindCarouselInteractions(carousel, recenterButton, view) {
    ['wheel', 'touchstart', 'pointerdown'].forEach(type => carousel.addEventListener(type, view.pause, { passive: true }));
    carousel.addEventListener('keydown', event => {
        if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) view.pause();
    });
    recenterButton.addEventListener('click', () => {
        view.recenter();
        carousel.focus({ preventScroll: true });
    });
}
