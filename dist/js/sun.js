/* ==========================================================================
   Sun Direction Calculator (Subsolar Point & Equation of Time)
   Computes real subsolar latitude (solar declination) and longitude
   (UTC time + equation of time), aligned to Earth's prime meridian (Greenwich)
   in Three.js world space (ECI Y-up) for any simulated UTC Date.
   ========================================================================== */

window.SAT = window.SAT || {};

window.SAT.sun = (function () {
  "use strict";

  const DEG_TO_RAD = Math.PI / 180;
  const RAD_TO_DEG = 180 / Math.PI;

  // Cache solar declination / equation of time across 60s of simulated time
  // (declination changes < 0.0003 deg/min; avoids trig every frame).
  let cachedAstroMs = NaN;
  let cachedLatDeg = 0;
  let cachedLatRad = 0;
  let cachedEotDeg = 0;
  let cachedEotMin = 0;

  function updateAstroCache(date) {
    const ms = date.getTime();
    if (!isNaN(cachedAstroMs) && Math.abs(ms - cachedAstroMs) < 60000) {
      return;
    }
    cachedAstroMs = ms;

    const jd = ms / 86400000 + 2440587.5;
    const n = jd - 2451545.0;

    let L = (280.460 + 0.9856474 * n) % 360;
    if (L < 0) L += 360;

    let g = (357.528 + 0.9856003 * n) % 360;
    if (g < 0) g += 360;
    const gRad = g * DEG_TO_RAD;

    const lambdaRad = (L + 1.915 * Math.sin(gRad) + 0.020 * Math.sin(2 * gRad)) * DEG_TO_RAD;
    const epsilonRad = (23.439 - 0.0000004 * n) * DEG_TO_RAD;

    const decRad = Math.asin(Math.sin(epsilonRad) * Math.sin(lambdaRad));
    const raRad = Math.atan2(
      Math.cos(epsilonRad) * Math.sin(lambdaRad),
      Math.cos(lambdaRad)
    );
    let raDeg = raRad * RAD_TO_DEG;
    if (raDeg < 0) raDeg += 360;

    let eotDeg = (L - raDeg) % 360;
    if (eotDeg > 180) eotDeg -= 360;
    if (eotDeg < -180) eotDeg += 360;

    cachedLatRad = decRad;
    cachedLatDeg = decRad * RAD_TO_DEG;
    cachedEotDeg = eotDeg;
    cachedEotMin = eotDeg * 4;
  }

  /**
   * Compute subsolar point (latitude = solar declination, longitude = UTC + equation of time).
   * Accepts optional precomputed gmst to avoid redundant gstime calls.
   */
  function getSubsolarPoint(date, precomputedGmst) {
    updateAstroCache(date);

    const utcHours =
      date.getUTCHours() +
      date.getUTCMinutes() / 60 +
      date.getUTCSeconds() / 3600 +
      date.getUTCMilliseconds() / 3600000;
    let lonDeg = (180 - 15 * utcHours - cachedEotDeg) % 360;
    if (lonDeg > 180) lonDeg -= 360;
    if (lonDeg < -180) lonDeg += 360;

    let gmst = precomputedGmst;
    if (typeof gmst !== "number" || isNaN(gmst)) {
      if (typeof satellite !== "undefined" && typeof satellite.gstime === "function") {
        gmst = satellite.gstime(date);
      } else {
        const jd = date.getTime() / 86400000 + 2440587.5;
        const n = jd - 2451545.0;
        let gmstDeg = (280.46061837 + 360.98564736629 * n) % 360;
        if (gmstDeg < 0) gmstDeg += 360;
        gmst = gmstDeg * DEG_TO_RAD;
      }
    }

    return {
      latDeg: cachedLatDeg,
      lonDeg: lonDeg,
      eotMin: cachedEotMin,
      gmst: gmst
    };
  }

  /**
   * Compute Sun unit vector in Three.js world coordinates (ECI Y-up):
   *   Aligned with Earth SphereGeometry (Greenwich lon 0 at local +X) rotated by GMST.
   */
  let lastDirSimMs = NaN;
  let lastDirGmst = NaN;
  let lastWx = 1;
  let lastWy = 0;
  let lastWz = 0;

  function getSunDirection(date, outVec, precomputedGmst) {
    const target = outVec || new THREE.Vector3();
    const ms = date.getTime();
    if (
      !isNaN(lastDirSimMs) &&
      Math.abs(ms - lastDirSimMs) < 1000 &&
      (precomputedGmst === undefined || precomputedGmst === lastDirGmst)
    ) {
      return target.set(lastWx, lastWy, lastWz);
    }

    const sub = getSubsolarPoint(date, precomputedGmst);
    const latRad = cachedLatRad;
    const lonRad = sub.lonDeg * DEG_TO_RAD;
    const cosLat = Math.cos(latRad);

    const lx = cosLat * Math.cos(lonRad);
    const ly = Math.sin(latRad);
    const lz = -cosLat * Math.sin(lonRad);

    const cosG = Math.cos(sub.gmst);
    const sinG = Math.sin(sub.gmst);
    lastWx = lx * cosG + lz * sinG;
    lastWy = ly;
    lastWz = -lx * sinG + lz * cosG;

    const len = Math.sqrt(lastWx * lastWx + lastWy * lastWy + lastWz * lastWz) || 1;
    lastWx /= len;
    lastWy /= len;
    lastWz /= len;
    lastDirSimMs = ms;
    lastDirGmst = sub.gmst;

    return target.set(lastWx, lastWy, lastWz);
  }

  return {
    getSubsolarPoint: getSubsolarPoint,
    getSunDirection: getSunDirection
  };
})();
