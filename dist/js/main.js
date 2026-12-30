/* ==========================================================================
   Main Entry Point & Animation Loop
   Wires together scene, camera, renderer, OrbitControls, Earth, Sun,
   Orbits, Satellites, local CSV Data + Model API, and UI.
   ========================================================================== */

window.SAT = window.SAT || {};

window.SAT.main = (function () {
  "use strict";

  const cfg = window.SAT.config;

  const UI_UPDATE_INTERVAL_MS = 250;
  const LOADER_MIN_MS = 1000;
  const LOADER_TIMEOUT_MS = 10000;
  const LOADER_FADE_MS = 460;

  let scene = null;
  let camera = null;
  let renderer = null;
  let controls = null;

  // Simulation time state (starts at real current UTC time, 1x speed)
  let simTimeMs = Date.now();
  let timeSpeed = 1;
  let lastRealTimeMs = performance.now();
  let lastUiUpdateRealMs = 0;
  let forceBgSyncNextFrame = false;
  let forceUiUpdateNextFrame = true;

  // Reused objects to avoid per-frame allocations
  const simDate = new Date(simTimeMs);
  const sunDir = new THREE.Vector3(1, 0, 0);

  // Startup loader state
  let loaderEl = null;
  let loaderStatusEl = null;
  let loadStartMs = 0;
  let loaderTimeoutId = null;
  let loaderDismissTimerId = null;
  let sceneReady = false;
  let texturesReady = false;
  let defaultSatsReady = false;
  let firstFrameDrawn = false;
  let loaderHidden = false;
  let loaderDismissScheduled = false;
  let failedAssets = [];

  function setLoaderStatus(text) {
    if (loaderStatusEl) {
      loaderStatusEl.textContent = text;
    }
  }

  function dismissLoader(timeoutError) {
    if (loaderHidden) return;
    loaderHidden = true;

    if (loaderTimeoutId !== null) {
      clearTimeout(loaderTimeoutId);
      loaderTimeoutId = null;
    }
    if (loaderDismissTimerId !== null) {
      clearTimeout(loaderDismissTimerId);
      loaderDismissTimerId = null;
    }

    if (loaderEl) {
      loaderEl.classList.add("fade-out");
      setTimeout(function () {
        loaderEl.classList.add("hidden");
      }, LOADER_FADE_MS);
    }

    if (timeoutError) {
      window.SAT.ui.setLoaderNotice(timeoutError);
    } else if (failedAssets.length > 0) {
      window.SAT.ui.setLoaderNotice(
        "Failed to load: " + failedAssets.join(", ") + ". Showing fallback view."
      );
    }
  }

  function scheduleLoaderDismiss() {
    if (loaderHidden || loaderDismissScheduled) return;
    loaderDismissScheduled = true;
    const elapsed = performance.now() - loadStartMs;
    const remaining = Math.max(0, LOADER_MIN_MS - elapsed);
    if (remaining === 0) {
      dismissLoader("");
    } else {
      loaderDismissTimerId = setTimeout(function () {
        dismissLoader("");
      }, remaining);
    }
  }

  function updateLoaderProgress() {
    if (loaderHidden) return;
    if (!texturesReady && !defaultSatsReady) {
      setLoaderStatus("Loading Earth textures and satellite data...");
    } else if (!texturesReady) {
      setLoaderStatus("Loading Earth textures...");
    } else if (!defaultSatsReady) {
      setLoaderStatus("Loading default satellite data...");
    } else {
      setLoaderStatus("Preparing 3D view...");
    }
  }

  function initScene() {
    const container = document.getElementById("canvas-container");

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x030712);

    camera = new THREE.PerspectiveCamera(
      45,
      window.innerWidth / window.innerHeight,
      cfg.CAMERA_NEAR,
      cfg.CAMERA_FAR
    );
    camera.position.set(0, 8, cfg.CAMERA_START_DISTANCE);

    renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance"
    });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.appendChild(renderer.domElement);

    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.enablePan = false;
    controls.minDistance = cfg.CONTROLS_MIN_DIST;
    controls.maxDistance = cfg.CONTROLS_MAX_DIST;
    controls.rotateSpeed = 0.7;
    controls.zoomSpeed = 0.95;

    window.addEventListener("resize", function () {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      window.SAT.satellites.updatePixelRatio();
    });
  }

  function selectSatellite(sat) {
    if (!sat) {
      deselectSatellite();
      return;
    }
    simDate.setTime(simTimeMs);
    const gmst = satellite.gstime(simDate);
    window.SAT.satellites.setSelected(sat);
    window.SAT.satellites.syncSelected(simDate, camera, gmst);
    window.SAT.orbits.showOrbit(sat, simDate);
    window.SAT.ui.showSatelliteInfo(sat, simDate);
    forceUiUpdateNextFrame = true;
  }

  function deselectSatellite() {
    window.SAT.satellites.setHideOthers(false);
    window.SAT.satellites.setSelected(null);
    window.SAT.orbits.clearOrbit();
    window.SAT.ui.hideSatelliteInfo();
  }

  function setupPointerInteraction() {
    let pointerDownPos = null;

    renderer.domElement.addEventListener("pointerdown", function (e) {
      if (e.isPrimary) {
        pointerDownPos = { x: e.clientX, y: e.clientY };
      }
    });

    renderer.domElement.addEventListener("pointerup", function (e) {
      if (!pointerDownPos || !e.isPrimary) return;
      const dx = e.clientX - pointerDownPos.x;
      const dy = e.clientY - pointerDownPos.y;
      pointerDownPos = null;

      if (dx * dx + dy * dy <= 64) {
        const picked = window.SAT.satellites.pickAt(e.clientX, e.clientY, camera, renderer);
        if (picked) {
          selectSatellite(picked);
        } else if (window.SAT.satellites.getSelected()) {
          deselectSatellite();
        }
      }
    });
  }

  async function applyPredictions(satellites, options) {
    const showCard = Boolean(options && options.showClassifyingCard);
    const startMs = performance.now();
    window.SAT.ui.updateFilterCounts("loading");

    if (showCard) {
      window.SAT.ui.setClassifyingState(true, 0, satellites ? satellites.length : 0);
    }

    const res = await window.SAT.data.fetchPredictions(satellites, function (done, total, batchComplete) {
      if (showCard) {
        window.SAT.ui.setClassifyingState(true, done, total);
      }
      if (batchComplete) {
        window.SAT.satellites.refreshPredictionColors();
        window.SAT.ui.updateFilterCounts("loading");
      }
    });

    if (showCard) {
      const remaining = Math.max(0, 800 - (performance.now() - startMs));
      if (remaining > 0) {
        await new Promise(function (resolve) {
          setTimeout(resolve, remaining);
        });
      }
      window.SAT.ui.setClassifyingState(false, 0, 0);
    }

    if (!res.ok) {
      // Clear any stale predictions across all loaded objects when backend is unreachable
      const all = window.SAT.satellites.getAll();
      for (let i = 0; i < all.length; i++) {
        window.SAT.data.clearPredictionFields(all[i]);
      }
    }

    if (res.apiError) {
      window.SAT.ui.setDataMessages("", "Model API error: " + res.apiError);
    }

    window.SAT.satellites.refreshPredictionColors();
    window.SAT.ui.setApiReachable(res.ok);
    window.SAT.ui.updateFilterCounts(res.ok ? "ready" : "unreachable");
    window.SAT.ui.renderDataTable();

    const activeSat = window.SAT.satellites.getSelected();
    if (activeSat) {
      window.SAT.ui.updatePredictionSection(activeSat);
    }
  }

  async function loadDefaultDatasetFlow() {
    window.SAT.ui.setDataMessages("Loading default LEO dataset...", "");
    window.SAT.ui.updateFilterCounts("loading");

    try {
      const result = await window.SAT.data.loadDefaultDataset();
      simDate.setTime(simTimeMs);
      const gmst = satellite.gstime(simDate);
      window.SAT.satellites.buildPointsMesh(result.satellites);
      window.SAT.satellites.update(simDate, performance.now(), true, camera, gmst);
      forceUiUpdateNextFrame = true;

      if (result.issSat) {
        selectSatellite(result.issSat);
      } else {
        deselectSatellite();
      }

      if (result.errorText) {
        window.SAT.ui.setDataMessages(
          "Default sample (" + result.satellites.length + " LEO objects, seed " + cfg.DEFAULT_SEED + ").",
          "",
          { warningText: result.errorText }
        );
      } else {
        window.SAT.ui.setDataMessages(
          "Default sample (" + result.satellites.length + " LEO objects, seed " + cfg.DEFAULT_SEED + ").",
          ""
        );
      }

      window.SAT.ui.renderDataTable();

      // Mark satellites ready BEFORE waiting for backend API so loader never blocks on server
      defaultSatsReady = true;
      updateLoaderProgress();

      applyPredictions(result.satellites);
    } catch (err) {
      failedAssets.push("default satellite dataset");
      window.SAT.ui.setDataMessages("", "Failed to load default satellite dataset.");
      defaultSatsReady = true;
      updateLoaderProgress();
    }
  }

  async function handleCsvUpload(csvText, fileName) {
    const parsed = window.SAT.data.parseUploadedCsv(csvText, fileName);
    if (parsed.error) {
      window.SAT.ui.setClassifyingState(false, 0, 0);
      window.SAT.ui.setDataMessages("", parsed.error);
      return;
    }

    deselectSatellite();
    simDate.setTime(simTimeMs);
    const gmst = satellite.gstime(simDate);
    window.SAT.satellites.buildPointsMesh(parsed.satellites);
    window.SAT.satellites.update(simDate, performance.now(), true, camera, gmst);
    forceUiUpdateNextFrame = true;

    if (parsed.hasSkippedWarnings) {
      window.SAT.ui.setDataMessages(
        "Loaded " + parsed.satellites.length + " objects.",
        "",
        { warningText: parsed.summaryMessage }
      );
    } else {
      window.SAT.ui.setDataMessages(parsed.summaryMessage, "", {
        infoText: parsed.summaryMessage
      });
    }

    window.SAT.ui.renderDataTable();
    await applyPredictions(parsed.satellites, { showClassifyingCard: true });
  }

  function handleAddSatellite(fields) {
    const existing = window.SAT.satellites.getAll();
    const res = window.SAT.data.createAddedSatellite(fields, existing);
    if (res.error) {
      return { error: res.error };
    }

    simDate.setTime(simTimeMs);
    const gmst = satellite.gstime(simDate);
    window.SAT.satellites.addSatellite(res.sat);
    window.SAT.satellites.update(simDate, performance.now(), true, camera, gmst);
    selectSatellite(res.sat);
    window.SAT.ui.setDataMessages("Added " + res.sat.name + " (NORAD " + res.sat.noradId + ").", "");
    window.SAT.ui.renderDataTable();

    applyPredictions([res.sat], { showClassifyingCard: true });
    return { ok: true };
  }

  function animate(nowMs) {
    requestAnimationFrame(animate);

    const realDtMs = Math.min(Math.max(nowMs - lastRealTimeMs, 0), 100);
    lastRealTimeMs = nowMs;

    if (timeSpeed === 1) {
      simTimeMs += realDtMs;
    } else if (timeSpeed > 0) {
      simTimeMs += realDtMs * timeSpeed;
    }

    simDate.setTime(simTimeMs);
    const gmst = satellite.gstime(simDate);

    // 1. Update Sun direction & Earth/Clouds/Atmosphere (shared GMST)
    window.SAT.sun.getSunDirection(simDate, sunDir, gmst);
    window.SAT.earth.update(simDate, sunDir, gmst);

    // 2. Update satellite positions (smooth Rodrigues + amortized SGP4) & blink uniform
    window.SAT.satellites.update(simDate, nowMs, forceBgSyncNextFrame, camera, gmst);
    forceBgSyncNextFrame = false;

    // 3. Throttle DOM clock & telemetry text updates to ~4 Hz
    if (forceUiUpdateNextFrame || nowMs - lastUiUpdateRealMs >= UI_UPDATE_INTERVAL_MS) {
      lastUiUpdateRealMs = nowMs;
      forceUiUpdateNextFrame = false;
      window.SAT.ui.updateClock(simDate);
      const activeSat = window.SAT.satellites.getSelected();
      if (activeSat) {
        window.SAT.ui.updateLiveSatelliteInfo(activeSat);
      }
    }

    controls.update();
    renderer.render(scene, camera);

    if (!firstFrameDrawn && sceneReady && texturesReady && defaultSatsReady) {
      firstFrameDrawn = true;
      scheduleLoaderDismiss();
    }
  }

  function boot() {
    loadStartMs = performance.now();
    loaderEl = document.getElementById("app-loader");
    loaderStatusEl = document.getElementById("loader-status");
    updateLoaderProgress();

    loaderTimeoutId = setTimeout(function () {
      if (!loaderHidden) {
        dismissLoader("Loading timed out after 10 seconds. Showing available view.");
      }
    }, LOADER_TIMEOUT_MS);

    initScene();
    window.SAT.earth.create(scene, function (info) {
      texturesReady = true;
      if (info && Array.isArray(info.failedAssets) && info.failedAssets.length > 0) {
        for (let i = 0; i < info.failedAssets.length; i++) {
          failedAssets.push(info.failedAssets[i]);
        }
      }
      updateLoaderProgress();
    });
    window.SAT.orbits.init(scene);
    window.SAT.satellites.init(scene);

    window.SAT.ui.init({
      onTimeSpeedChange: function (newSpeed) {
        timeSpeed = newSpeed;
        if (newSpeed === 1) {
          simTimeMs = Date.now();
        }
        forceBgSyncNextFrame = true;
        forceUiUpdateNextFrame = true;
      },
      onFilterChange: function (filterVal) {
        window.SAT.satellites.setPredictionFilter(filterVal);
      },
      onHideOthersChange: function (hide) {
        window.SAT.satellites.setHideOthers(hide);
      },
      onRingsToggle: function (visible) {
        window.SAT.orbits.setReferenceRingsVisible(visible);
      },
      onSelectSatellite: function (sat) {
        selectSatellite(sat);
      },
      onCloseInfo: function () {
        deselectSatellite();
      },
      onUploadCsvText: function (csvText, fileName) {
        handleCsvUpload(csvText, fileName);
      },
      onAddSatellite: function (fields) {
        return handleAddSatellite(fields);
      },
      onResetDefault: function () {
        loadDefaultDatasetFlow();
      }
    });

    setupPointerInteraction();
    sceneReady = true;

    // Check API health in background (loader does not wait for backend)
    window.SAT.data.checkApiHealth().then(function (ok) {
      window.SAT.ui.setApiReachable(ok);
    });
    loadDefaultDatasetFlow();

    lastRealTimeMs = performance.now();
    requestAnimationFrame(animate);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  return {
    selectSatellite: selectSatellite,
    deselectSatellite: deselectSatellite
  };
})();
