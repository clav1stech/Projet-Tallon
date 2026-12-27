// js/sun.js
// Hauteur du soleil, calcul pur et hors ligne (formules NOAA, précision de
// l'ordre du dixième de degré : largement suffisante pour dater un crépuscule).

const rad = degrees => degrees * Math.PI / 180;

/**
 * @param {number} timestamp - instant en ms (époque Unix)
 * @returns {number} hauteur géométrique du centre du soleil, en degrés
 */
export function sunElevationDeg(timestamp, lat, lon) {
    const century = (timestamp / 86_400_000 + 2440587.5 - 2451545) / 36525;
    const meanLongitude = (280.46646 + century * (36000.76983 + century * 0.0003032)) % 360;
    const anomaly = rad(357.52911 + century * (35999.05029 - century * 0.0001537));
    const center = Math.sin(anomaly) * (1.914602 - century * 0.004817)
        + Math.sin(2 * anomaly) * (0.019993 - century * 0.000101)
        + Math.sin(3 * anomaly) * 0.000289;
    const node = rad(125.04 - 1934.136 * century);
    const longitude = rad(meanLongitude + center - 0.00569 - 0.00478 * Math.sin(node));
    const obliquity = rad(23.439291 - century * 0.0130042 + 0.00256 * Math.cos(node));
    const declination = Math.asin(Math.sin(obliquity) * Math.sin(longitude));
    const rightAscension = Math.atan2(Math.cos(obliquity) * Math.sin(longitude), Math.cos(longitude));
    const siderealDeg = 280.46061837 + 360.98564736629 * (timestamp / 86_400_000 + 2440587.5 - 2451545);
    const hourAngle = rad(siderealDeg + lon) - rightAscension;
    return Math.asin(
        Math.sin(rad(lat)) * Math.sin(declination)
        + Math.cos(rad(lat)) * Math.cos(declination) * Math.cos(hourAngle)
    ) * 180 / Math.PI;
}
