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
 * @param {number} options.heroRatio - hauteur relative où se place le repère visé,
 *   sauf si la mise en page la fixe par la variable CSS `--hero-ratio`
 * @param {number} options.animationMs
 */
export function createCarouselView({ carousel, points, recenterButton, heroRatio, animationMs }) {
    let following = true;
    let scrollFrame = null;
    let tween = null;
    // Repère visé au rendu précédent et sa hauteur dans le contenu : celui que
    // le lecteur regarde, donc celui qui doit rester immobile à l'écran.
    let anchor = null;
    let lastPosition = null;
    let lastWidth = 0;
    let lastGeometry = '';

    function cancelScroll() {
        if (scrollFrame) cancelAnimationFrame(scrollFrame);
        scrollFrame = null;
        tween = null;
    }

    /**
     * Défilement vers `top`. Une animation en cours n'est ni coupée ni relancée
     * tant que sa destination ne change pas ; sinon elle repart de sa position.
     */
    function scrollTowards(top) {
        if (tween && Math.abs(tween.to - top) < 1) return;
        cancelScroll();
        tween = { from: carousel.scrollTop, to: top, start: performance.now() };
        const step = now => {
            const t = Math.max(0, Math.min(1, (now - tween.start) / animationMs));
            carousel.scrollTop = tween.from + (tween.to - tween.from) * (1 - (1 - t) ** 3);
            if (t < 1) scrollFrame = requestAnimationFrame(step);
            else cancelScroll();
        };
        scrollFrame = requestAnimationFrame(step);
    }

    /**
     * Les repères changent de taille au passage de l'un à l'autre (nom en grand,
     * jauge d'ouvrage) : le défilement absorbe le déplacement avant toute
     * animation. Pendant une consultation libre, l'ancrage natif du navigateur
     * reprend la main pour ne pas interrompre l'inertie du toucher.
     */
    function holdAnchor(y) {
        if (!following || !anchor?.node.isConnected) return;
        const shift = y(anchor.node) - anchor.y;
        if (!shift) return;
        const before = carousel.scrollTop;
        carousel.scrollTop = before + shift;
        if (tween) {
            const applied = carousel.scrollTop - before;
            tween.from += applied;
            tween.to += applied;
        }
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
        // Rotation ou fenêtre redimensionnée : la vue se recale net. Un simple
        // changement de hauteur laisse l'animation en cours se poursuivre.
        if (carousel.clientWidth !== lastWidth) cancelScroll();
        lastWidth = carousel.clientWidth;
        holdAnchor(y);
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
        const target = to || from || first;
        anchor = { node: target, y: y(target) };
        if (!following) return;
        const ratio = parseFloat(getComputedStyle(carousel).getPropertyValue('--hero-ratio')) || heroRatio;
        const top = Math.max(0, Math.min(carousel.scrollHeight - carousel.clientHeight,
            y(target) - carousel.clientHeight * ratio));
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!reducedMotion && (animate || tween)) { scrollTowards(top); return; }
        cancelScroll();
        carousel.scrollTop = top;
    }

    return {
        layout,
        cancelScroll,
        /** Consultation libre : un tick ordinaire ne reprend jamais la main. */
        pause() {
            following = false;
            carousel.style.overflowAnchor = 'auto';
            recenterButton.hidden = false;
            cancelScroll();
        },
        recenter() {
            following = true;
            carousel.style.overflowAnchor = '';
            recenterButton.hidden = true;
            layout(lastPosition, true);
        },
        /** Nouvelle session : suivi automatique rétabli, sans défilement. */
        reset() {
            cancelScroll();
            anchor = null;
            following = true;
            carousel.style.overflowAnchor = '';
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
