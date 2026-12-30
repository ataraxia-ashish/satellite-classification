/* ==========================================================================
   User Interface Controller
   - Top bar: Search (name or NORAD ID), Upload CSV, Reset to default, Time speeds, UTC Clock
   - Filter row: All / Debris / Active, checkboxes, prediction legend
   - API health banner + Upload/Data feedback messages
   - Bottom info panel with live SGP4 telemetry + Model predictions section
   ========================================================================== */

window.SAT = window.SAT || {};

window.SAT.ui = (function () {
  "use strict";

  const cfg = window.SAT.config;

  const els = {};
  let callbacks = {};
  let activeFilter = "ALL";
  let activeSpeed = 1;
  let apiNoticeText = "";
  let loaderNoticeText = "";
  let dataNoticeItems = [];
  let noticesCollapsed = false;
  let currentFilterStatus = "loading";
  let noticeFadeTimerId = null;
  let noticeHideTimerId = null;
  let classifyingDone = 0;
  let classifyingTotal = 0;
  let classifyingLabel = "";

  let lastClockStr = "";
  let lastAltStr = "";
  let lastSpeedStr = "";
  let lastLatStr = "";
  let lastLonStr = "";

  function cacheElements() {
    els.topBar = document.getElementById("top-bar");
    els.topBarCollapsed = document.getElementById("top-bar-collapsed");
    els.utcClock = document.getElementById("utc-clock");
    els.utcClockCollapsed = document.getElementById("utc-clock-collapsed");
    els.topbarCollapseBtn = document.getElementById("topbar-collapse-btn");
    els.topbarExpandBtn = document.getElementById("topbar-expand-btn");

    els.searchInput = document.getElementById("sat-search");
    els.searchClearBtn = document.getElementById("search-clear-btn");
    els.searchResults = document.getElementById("search-results");
    els.uploadBtn = document.getElementById("upload-csv-btn");
    els.uploadInput = document.getElementById("csv-file-input");
    els.dataTableBtn = document.getElementById("data-table-btn");
    els.addSatBtn = document.getElementById("add-sat-btn");
    els.resetBtn = document.getElementById("reset-default-btn");
    els.timeControls = document.getElementById("time-controls");
    els.filterGroup = document.getElementById("pred-filters");
    els.hideOthersWrap = document.getElementById("hide-others-wrap");
    els.hideOthersChk = document.getElementById("hide-others-chk");
    els.ringsChk = document.getElementById("rings-chk");

    els.noticesBox = document.getElementById("notices-box");
    els.noticesList = document.getElementById("notices-list");
    els.noticesCloseBtn = document.getElementById("notices-close-btn");
    els.noticesChip = document.getElementById("notices-chip");
    els.dataStatus = document.getElementById("data-status");
    els.classifyingCard = document.getElementById("classifying-card");
    els.classifyingCount = document.getElementById("classifying-count");

    // Data table elements
    els.dataTablePanel = document.getElementById("data-table-panel");
    els.dataTableBody = document.getElementById("data-table-body");
    els.dataTableCount = document.getElementById("data-table-count");
    els.dataTableSlideBtn = document.getElementById("data-table-slide-btn");
    els.dataTableCloseBtn = document.getElementById("data-table-close-btn");
    els.dataTableTab = document.getElementById("data-table-tab");

    // Add satellite modal elements
    els.addSatBackdrop = document.getElementById("add-sat-backdrop");
    els.addSatCloseBtn = document.getElementById("add-sat-close-btn");
    els.addSatCancelBtn = document.getElementById("add-sat-cancel-btn");
    els.addSatForm = document.getElementById("add-sat-form");
    els.addSatError = document.getElementById("add-sat-error");
    els.addName = document.getElementById("add-name");
    els.addNorad = document.getElementById("add-norad");
    els.addEpoch = document.getElementById("add-epoch");
    els.addMm = document.getElementById("add-mm");
    els.addEcc = document.getElementById("add-ecc");
    els.addInc = document.getElementById("add-inc");
    els.addRaan = document.getElementById("add-raan");
    els.addArgp = document.getElementById("add-argp");
    els.addMa = document.getElementById("add-ma");
    els.addBstar = document.getElementById("add-bstar");
    els.addNdot = document.getElementById("add-ndot");

    // Info panel elements
    els.infoPanel = document.getElementById("info-panel");
    els.infoMinimizedTab = document.getElementById("info-minimized-tab");
    els.infoTabName = document.getElementById("info-tab-name");
    els.infoName = document.getElementById("info-name");
    els.infoNorad = document.getElementById("info-norad");
    els.infoAlt = document.getElementById("info-alt");
    els.infoSpeed = document.getElementById("info-speed");
    els.infoLat = document.getElementById("info-lat");
    els.infoLon = document.getElementById("info-lon");
    els.infoInc = document.getElementById("info-inc");
    els.infoEcc = document.getElementById("info-ecc");
    els.infoPeriod = document.getElementById("info-period");
    els.infoApogeePerigee = document.getElementById("info-apogee-perigee");
    els.infoEpochAge = document.getElementById("info-epoch-age");
    els.infoPredProb = document.getElementById("info-pred-prob");
    els.infoPredClass = document.getElementById("info-pred-class");
    els.minimizeInfoBtn = document.getElementById("minimize-info-btn");
    els.closeBtn = document.getElementById("close-btn");
  }

  function formatUtcDateTime(date) {
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, "0");
    const d = String(date.getUTCDate()).padStart(2, "0");
    const hh = String(date.getUTCHours()).padStart(2, "0");
    const mm = String(date.getUTCMinutes()).padStart(2, "0");
    const ss = String(date.getUTCSeconds()).padStart(2, "0");
    return y + "-" + m + "-" + d + " " + hh + ":" + mm + ":" + ss + " UTC";
  }

  function formatEpochAge(epochMs, refMs) {
    const diffMs = Math.max(0, refMs - epochMs);
    const hours = diffMs / 3600000;
    if (hours < 1) {
      return Math.round(diffMs / 60000) + " min ago";
    }
    if (hours < 48) {
      return hours.toFixed(1) + " hrs ago";
    }
    return (hours / 24).toFixed(1) + " days ago";
  }

  function buildTimeButtons() {
    els.timeControls.textContent = "";
    cfg.TIME_SPEEDS.forEach(function (item) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-chip" + (item.value === activeSpeed ? " active" : "");
      btn.textContent = item.label;
      btn.dataset.speed = String(item.value);
      btn.addEventListener("click", function () {
        activeSpeed = item.value;
        updateTimeButtonsUI();
        if (callbacks.onTimeSpeedChange) callbacks.onTimeSpeedChange(activeSpeed);
      });
      els.timeControls.appendChild(btn);
    });
  }

  function updateTimeButtonsUI() {
    const btns = els.timeControls.querySelectorAll("button");
    for (let i = 0; i < btns.length; i++) {
      const val = Number(btns[i].dataset.speed);
      btns[i].classList.toggle("active", val === activeSpeed);
    }
  }

  function buildFilterButtons() {
    const filters = [
      { label: "All", value: "ALL" },
      { label: "Debris", value: "DEBRIS" },
      { label: "Active", value: "ACTIVE" },
      { label: "Unclassified", value: "UNCLASSIFIED" }
    ];
    els.filterGroup.textContent = "";
    filters.forEach(function (f) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-chip" + (f.value === activeFilter ? " active" : "");
      btn.textContent = f.label + " (...)";
      btn.dataset.filter = f.value;
      btn.addEventListener("click", function () {
        activeFilter = f.value;
        const allBtns = els.filterGroup.querySelectorAll("button");
        for (let i = 0; i < allBtns.length; i++) {
          allBtns[i].classList.toggle("active", allBtns[i].dataset.filter === activeFilter);
        }
        if (callbacks.onFilterChange) callbacks.onFilterChange(activeFilter);
      });
      els.filterGroup.appendChild(btn);
    });
  }

  function updateFilterCounts(status) {
    if (status) currentFilterStatus = status;
    if (!els.filterGroup) return;

    const counts = window.SAT.satellites.getCounts();
    const btns = els.filterGroup.querySelectorAll("button");

    for (let i = 0; i < btns.length; i++) {
      const f = btns[i].dataset.filter;
      if (f === "ALL") {
        btns[i].textContent = "All (" + counts.total + ")";
      } else if (f === "DEBRIS") {
        const val =
          currentFilterStatus === "loading"
            ? "..."
            : currentFilterStatus === "unreachable"
            ? "-"
            : String(counts.debris);
        btns[i].textContent = "Debris (" + val + ")";
      } else if (f === "ACTIVE") {
        const val =
          currentFilterStatus === "loading"
            ? "..."
            : currentFilterStatus === "unreachable"
            ? "-"
            : String(counts.active);
        btns[i].textContent = "Active (" + val + ")";
      } else if (f === "UNCLASSIFIED") {
        const val =
          currentFilterStatus === "loading"
            ? "..."
            : currentFilterStatus === "unreachable"
            ? "-"
            : String(counts.unclassified);
        btns[i].textContent = "Unclassified (" + val + ")";
      }
    }
  }

  function renderSearchDropdown(query) {
    const q = (query || "").trim().toLowerCase();
    const all = window.SAT.satellites.getAll();
    els.searchResults.textContent = "";

    if (!all || all.length === 0) {
      const empty = document.createElement("div");
      empty.className = "search-empty";
      empty.textContent = "No objects loaded";
      els.searchResults.appendChild(empty);
      return;
    }

    const matches = [];
    if (q === "") {
      for (let i = 0; i < all.length && matches.length < 30; i++) {
        if (all[i].isFavorite) matches.push(all[i]);
      }
      for (let i = 0; i < all.length && matches.length < 30; i++) {
        if (!all[i].isFavorite) matches.push(all[i]);
      }
    } else {
      for (let i = 0; i < all.length && matches.length < 50; i++) {
        if (all[i].searchKey.indexOf(q) !== -1) {
          matches.push(all[i]);
        }
      }
    }

    if (matches.length === 0) {
      const none = document.createElement("div");
      none.className = "search-empty";
      none.textContent = "No matching object found";
      els.searchResults.appendChild(none);
      return;
    }

    matches.forEach(function (sat) {
      const row = document.createElement("div");
      row.className = "search-item";

      const titleSpan = document.createElement("span");
      titleSpan.textContent = sat.name;

      const metaSpan = document.createElement("span");
      metaSpan.className = "search-item-meta";
      let predLabel = "\u2014";
      if (sat.isReferenceIss) predLabel = "ISS";
      else if (sat.pred === 1) predLabel = "Debris-like";
      else if (sat.pred === 0) predLabel = "Active-like";
      metaSpan.textContent = "#" + sat.noradId + " · " + predLabel;

      row.appendChild(titleSpan);
      row.appendChild(metaSpan);

      row.addEventListener("click", function () {
        els.searchResults.classList.remove("open");
        els.searchInput.value = sat.name;
        els.searchClearBtn.classList.add("visible");
        if (callbacks.onSelectSatellite) callbacks.onSelectSatellite(sat);
      });

      els.searchResults.appendChild(row);
    });
  }

  function clearNoticeTimers() {
    if (noticeFadeTimerId !== null) {
      clearTimeout(noticeFadeTimerId);
      noticeFadeTimerId = null;
    }
    if (noticeHideTimerId !== null) {
      clearTimeout(noticeHideTimerId);
      noticeHideTimerId = null;
    }
    if (els.noticesBox) {
      els.noticesBox.classList.remove("fade-out");
    }
  }

  function renderNotices() {
    if (!els.noticesBox || !els.noticesList || !els.noticesChip) return;
    clearNoticeTimers();

    const items = [];
    if (apiNoticeText) {
      items.push({ text: apiNoticeText, type: "error" });
    }
    if (loaderNoticeText) {
      items.push({ text: loaderNoticeText, type: "error" });
    }
    for (let i = 0; i < dataNoticeItems.length; i++) {
      items.push(dataNoticeItems[i]);
    }

    if (items.length === 0) {
      els.noticesBox.classList.add("hidden");
      els.noticesChip.classList.add("hidden");
      els.noticesList.textContent = "";
      return;
    }

    let hasError = false;
    els.noticesList.textContent = "";
    for (let i = 0; i < items.length; i++) {
      const div = document.createElement("div");
      div.className = "notice-item" + (items[i].type === "error" ? " notice-error" : "");
      div.textContent = items[i].text;
      if (items[i].type === "error") hasError = true;
      els.noticesList.appendChild(div);
    }

    els.noticesBox.classList.toggle("has-error", hasError);
    els.noticesChip.textContent =
      items.length === 1 ? "1 notice" : items.length + " notices";
    els.noticesChip.classList.toggle("warn-only", !hasError);

    if (noticesCollapsed) {
      els.noticesBox.classList.add("hidden");
      els.noticesChip.classList.remove("hidden");
    } else {
      els.noticesBox.classList.remove("hidden");
      els.noticesChip.classList.add("hidden");
      if (!hasError) {
        noticeFadeTimerId = setTimeout(function () {
          if (els.noticesBox) {
            els.noticesBox.classList.add("fade-out");
          }
          noticeHideTimerId = setTimeout(function () {
            dataNoticeItems = [];
            renderNotices();
          }, 450);
        }, 6000);
      }
    }
  }

  function renderDataTable() {
    if (!els.dataTableBody || !els.dataTableCount) return;
    const all = window.SAT.satellites.getAll();
    const selected = window.SAT.satellites.getSelected();
    els.dataTableCount.textContent = String(all.length);
    els.dataTableBody.textContent = "";

    for (let i = 0; i < all.length; i++) {
      const sat = all[i];
      const tr = document.createElement("tr");
      if (selected && sat === selected) {
        tr.classList.add("selected-row");
      }

      let classText = "\u2014";
      let classCss = "table-class-neutral";
      let probText = "\u2014";

      if (sat.isReferenceIss) {
        classText = "ISS";
        classCss = "table-class-iss";
        probText = "\u2014";
      } else if (sat.pred === 1) {
        classText = "Debris-like";
        classCss = "table-class-debris";
        probText = Math.round(sat.pDebris * 100) + "%";
      } else if (sat.pred === 0) {
        classText = "Active-like";
        classCss = "table-class-active";
        probText = Math.round(sat.pDebris * 100) + "%";
      }

      const cells = [
        { text: sat.name },
        { text: String(sat.noradId) },
        { text: Math.round(sat.perigeeKm).toLocaleString() },
        { text: Math.round(sat.apogeeKm).toLocaleString() },
        { text: sat.inclinationDeg.toFixed(2) + "\u00B0" },
        { text: sat.eccentricity.toFixed(5) },
        { text: sat.periodMin.toFixed(1) },
        { text: classText, cls: classCss },
        { text: probText }
      ];

      for (let c = 0; c < cells.length; c++) {
        const td = document.createElement("td");
        td.textContent = cells[c].text;
        if (cells[c].cls) td.className = cells[c].cls;
        tr.appendChild(td);
      }

      tr.addEventListener("click", function () {
        if (callbacks.onSelectSatellite) callbacks.onSelectSatellite(sat);
      });

      els.dataTableBody.appendChild(tr);
    }
  }

  function openDataTable() {
    renderDataTable();
    els.dataTablePanel.classList.add("open");
    els.dataTableTab.classList.add("hidden");
  }

  function slideDataTableOut() {
    els.dataTablePanel.classList.remove("open");
    els.dataTableTab.classList.remove("hidden");
  }

  function closeDataTable() {
    els.dataTablePanel.classList.remove("open");
    els.dataTableTab.classList.add("hidden");
  }

  function openAddSatModal() {
    els.addSatError.textContent = "";
    els.addSatError.classList.add("hidden");
    els.addSatBackdrop.classList.remove("hidden");
    els.addName.focus();
  }

  function closeAddSatModal() {
    els.addSatBackdrop.classList.add("hidden");
    els.addSatError.textContent = "";
    els.addSatError.classList.add("hidden");
  }

  function init(cbs) {
    callbacks = cbs || {};
    cacheElements();
    buildTimeButtons();
    buildFilterButtons();

    // Search interactions
    els.searchInput.addEventListener("focus", function () {
      renderSearchDropdown(els.searchInput.value);
      els.searchResults.classList.add("open");
    });

    els.searchInput.addEventListener("input", function () {
      const val = els.searchInput.value;
      els.searchClearBtn.classList.toggle("visible", val.length > 0);
      renderSearchDropdown(val);
      els.searchResults.classList.add("open");
    });

    els.searchInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        const q = els.searchInput.value.trim().toLowerCase();
        const all = window.SAT.satellites.getAll();
        for (let i = 0; i < all.length; i++) {
          if (all[i].searchKey.indexOf(q) !== -1) {
            els.searchResults.classList.remove("open");
            if (callbacks.onSelectSatellite) callbacks.onSelectSatellite(all[i]);
            break;
          }
        }
      } else if (e.key === "Escape") {
        els.searchResults.classList.remove("open");
      }
    });

    els.searchClearBtn.addEventListener("click", function () {
      els.searchInput.value = "";
      els.searchClearBtn.classList.remove("visible");
      renderSearchDropdown("");
      els.searchInput.focus();
    });

    document.addEventListener("pointerdown", function (e) {
      if (!e.target.closest(".search-wrap")) {
        els.searchResults.classList.remove("open");
      }
    });

    // Upload CSV & Reset to default buttons
    els.uploadBtn.addEventListener("click", function () {
      els.uploadInput.value = "";
      els.uploadInput.click();
    });

    els.uploadInput.addEventListener("change", function () {
      const file = els.uploadInput.files && els.uploadInput.files[0];
      if (!file) return;
      setClassifyingState(true, 0, 0, "Reading & parsing CSV...");
      const reader = new FileReader();
      reader.onload = function () {
        const text = String(reader.result || "");
        requestAnimationFrame(function () {
          setTimeout(function () {
            if (callbacks.onUploadCsvText) {
              callbacks.onUploadCsvText(text, file.name);
            }
          }, 0);
        });
      };
      reader.onerror = function () {
        setClassifyingState(false, 0, 0);
        setDataMessages("", "Failed to read uploaded file.");
      };
      reader.readAsText(file);
    });

    els.resetBtn.addEventListener("click", function () {
      els.searchInput.value = "";
      els.searchClearBtn.classList.remove("visible");
      if (callbacks.onResetDefault) callbacks.onResetDefault();
    });

    // Top bar collapse / expand
    els.topbarCollapseBtn.addEventListener("click", function () {
      els.topBar.classList.add("collapsed");
      els.topBarCollapsed.classList.remove("hidden");
    });

    els.topbarExpandBtn.addEventListener("click", function () {
      els.topBar.classList.remove("collapsed");
      els.topBarCollapsed.classList.add("hidden");
    });

    // Collapsible notices
    els.noticesCloseBtn.addEventListener("click", function () {
      noticesCollapsed = true;
      renderNotices();
    });

    els.noticesChip.addEventListener("click", function () {
      noticesCollapsed = false;
      renderNotices();
    });

    // Data table panel controls
    els.dataTableBtn.addEventListener("click", function () {
      if (els.dataTablePanel.classList.contains("open")) {
        closeDataTable();
      } else {
        openDataTable();
      }
    });
    els.dataTableSlideBtn.addEventListener("click", slideDataTableOut);
    els.dataTableCloseBtn.addEventListener("click", closeDataTable);
    els.dataTableTab.addEventListener("click", openDataTable);

    // Add satellite modal controls
    els.addSatBtn.addEventListener("click", openAddSatModal);
    els.addSatCloseBtn.addEventListener("click", closeAddSatModal);
    els.addSatCancelBtn.addEventListener("click", closeAddSatModal);
    els.addSatBackdrop.addEventListener("click", function (e) {
      if (e.target === els.addSatBackdrop) closeAddSatModal();
    });
    els.addSatForm.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!callbacks.onAddSatellite) return;
      const payload = {
        OBJECT_NAME: els.addName.value,
        NORAD_CAT_ID: els.addNorad.value,
        EPOCH: els.addEpoch.value,
        MEAN_MOTION: els.addMm.value,
        ECCENTRICITY: els.addEcc.value,
        INCLINATION: els.addInc.value,
        RA_OF_ASC_NODE: els.addRaan.value,
        ARG_OF_PERICENTER: els.addArgp.value,
        MEAN_ANOMALY: els.addMa.value,
        BSTAR: els.addBstar.value,
        MEAN_MOTION_DOT: els.addNdot.value
      };
      const result = callbacks.onAddSatellite(payload);
      if (result && result.error) {
        els.addSatError.textContent = result.error;
        els.addSatError.classList.remove("hidden");
      } else {
        els.addSatForm.reset();
        closeAddSatModal();
      }
    });

    // Single "Hide other satellites" checkbox
    els.hideOthersChk.addEventListener("change", function () {
      if (callbacks.onHideOthersChange) callbacks.onHideOthersChange(els.hideOthersChk.checked);
    });

    els.ringsChk.addEventListener("change", function () {
      if (callbacks.onRingsToggle) callbacks.onRingsToggle(els.ringsChk.checked);
    });

    els.minimizeInfoBtn.addEventListener("click", function () {
      els.infoPanel.classList.remove("visible");
      els.infoMinimizedTab.classList.remove("hidden");
    });

    els.infoMinimizedTab.addEventListener("click", function () {
      els.infoMinimizedTab.classList.add("hidden");
      els.infoPanel.classList.add("visible");
    });

    els.closeBtn.addEventListener("click", function () {
      if (callbacks.onCloseInfo) callbacks.onCloseInfo();
    });
  }

  function updateClock(simDate) {
    const str = formatUtcDateTime(simDate);
    if (str === lastClockStr) return;
    lastClockStr = str;
    if (els.utcClock) {
      els.utcClock.textContent = str;
    }
    if (els.utcClockCollapsed) {
      els.utcClockCollapsed.textContent = str;
    }
  }

  function setApiReachable(reachable) {
    if (reachable) {
      apiNoticeText = "";
    } else {
      apiNoticeText = "Model API not reachable. Start the Python server.";
      noticesCollapsed = false;
    }
    renderNotices();
  }

  function setLoaderNotice(text) {
    loaderNoticeText = text || "";
    if (loaderNoticeText) {
      noticesCollapsed = false;
    }
    renderNotices();
  }

  function setDataMessages(statusText, errorText, options) {
    if (els.dataStatus) {
      els.dataStatus.textContent = statusText || "";
      els.dataStatus.style.display = statusText ? "inline" : "none";
    }

    dataNoticeItems = [];
    if (errorText) {
      dataNoticeItems.push({ text: errorText, type: "error" });
      noticesCollapsed = false;
    }
    if (options && options.warningText) {
      dataNoticeItems.push({ text: options.warningText, type: "warn" });
      noticesCollapsed = false;
    }
    if (options && options.infoText) {
      dataNoticeItems.push({ text: options.infoText, type: "info" });
      noticesCollapsed = false;
    }
    renderNotices();
  }

  function updateClassifyingDisplay() {
    if (!els.classifyingCount) return;
    if (classifyingLabel && classifyingTotal <= 0) {
      els.classifyingCount.textContent = classifyingLabel;
      return;
    }

    const totalNum = Math.max(0, classifyingTotal);
    const doneNum = Math.min(Math.max(0, classifyingDone), totalNum);
    els.classifyingCount.textContent =
      doneNum.toLocaleString() + " / " + totalNum.toLocaleString() + " objects";
  }

  function setClassifyingState(active, done, total, label) {
    const disabled = Boolean(active);
    if (els.uploadBtn) els.uploadBtn.disabled = disabled;
    if (els.addSatBtn) els.addSatBtn.disabled = disabled;
    if (els.resetBtn) els.resetBtn.disabled = disabled;

    if (!els.classifyingCard || !els.classifyingCount) return;
    if (!active) {
      classifyingDone = 0;
      classifyingTotal = 0;
      classifyingLabel = "";
      els.classifyingCard.classList.add("hidden");
      return;
    }

    classifyingDone = typeof done === "number" ? done : 0;
    classifyingTotal = typeof total === "number" ? total : 0;
    classifyingLabel = label || "";

    updateClassifyingDisplay();
    els.classifyingCard.classList.remove("hidden");
  }

  function updatePredictionSection(sat) {
    if (!sat) return;
    if (sat.isReferenceIss) {
      els.infoPredProb.textContent = "Reference object: not classified by the model";
      els.infoPredProb.className = "pred-line pred-iss";
      els.infoPredClass.textContent = "";
      els.infoPredClass.classList.add("hidden");
      return;
    }

    els.infoPredProb.className = "pred-line";
    els.infoPredClass.classList.remove("hidden");

    if (sat.pred === 1 || sat.pred === 0) {
      const pct = Math.round(sat.pDebris * 100);
      els.infoPredProb.textContent = "Debris-likeness: " + pct + "%";
      els.infoPredClass.textContent =
        "Class: " + (sat.pred === 1 ? "Debris-like" : "Active-like");
      els.infoPredClass.className =
        "pred-line " + (sat.pred === 1 ? "pred-debris" : "pred-active");
    } else {
      els.infoPredProb.textContent = "Debris-likeness: \u2014";
      els.infoPredProb.className = "pred-line pred-neutral";
      els.infoPredClass.textContent = "";
      els.infoPredClass.classList.add("hidden");
    }
  }

  function showSatelliteInfo(sat, simDate) {
    if (!sat) {
      hideSatelliteInfo();
      return;
    }

    els.infoName.textContent = sat.name;
    els.infoTabName.textContent = sat.name;
    els.infoNorad.textContent = "NORAD " + sat.noradId;

    els.infoInc.textContent = sat.inclinationDeg.toFixed(2) + "\u00B0";
    els.infoEcc.textContent = sat.eccentricity.toFixed(5);
    els.infoPeriod.textContent = sat.periodMin.toFixed(1) + " min";
    els.infoApogeePerigee.textContent =
      Math.round(sat.apogeeKm).toLocaleString() + " / " + Math.round(sat.perigeeKm).toLocaleString() + " km";
    els.infoEpochAge.textContent = formatEpochAge(sat.epochMs, simDate.getTime());

    if (els.hideOthersWrap) {
      els.hideOthersWrap.classList.remove("hidden");
    }

    lastAltStr = "";
    lastSpeedStr = "";
    lastLatStr = "";
    lastLonStr = "";
    updatePredictionSection(sat);
    updateLiveSatelliteInfo(sat, true);

    els.infoMinimizedTab.classList.add("hidden");
    els.infoPanel.classList.add("visible");
    renderDataTable();
  }

  function updateLiveSatelliteInfo(sat, force) {
    if (!sat || (!force && !els.infoPanel.classList.contains("visible"))) return;

    const altStr = Math.round(sat.heightKm).toLocaleString() + " km";
    if (altStr !== lastAltStr) {
      lastAltStr = altStr;
      els.infoAlt.textContent = altStr;
    }

    const speedStr =
      sat.speedKmS.toFixed(2) + " km/s (" + Math.round(sat.speedKmH).toLocaleString() + " km/h)";
    if (speedStr !== lastSpeedStr) {
      lastSpeedStr = speedStr;
      els.infoSpeed.textContent = speedStr;
    }

    const latDir = sat.latDeg >= 0 ? "N" : "S";
    const lonDir = sat.lonDeg >= 0 ? "E" : "W";
    const latStr = Math.abs(sat.latDeg).toFixed(2) + "\u00B0 " + latDir;
    const lonStr = Math.abs(sat.lonDeg).toFixed(2) + "\u00B0 " + lonDir;
    if (latStr !== lastLatStr) {
      lastLatStr = latStr;
      els.infoLat.textContent = latStr;
    }
    if (lonStr !== lastLonStr) {
      lastLonStr = lonStr;
      els.infoLon.textContent = lonStr;
    }
  }

  function hideSatelliteInfo() {
    lastAltStr = "";
    lastSpeedStr = "";
    lastLatStr = "";
    lastLonStr = "";
    els.infoPanel.classList.remove("visible");
    els.infoMinimizedTab.classList.add("hidden");
    if (els.hideOthersWrap) {
      els.hideOthersWrap.classList.add("hidden");
    }
    if (els.hideOthersChk) {
      els.hideOthersChk.checked = false;
    }
    renderDataTable();
  }

  return {
    init: init,
    updateClock: updateClock,
    updateFilterCounts: updateFilterCounts,
    renderDataTable: renderDataTable,
    setApiReachable: setApiReachable,
    setLoaderNotice: setLoaderNotice,
    setDataMessages: setDataMessages,
    setClassifyingState: setClassifyingState,
    updatePredictionSection: updatePredictionSection,
    showSatelliteInfo: showSatelliteInfo,
    updateLiveSatelliteInfo: updateLiveSatelliteInfo,
    hideSatelliteInfo: hideSatelliteInfo
  };
})();
