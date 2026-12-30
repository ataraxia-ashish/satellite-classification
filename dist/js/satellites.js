/* ==========================================================================
   Satellite Manager & SGP4 Propagator
   - Renders all objects in ONE THREE.Points object (constant ~2-3px dot + ~3x halo)
   - Smooth per-object asynchronous blink (1.5s cycle, 40%-100% brightness/glow)
   - Colors by model prediction: red = debris-like, cyan = active-like, grey = no prediction
   - Propagates selected + ISS every frame; others ~once per second (+ curved step)
   ========================================================================== */

window.SAT = window.SAT || {};

window.SAT.satellites = (function () {
  "use strict";

  const cfg = window.SAT.config;

  const BG_SGP4_MAX_COUNT = 220;
  const BG_SGP4_BUDGET_MS = 2.5;

  let sceneRef = null;
  let pointsObj = null;
  let pointsGeo = null;
  let pointsMat = null;
  let highlightRing = null;

  let allSatellites = [];
  let favoriteIndices = [];
  let positionsAttr = null;
  let colorsAttr = null;
  let sizesAttr = null;
  let phasesAttr = null;

  let selectedSat = null;
  let activePredFilter = "ALL"; // "ALL" | "DEBRIS" | "ACTIVE"
  let hideOthers = false;

  let cachedPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  let lastInterpolateSimMs = NaN;
  let bgCursor = 0;

  const isTouchDevice = "ontouchstart" in window || navigator.maxTouchPoints > 0;
  const raycaster = new THREE.Raycaster();
  const pointerNDC = new THREE.Vector2();
  const tmpColor = new THREE.Color();

  // Constant-size dot (~2-3px core) with ~3x soft radial halo + 1.5s per-object blink
  const SAT_VERTEX_SHADER = [
    "attribute float aSize;",
    "attribute vec3 aColor;",
    "attribute float aPhase;",
    "uniform float uPixelRatio;",
    "varying vec3 vColor;",
    "varying float vSize;",
    "varying float vPhase;",
    "void main() {",
    "  vColor = aColor;",
    "  vSize = aSize;",
    "  vPhase = aPhase;",
    "  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);",
    "  if (aSize <= 0.0) {",
    "    gl_PointSize = 0.0;",
    "  } else {",
    "    gl_PointSize = aSize * uPixelRatio;",
    "  }",
    "  gl_Position = projectionMatrix * mvPos;",
    "}"
  ].join("\n");

  const SAT_FRAGMENT_SHADER = [
    "uniform float uTime;",
    "varying vec3 vColor;",
    "varying float vSize;",
    "varying float vPhase;",
    "void main() {",
    "  if (vSize <= 0.0) discard;",
    "  float d = length(gl_PointCoord - vec2(0.5));",
    "  if (d > 0.5) discard;",
    "  // 1.5s cycle: 2*PI / 1.5 = 4.1887902 rad/s, varying 40% to 100%",
    "  float blink = 0.70 + 0.30 * sin(uTime * 4.1887902 + vPhase);",
    "  // Core dot (~1/3 of point diameter = ~2.5-3px) + soft radial halo (~3x dot)",
    "  float core = smoothstep(0.19, 0.07, d);",
    "  float halo = pow(smoothstep(0.50, 0.10, d), 2.1) * 0.62;",
    "  float alpha = clamp((core + halo) * blink, 0.0, 1.0);",
    "  vec3 col = vColor * (0.55 + 0.45 * blink) + vec3(0.18) * core * blink;",
    "  gl_FragColor = vec4(col, alpha);",
    "}"
  ].join("\n");

  function init(scene) {
    sceneRef = scene;

    // Selection highlight ring around active satellite (white)
    const ringGeo = new THREE.RingGeometry(0.32, 0.45, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: cfg.COLORS.SELECTION_RING,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95
    });
    highlightRing = new THREE.Mesh(ringGeo, ringMat);
    highlightRing.visible = false;
    sceneRef.add(highlightRing);
  }

  function updatePixelRatio() {
    cachedPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    if (pointsMat && pointsMat.uniforms && pointsMat.uniforms.uPixelRatio) {
      pointsMat.uniforms.uPixelRatio.value = cachedPixelRatio;
    }
  }

  function buildPointsMesh(satList) {
    if (pointsObj && sceneRef) {
      sceneRef.remove(pointsObj);
      pointsGeo.dispose();
      pointsMat.dispose();
    }

    allSatellites = satList || [];
    favoriteIndices = [];

    const count = allSatellites.length;
    const posArr = new Float32Array(count * 3);
    const colArr = new Float32Array(count * 3);
    const sizeArr = new Float32Array(count);
    const phaseArr = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const sat = allSatellites[i];
      sat.index = i;
      sat.omegaX = 0;
      sat.omegaY = 0;
      sat.omegaZ = 0;
      sat.omegaSpeed = 0;
      if (sat.isFavorite) {
        favoriteIndices.push(i);
      }

      tmpColor.setHex(sat.colorHex);
      colArr[i * 3] = tmpColor.r;
      colArr[i * 3 + 1] = tmpColor.g;
      colArr[i * 3 + 2] = tmpColor.b;

      sizeArr[i] = 9.0;
      phaseArr[i] = Math.random() * Math.PI * 2;
    }

    pointsGeo = new THREE.BufferGeometry();
    positionsAttr = new THREE.BufferAttribute(posArr, 3);
    colorsAttr = new THREE.BufferAttribute(colArr, 3);
    sizesAttr = new THREE.BufferAttribute(sizeArr, 1);
    phasesAttr = new THREE.BufferAttribute(phaseArr, 1);

    pointsGeo.setAttribute("position", positionsAttr);
    pointsGeo.setAttribute("aColor", colorsAttr);
    pointsGeo.setAttribute("aSize", sizesAttr);
    pointsGeo.setAttribute("aPhase", phasesAttr);

    cachedPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    pointsMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: cachedPixelRatio }
      },
      vertexShader: SAT_VERTEX_SHADER,
      fragmentShader: SAT_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false
    });

    pointsObj = new THREE.Points(pointsGeo, pointsMat);
    pointsObj.frustumCulled = false;
    sceneRef.add(pointsObj);

    lastInterpolateSimMs = NaN;
    bgCursor = 0;
    refreshSizes();
  }

  function refreshPredictionColors() {
    if (!colorsAttr) return;
    const arr = colorsAttr.array;
    for (let i = 0; i < allSatellites.length; i++) {
      tmpColor.setHex(allSatellites[i].colorHex);
      const idx3 = i * 3;
      arr[idx3] = tmpColor.r;
      arr[idx3 + 1] = tmpColor.g;
      arr[idx3 + 2] = tmpColor.b;
    }
    colorsAttr.needsUpdate = true;
    refreshSizes();
  }

  // Propagate a single satellite via SGP4 and write to typed arrays.
  // Geodetic lat/lon/alt is only computed when needGeodetic is true (selected sat).
  function propagateOne(sat, simDate, gmst, needGeodetic) {
    try {
      const pv = satellite.propagate(sat.satrec, simDate);
      if (!pv || !pv.position || isNaN(pv.position.x) || isNaN(pv.position.y) || isNaN(pv.position.z)) {
        sat.decayed = true;
        return false;
      }

      const x3 = pv.position.x * cfg.SCALE;
      const y3 = pv.position.z * cfg.SCALE;
      const z3 = -pv.position.y * cfg.SCALE;

      sat.posUnits.x = x3;
      sat.posUnits.y = y3;
      sat.posUnits.z = z3;
      sat.decayed = false;

      if (pv.velocity && !isNaN(pv.velocity.x)) {
        const vx = pv.velocity.x;
        const vy = pv.velocity.y;
        const vz = pv.velocity.z;
        const vx3 = vx * cfg.SCALE;
        const vy3 = vz * cfg.SCALE;
        const vz3 = -vy * cfg.SCALE;

        sat.velUnitsPerSec.x = vx3;
        sat.velUnitsPerSec.y = vy3;
        sat.velUnitsPerSec.z = vz3;

        // Instantaneous angular velocity vector omega = (r x v) / |r|^2
        // used for accurate curved Rodrigues rotation between SGP4 syncs.
        const r2 = x3 * x3 + y3 * y3 + z3 * z3;
        if (r2 > 1e-6) {
          const cx = y3 * vz3 - z3 * vy3;
          const cy = z3 * vx3 - x3 * vz3;
          const cz = x3 * vy3 - y3 * vx3;
          const ox = cx / r2;
          const oy = cy / r2;
          const oz = cz / r2;
          sat.omegaX = ox;
          sat.omegaY = oy;
          sat.omegaZ = oz;
          sat.omegaSpeed = Math.sqrt(ox * ox + oy * oy + oz * oz);
        } else {
          sat.omegaSpeed = 0;
        }

        if (needGeodetic) {
          sat.speedKmS = Math.sqrt(vx * vx + vy * vy + vz * vz);
          sat.speedKmH = sat.speedKmS * 3600;
        }
      }

      if (needGeodetic) {
        const gd = satellite.eciToGeodetic(pv.position, gmst);
        if (gd && !isNaN(gd.latitude) && !isNaN(gd.longitude)) {
          sat.latDeg = satellite.degreesLat(gd.latitude);
          sat.lonDeg = satellite.degreesLong(gd.longitude);
          sat.heightKm = gd.height;
        }
      }

      const idx3 = sat.index * 3;
      positionsAttr.array[idx3] = x3;
      positionsAttr.array[idx3 + 1] = y3;
      positionsAttr.array[idx3 + 2] = z3;
      return true;
    } catch (e) {
      sat.decayed = true;
      return false;
    }
  }

  function computeVisibilityAndSize(sat) {
    if (sat.decayed) {
      sat.visible = false;
      return 0;
    }
    if (hideOthers && selectedSat && sat !== selectedSat) {
      sat.visible = false;
      return 0;
    }
    if (activePredFilter === "DEBRIS" && (sat.isReferenceIss || sat.pred !== 1)) {
      sat.visible = false;
      return 0;
    }
    if (activePredFilter === "ACTIVE" && (sat.isReferenceIss || sat.pred !== 0)) {
      sat.visible = false;
      return 0;
    }
    if (activePredFilter === "UNCLASSIFIED" && !sat.isReferenceIss && (sat.pred === 1 || sat.pred === 0)) {
      sat.visible = false;
      return 0;
    }
    sat.visible = true;
    // Constant CSS pixel point size (~9px total; slightly smaller when >10,000 objects)
    if (sat === selectedSat) return 12.0;
    if (sat.isReferenceIss) return 9.0;
    return allSatellites.length > 10000 ? 5.5 : 9.0;
  }

  function refreshSizes() {
    if (!sizesAttr) return;
    const arr = sizesAttr.array;
    for (let i = 0; i < allSatellites.length; i++) {
      arr[i] = computeVisibilityAndSize(allSatellites[i]);
    }
    sizesAttr.needsUpdate = true;
  }

  function updateHighlightRing(camera) {
    if (!highlightRing) return;
    if (selectedSat && !selectedSat.decayed) {
      highlightRing.visible = true;
      highlightRing.position.set(
        selectedSat.posUnits.x,
        selectedSat.posUnits.y,
        selectedSat.posUnits.z
      );
      if (camera) {
        highlightRing.quaternion.copy(camera.quaternion);
        const dist = camera.position.distanceTo(highlightRing.position);
        const s = THREE.MathUtils.clamp(dist * 0.045, 0.7, 5.5);
        highlightRing.scale.setScalar(s);
      }
    } else {
      highlightRing.visible = false;
    }
  }

  // Immediately propagate only the selected satellite (used on click/search selection
  // so selecting never triggers a full-catalog SGP4 pass).
  function syncSelected(simDate, camera, precomputedGmst) {
    if (!selectedSat || !positionsAttr) {
      updateHighlightRing(camera);
      return;
    }
    const gmst = typeof precomputedGmst === "number" ? precomputedGmst : satellite.gstime(simDate);
    const prevDecayed = selectedSat.decayed;
    propagateOne(selectedSat, simDate, gmst, true);
    positionsAttr.needsUpdate = true;
    if (selectedSat.decayed !== prevDecayed && sizesAttr) {
      sizesAttr.array[selectedSat.index] = computeVisibilityAndSize(selectedSat);
      sizesAttr.needsUpdate = true;
    }
    updateHighlightRing(camera);
  }

  /**
   * Update satellite positions and shader blink uniform every frame.
   * Uses smooth Rodrigues curved rotation between amortized round-robin SGP4 resyncs.
   */
  function update(simDate, realNowMs, forceBgSync, camera, precomputedGmst) {
    if (!pointsObj || allSatellites.length === 0) return;

    // One uniform update per frame for smooth 1.5s blink across all satellites
    if (pointsMat && pointsMat.uniforms) {
      pointsMat.uniforms.uTime.value = realNowMs * 0.001;
    }

    const simMs = simDate.getTime();
    const isFirstSync = isNaN(lastInterpolateSimMs);
    const simDtSec = isFirstSync ? 0 : (simMs - lastInterpolateSimMs) / 1000;
    const timeChanged = isFirstSync || simDtSec !== 0;

    if (forceBgSync || isFirstSync) {
      const gmst = typeof precomputedGmst === "number" ? precomputedGmst : satellite.gstime(simDate);
      lastInterpolateSimMs = simMs;
      bgCursor = 0;

      const sizeArr = sizesAttr.array;
      for (let i = 0; i < allSatellites.length; i++) {
        const sat = allSatellites[i];
        propagateOne(sat, simDate, gmst, sat === selectedSat);
        sizeArr[i] = computeVisibilityAndSize(sat);
      }
      positionsAttr.needsUpdate = true;
      sizesAttr.needsUpdate = true;
    } else if (timeChanged) {
      const gmst = typeof precomputedGmst === "number" ? precomputedGmst : satellite.gstime(simDate);
      lastInterpolateSimMs = simMs;

      const posArr = positionsAttr.array;
      const sizeArr = sizesAttr.array;
      const count = allSatellites.length;
      let sizesDirty = false;

      // 1. Smoothly rotate all non-selected, non-favorite objects along their curved orbit arc
      for (let i = 0; i < count; i++) {
        const sat = allSatellites[i];
        if (sat.decayed || sat.isFavorite || sat === selectedSat) continue;

        const w = sat.omegaSpeed;
        if (w <= 1e-12) continue;

        const theta = w * simDtSec;
        const invW = 1 / w;
        const kx = sat.omegaX * invW;
        const ky = sat.omegaY * invW;
        const kz = sat.omegaZ * invW;

        const px = sat.posUnits.x;
        const py = sat.posUnits.y;
        const pz = sat.posUnits.z;

        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const oneMinusCos = 1 - cosT;
        const kDotP = kx * px + ky * py + kz * pz;

        const cx = ky * pz - kz * py;
        const cy = kz * px - kx * pz;
        const cz = kx * py - ky * px;

        const nx = px * cosT + cx * sinT + kx * kDotP * oneMinusCos;
        const ny = py * cosT + cy * sinT + ky * kDotP * oneMinusCos;
        const nz = pz * cosT + cz * sinT + kz * kDotP * oneMinusCos;

        sat.posUnits.x = nx;
        sat.posUnits.y = ny;
        sat.posUnits.z = nz;

        const idx3 = i * 3;
        posArr[idx3] = nx;
        posArr[idx3 + 1] = ny;
        posArr[idx3 + 2] = nz;
      }

      // 2. Amortized round-robin SGP4 resync (eliminates 1-second full-catalog freeze)
      const budgetStart = performance.now();
      let processed = 0;
      const limit = Math.min(BG_SGP4_MAX_COUNT, count);
      while (processed < limit) {
        if (bgCursor >= count) bgCursor = 0;
        const sat = allSatellites[bgCursor];
        bgCursor += 1;
        processed += 1;

        if (sat.isFavorite || sat === selectedSat) continue;
        const prevDecayed = sat.decayed;
        propagateOne(sat, simDate, gmst, false);
        if (sat.decayed !== prevDecayed) {
          sizeArr[sat.index] = computeVisibilityAndSize(sat);
          sizesDirty = true;
        }
        if ((processed & 15) === 0 && performance.now() - budgetStart >= BG_SGP4_BUDGET_MS) {
          break;
        }
      }

      // 3. Always keep favorites & selected satellite accurately synced via SGP4
      for (let k = 0; k < favoriteIndices.length; k++) {
        const fav = allSatellites[favoriteIndices[k]];
        if (fav && fav !== selectedSat) {
          const prevDecayed = fav.decayed;
          propagateOne(fav, simDate, gmst, false);
          if (fav.decayed !== prevDecayed) {
            sizeArr[fav.index] = computeVisibilityAndSize(fav);
            sizesDirty = true;
          }
        }
      }

      if (selectedSat) {
        const prevDecayed = selectedSat.decayed;
        propagateOne(selectedSat, simDate, gmst, true);
        if (selectedSat.decayed !== prevDecayed) {
          sizeArr[selectedSat.index] = computeVisibilityAndSize(selectedSat);
          sizesDirty = true;
        }
      }

      positionsAttr.needsUpdate = true;
      if (sizesDirty) {
        sizesAttr.needsUpdate = true;
      }
    }

    updateHighlightRing(camera);
  }

  function setSelected(sat) {
    selectedSat = sat || null;
    refreshSizes();
  }

  function getSelected() {
    return selectedSat;
  }

  function setPredictionFilter(filterVal) {
    activePredFilter = filterVal || "ALL";
    refreshSizes();
  }

  function setHideOthers(flag) {
    hideOthers = Boolean(flag);
    refreshSizes();
  }

  function addSatellite(sat) {
    if (!sat) return;
    allSatellites.push(sat);
    buildPointsMesh(allSatellites);
  }

  function getCounts() {
    let debris = 0;
    let active = 0;
    let unclassified = 0;
    for (let i = 0; i < allSatellites.length; i++) {
      const s = allSatellites[i];
      if (!s.isReferenceIss && s.pred === 1) {
        debris += 1;
      } else if (!s.isReferenceIss && s.pred === 0) {
        active += 1;
      } else {
        unclassified += 1;
      }
    }
    return {
      total: allSatellites.length,
      debris: debris,
      active: active,
      unclassified: unclassified
    };
  }

  function getAll() {
    return allSatellites;
  }

  function pickAt(clientX, clientY, camera, renderer) {
    if (!pointsObj || allSatellites.length === 0) return null;

    const rect = renderer.domElement.getBoundingClientRect();
    pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    const camDist = camera.position.length();
    raycaster.params.Points.threshold = camDist * (isTouchDevice ? 0.036 : 0.022);
    raycaster.setFromCamera(pointerNDC, camera);

    const hits = raycaster.intersectObject(pointsObj, false);
    if (!hits || hits.length === 0) return null;

    const earthMesh = window.SAT.earth.getEarthMesh();
    const earthHits = earthMesh ? raycaster.intersectObject(earthMesh, false) : [];
    const earthDist = earthHits.length > 0 ? earthHits[0].distance : Infinity;

    let bestSat = null;
    let bestRayDist = Infinity;

    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      const sat = allSatellites[h.index];
      if (!sat || !sat.visible || sat.decayed) continue;
      if (h.distance > earthDist + 0.25) continue;

      const dRay = typeof h.distanceToRay === "number" ? h.distanceToRay : h.distance;
      if (dRay < bestRayDist) {
        bestRayDist = dRay;
        bestSat = sat;
      }
    }

    return bestSat;
  }

  return {
    init: init,
    buildPointsMesh: buildPointsMesh,
    addSatellite: addSatellite,
    getCounts: getCounts,
    refreshPredictionColors: refreshPredictionColors,
    updatePixelRatio: updatePixelRatio,
    syncSelected: syncSelected,
    update: update,
    setSelected: setSelected,
    getSelected: getSelected,
    setPredictionFilter: setPredictionFilter,
    setHideOthers: setHideOthers,
    getAll: getAll,
    pickAt: pickAt
  };
})();
