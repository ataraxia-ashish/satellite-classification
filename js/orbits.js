/* ==========================================================================
   Orbit Line & Reference Rings Renderer
   - Propagates selected satellite across one full orbital period via SGP4
   - Draws faint LEO (2,000 km), MEO (20,200 km), GEO (35,786 km) rings
   ========================================================================== */

window.SAT = window.SAT || {};

window.SAT.orbits = (function () {
  "use strict";

  const cfg = window.SAT.config;

  let sceneRef = null;
  let orbitLine = null;
  let referenceGroup = null;

  function createReferenceRing(altKm, colorHex, opacity) {
    const r = (cfg.EARTH_RADIUS_KM + altKm) * cfg.SCALE;
    const segments = 160;
    const pts = [];
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      pts.push(new THREE.Vector3(r * Math.cos(a), 0, r * Math.sin(a)));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: opacity
    });
    return new THREE.LineLoop(geo, mat);
  }

  function init(scene) {
    sceneRef = scene;

    // Optional reference rings (LEO limit 2,000 km, MEO ~20,200 km, GEO 35,786 km)
    referenceGroup = new THREE.Group();
    referenceGroup.add(createReferenceRing(2000, 0x38bdf8, 0.25));   // LEO limit
    referenceGroup.add(createReferenceRing(20200, 0x4ade80, 0.22));  // MEO GNSS
    referenceGroup.add(createReferenceRing(35786, 0xffe047, 0.28));  // GEO belt
    referenceGroup.visible = false;
    sceneRef.add(referenceGroup);
  }

  function setReferenceRingsVisible(visible) {
    if (referenceGroup) {
      referenceGroup.visible = Boolean(visible);
    }
  }

  function clearOrbit() {
    if (orbitLine && sceneRef) {
      sceneRef.remove(orbitLine);
      orbitLine.geometry.dispose();
      orbitLine.material.dispose();
      orbitLine = null;
    }
  }

  /**
   * Draw full orbit for selected satellite by propagating one full period
   * starting from simDate. Uses more points for eccentric HEO orbits.
   */
  function showOrbit(sat, simDate) {
    clearOrbit();
    if (!sat || !sat.satrec || !sceneRef) return;

    const periodSec = Math.max(60, sat.periodMin * 60);
    const numPoints = sat.orbitClass === "HEO" || sat.eccentricity >= 0.2 ? 360 : 180;
    const points = [];
    const baseMs = simDate.getTime();

    for (let i = 0; i <= numPoints; i++) {
      const tMs = baseMs + (i / numPoints) * periodSec * 1000;
      const prop = satellite.propagate(sat.satrec, new Date(tMs));
      if (!prop || !prop.position || isNaN(prop.position.x)) continue;

      points.push(
        new THREE.Vector3(
          prop.position.x * cfg.SCALE,
          prop.position.z * cfg.SCALE,
          -prop.position.y * cfg.SCALE
        )
      );
    }

    if (points.length < 2) return;

    const geo = new THREE.BufferGeometry().setFromPoints(points);
    const mat = new THREE.LineBasicMaterial({
      color: cfg.COLORS.ORBIT,
      transparent: true,
      opacity: 0.92
    });
    orbitLine = new THREE.Line(geo, mat);
    sceneRef.add(orbitLine);
  }

  return {
    init: init,
    showOrbit: showOrbit,
    clearOrbit: clearOrbit,
    setReferenceRingsVisible: setReferenceRingsVisible
  };
})();
