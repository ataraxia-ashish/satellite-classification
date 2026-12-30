/* ==========================================================================
   Local GP CSV Loader, Validator, Seeded Default Picker & Model API Client
   - Loads default objects only from local static CSV files in /public/data/
   - Parses and validates uploaded CelesTrak GP CSV files (LEO only)
   - Calls GET /api/health and POST /api/predict (batches of up to 50000) on Python API
   ========================================================================== */

window.SAT = window.SAT || {};

window.SAT.data = (function () {
  "use strict";

  const cfg = window.SAT.config;

  // Deterministic PRNG (Mulberry32) seeded with DEFAULT_SEED = 42
  function createSeededRng(seed) {
    let a = seed >>> 0;
    return function () {
      let t = (a += 0x6d2b79f5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Pick n distinct items deterministically using Fisher-Yates partial shuffle
  function pickSeededRandom(items, n, rng) {
    const copy = items.slice();
    const count = Math.min(n, copy.length);
    for (let i = 0; i < count; i++) {
      const j = i + Math.floor(rng() * (copy.length - i));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy.slice(0, count);
  }

  function detectDelimiterAndHeaderPreview(text) {
    const clean = String(text || "").replace(/^\uFEFF/, "");
    let inQuotes = false;
    let firstLine = "";
    for (let i = 0; i < clean.length; i++) {
      const ch = clean.charAt(i);
      if (ch === '"') {
        inQuotes = !inQuotes;
        firstLine += ch;
      } else if ((ch === "\n" || ch === "\r") && !inQuotes) {
        if (firstLine.trim().length > 0) break;
      } else {
        firstLine += ch;
      }
    }

    const candidates = [",", ";", "\t"];
    let bestDelim = ",";
    let bestCount = -1;
    let q = false;
    const counts = { ",": 0, ";": 0, "\t": 0 };

    for (let i = 0; i < firstLine.length; i++) {
      const ch = firstLine.charAt(i);
      if (ch === '"') {
        q = !q;
      } else if (!q && counts[ch] !== undefined) {
        counts[ch] += 1;
      }
    }

    for (let c = 0; c < candidates.length; c++) {
      const d = candidates[c];
      if (counts[d] > bestCount) {
        bestCount = counts[d];
        bestDelim = d;
      }
    }

    const labelMap = {
      ",": "comma (,)",
      ";": "semicolon (;)",
      "\t": "tab (\\t)"
    };

    return {
      cleanText: clean,
      delimiter: bestDelim,
      delimiterLabel: labelMap[bestDelim] || bestDelim,
      headerPreview: firstLine.trim().slice(0, 120)
    };
  }

  // Parse CSV/DSV text supporting BOM, auto-detected delimiter (comma/semicolon/tab),
  // extra whitespace trimming, and case-insensitive header matching.
  function parseCsvText(text) {
    const meta = detectDelimiterAndHeaderPreview(text);
    const clean = meta.cleanText;
    const delim = meta.delimiter;

    const lines = [];
    let cur = "";
    let inQuotes = false;
    let row = [];

    for (let i = 0; i < clean.length; i++) {
      const ch = clean.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < clean.length && clean.charAt(i + 1) === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === delim) {
        row.push(cur);
        cur = "";
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && i + 1 < clean.length && clean.charAt(i + 1) === "\n") {
          i++;
        }
        row.push(cur);
        if (row.length > 1 || (row.length === 1 && row[0].trim() !== "")) {
          lines.push(row);
        }
        row = [];
        cur = "";
      } else {
        cur += ch;
      }
    }

    if (cur.length > 0 || row.length > 0) {
      row.push(cur);
      if (row.length > 1 || (row.length === 1 && row[0].trim() !== "")) {
        lines.push(row);
      }
    }

    if (lines.length === 0) {
      return {
        headers: [],
        rawHeaders: [],
        rows: [],
        rawRows: [],
        delimiter: delim,
        delimiterLabel: meta.delimiterLabel,
        headerPreview: meta.headerPreview
      };
    }

    // Preserve trimmed header names for backend payload & uppercase for case-insensitive lookup
    const rawHeaders = lines[0].map(function (h) {
      return h.replace(/^\uFEFF/, "").trim();
    });
    const headers = rawHeaders.map(function (h) {
      return h.toUpperCase();
    });

    const rows = [];
    const rawRows = [];
    for (let r = 1; r < lines.length; r++) {
      const cells = lines[r];
      const obj = {};
      const rawObj = {};
      for (let c = 0; c < headers.length; c++) {
        if (!headers[c]) continue;
        const val = cells[c] !== undefined ? cells[c].trim() : "";
        obj[headers[c]] = val;
        rawObj[rawHeaders[c]] = val;
      }
      rows.push(obj);
      rawRows.push(rawObj);
    }

    return {
      headers: headers,
      rawHeaders: rawHeaders,
      rows: rows,
      rawRows: rawRows,
      delimiter: delim,
      delimiterLabel: meta.delimiterLabel,
      headerPreview: meta.headerPreview
    };
  }

  // Format TLE exponential field: " 12345-4" (8 chars)
  function formatTleExp(val) {
    if (!val || !isFinite(val) || val === 0) return " 00000-0";
    const sign = val < 0 ? "-" : " ";
    const absVal = Math.abs(val);
    let exp = Math.floor(Math.log10(absVal)) + 1;
    let mant = Math.round((absVal / Math.pow(10, exp)) * 100000);
    if (mant >= 100000) {
      mant = 10000;
      exp += 1;
    }
    if (exp < -9 || exp > 9) return " 00000-0";
    const expSign = exp >= 0 ? "+" : "-";
    return sign + String(mant).padStart(5, "0") + expSign + String(Math.abs(exp));
  }

  // Format first derivative of mean motion (10 chars)
  function formatNdot(val) {
    if (!val || !isFinite(val)) val = 0;
    const sign = val < 0 ? "-" : " ";
    let frac = Math.abs(val).toFixed(8);
    if (parseFloat(frac) >= 1) frac = "0.99999999";
    return sign + frac.slice(1).padStart(9, "0");
  }

  function tleChecksum(line68) {
    let sum = 0;
    for (let i = 0; i < line68.length; i++) {
      const ch = line68.charAt(i);
      if (ch >= "0" && ch <= "9") {
        sum += parseInt(ch, 10);
      } else if (ch === "-") {
        sum += 1;
      }
    }
    return String(sum % 10);
  }

  function formatNorad5(id) {
    const num = parseInt(id, 10) || 0;
    if (num < 100000) return String(num).padStart(5, "0");
    const alpha = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    const lead = Math.floor((num - 100000) / 10000);
    const rem = num % 10000;
    const prefix = alpha.charAt(lead) || "Z";
    return prefix + String(rem).padStart(4, "0");
  }

  function gpRowToTle(gp) {
    const norad5 = formatNorad5(gp.NORAD_CAT_ID);
    const cls = (gp.CLASSIFICATION_TYPE || "U").charAt(0);

    let intl = "        ";
    if (gp.OBJECT_ID && typeof gp.OBJECT_ID === "string") {
      const m = gp.OBJECT_ID.match(/^(\d{4})-(\d{3})(.*)$/);
      if (m) {
        intl = (m[1].slice(2) + m[2] + (m[3] || "")).slice(0, 8).padEnd(8, " ");
      }
    }

    let epochStr = String(gp.EPOCH || "");
    if (epochStr && !epochStr.endsWith("Z") && !epochStr.includes("+")) {
      epochStr += "Z";
    }
    const epochDate = new Date(epochStr);
    if (isNaN(epochDate.getTime())) return null;

    const year = epochDate.getUTCFullYear();
    const yy = String(year % 100).padStart(2, "0");
    const yearStart = Date.UTC(year, 0, 1);
    const doy = (epochDate.getTime() - yearStart) / 86400000 + 1;
    const doyStr = doy.toFixed(8).padStart(12, "0");

    const ndot = formatNdot(gp.MEAN_MOTION_DOT);
    const nddot = formatTleExp(gp.MEAN_MOTION_DDOT || 0);
    const bstar = formatTleExp(gp.BSTAR);
    const ephem = String(gp.EPHEMERIS_TYPE || 0).charAt(0);
    const elset = String(Math.min(9999, parseInt(gp.ELEMENT_SET_NO, 10) || 999)).padStart(4, " ");

    const l1Body =
      "1 " + norad5 + cls + " " + intl + " " + yy + doyStr +
      " " + ndot + " " + nddot + " " + bstar + " " + ephem + " " + elset;
    const line1 = l1Body + tleChecksum(l1Body);

    const inc = gp.INCLINATION.toFixed(4).padStart(8, " ");
    const raan = gp.RA_OF_ASC_NODE.toFixed(4).padStart(8, " ");
    const eccVal = Math.min(0.9999999, Math.max(0, gp.ECCENTRICITY));
    const ecc = String(Math.round(eccVal * 1e7)).padStart(7, "0");
    const argp = gp.ARG_OF_PERICENTER.toFixed(4).padStart(8, " ");
    const ma = gp.MEAN_ANOMALY.toFixed(4).padStart(8, " ");
    const mm = gp.MEAN_MOTION.toFixed(8).padStart(11, " ");
    const rev = String(Math.min(99999, parseInt(gp.REV_AT_EPOCH, 10) || 0)).padStart(5, " ");

    const l2Body =
      "2 " + norad5 + " " + inc + " " + raan + " " + ecc +
      " " + argp + " " + ma + " " + mm + rev;
    const line2 = l2Body + tleChecksum(l2Body);

    return { line1: line1, line2: line2, epochMs: epochDate.getTime() };
  }

  function computeOrbitalMetadata(meanMotionRevPerDay, eccentricity) {
    const mm = Math.max(0.05, meanMotionRevPerDay || 1);
    const periodMin = 1440 / mm;
    const nRadSec = (mm * 2 * Math.PI) / 86400;
    const semiMajorAxisKm = Math.pow(cfg.MU / (nRadSec * nRadSec), 1 / 3);
    const apogeeKm = semiMajorAxisKm * (1 + eccentricity) - cfg.EARTH_RADIUS_KM;
    const perigeeKm = semiMajorAxisKm * (1 - eccentricity) - cfg.EARTH_RADIUS_KM;

    let orbitClass = "LEO";
    if (eccentricity >= 0.25) orbitClass = "HEO";
    else if (meanMotionRevPerDay <= 11.25) orbitClass = "MEO";

    return {
      periodMin: periodMin,
      apogeeKm: apogeeKm,
      perigeeKm: perigeeKm,
      orbitClass: orbitClass
    };
  }

  function parseStrictNumber(raw) {
    if (raw === undefined || raw === null) return NaN;
    const s = String(raw).trim();
    if (s === "") return NaN;
    const num = Number(s);
    return isFinite(num) ? num : NaN;
  }

  /**
   * Validate raw GP CSV row and convert to satellite object.
   * OBJECT_NAME is optional. Never fills fake/default values for missing required fields.
   * Returns { sat } or { reason: "non_leo" | "invalid" }.
   */
  function parseAndValidateRow(rawRow, options) {
    const isRefIss = Boolean(options && options.isReferenceIss);
    const enforceLeo = Boolean(options && options.enforceLeo);
    const rawPayload = options && options.rawRow ? options.rawRow : null;
    const rawColumns = options && options.rawColumns ? options.rawColumns : null;

    const rawName = rawRow.OBJECT_NAME !== undefined && rawRow.OBJECT_NAME !== null
      ? String(rawRow.OBJECT_NAME).trim()
      : "";
    const noradNum = parseStrictNumber(rawRow.NORAD_CAT_ID);
    const meanMotion = parseStrictNumber(rawRow.MEAN_MOTION);
    const eccentricity = parseStrictNumber(rawRow.ECCENTRICITY);
    const inclination = parseStrictNumber(rawRow.INCLINATION);
    const raan = parseStrictNumber(rawRow.RA_OF_ASC_NODE);
    const argp = parseStrictNumber(rawRow.ARG_OF_PERICENTER);
    const meanAnomaly = parseStrictNumber(rawRow.MEAN_ANOMALY);
    const bstar = parseStrictNumber(rawRow.BSTAR);
    const meanMotionDot = parseStrictNumber(rawRow.MEAN_MOTION_DOT);

    // Must have valid numeric orbit columns & NORAD_CAT_ID to draw orbit
    if (
      !Number.isInteger(noradNum) ||
      noradNum <= 0 ||
      isNaN(meanMotion) ||
      meanMotion <= 0 ||
      isNaN(eccentricity) ||
      eccentricity < 0 ||
      eccentricity >= 1 ||
      isNaN(inclination) ||
      isNaN(raan) ||
      isNaN(argp) ||
      isNaN(meanAnomaly)
    ) {
      return { reason: "invalid" };
    }

    // Track whether the 5 required model columns are strictly present and numeric
    const modelEligible =
      Number.isInteger(noradNum) &&
      noradNum > 0 &&
      !isNaN(meanMotion) &&
      meanMotion > 0 &&
      !isNaN(eccentricity) &&
      eccentricity >= 0 &&
      eccentricity < 1 &&
      !isNaN(bstar) &&
      !isNaN(meanMotionDot);

    if (!modelEligible) {
      return { reason: "invalid" };
    }

    // Validate epoch
    let epochStr = String(rawRow.EPOCH || "").trim();
    if (!epochStr) return { reason: "invalid" };
    if (!epochStr.endsWith("Z") && !epochStr.includes("+")) epochStr += "Z";
    if (isNaN(Date.parse(epochStr))) return { reason: "invalid" };

    // Optional strict LEO filter (used only for picking the default 20-object LEO sample)
    if (enforceLeo && !(meanMotion > cfg.LEO_MIN_MEAN_MOTION && eccentricity < cfg.LEO_MAX_ECCENTRICITY)) {
      return { reason: "non_leo" };
    }

    const displayName = rawName || ("NORAD " + noradNum);

    const gpObj = {
      OBJECT_NAME: displayName,
      OBJECT_ID: rawRow.OBJECT_ID || "",
      EPOCH: rawRow.EPOCH,
      MEAN_MOTION: meanMotion,
      ECCENTRICITY: eccentricity,
      INCLINATION: inclination,
      RA_OF_ASC_NODE: raan,
      ARG_OF_PERICENTER: argp,
      MEAN_ANOMALY: meanAnomaly,
      EPHEMERIS_TYPE: parseStrictNumber(rawRow.EPHEMERIS_TYPE) || 0,
      CLASSIFICATION_TYPE: (rawRow.CLASSIFICATION_TYPE || "U").trim() || "U",
      NORAD_CAT_ID: noradNum,
      ELEMENT_SET_NO: parseStrictNumber(rawRow.ELEMENT_SET_NO) || 999,
      REV_AT_EPOCH: parseStrictNumber(rawRow.REV_AT_EPOCH) || 0,
      BSTAR: bstar,
      MEAN_MOTION_DOT: meanMotionDot,
      MEAN_MOTION_DDOT: parseStrictNumber(rawRow.MEAN_MOTION_DDOT) || 0
    };

    try {
      let satrec = null;
      let epochMs = Date.parse(epochStr);

      if (typeof satellite.json2satrec === "function") {
        satrec = satellite.json2satrec(gpObj);
      } else {
        const tle = gpRowToTle(gpObj);
        if (!tle) return { reason: "invalid" };
        satrec = satellite.twoline2satrec(tle.line1, tle.line2);
        epochMs = tle.epochMs;
      }

      if (!satrec || satrec.error) return { reason: "invalid" };

      const meta = computeOrbitalMetadata(meanMotion, eccentricity);

      // Build untouched raw row payload using original trimmed CSV headers (no fake values)
      let rowForBackend = {};
      let colsForBackend = [];
      if (rawPayload && rawColumns && rawColumns.length > 0) {
        rowForBackend = rawPayload;
        colsForBackend = rawColumns.slice();
      } else {
        colsForBackend = cfg.REQUIRED_CSV_COLUMNS.slice();
        if (rawName) colsForBackend.unshift("OBJECT_NAME");
        for (let c = 0; c < colsForBackend.length; c++) {
          const colName = colsForBackend[c];
          rowForBackend[colName] = rawRow[colName] !== undefined ? String(rawRow[colName]).trim() : "";
        }
      }

      return {
        sat: {
          noradId: noradNum,
          name: displayName,
          searchKey: (displayName + " " + noradNum).toLowerCase(),
          orbitClass: meta.orbitClass,
          isReferenceIss: isRefIss,
          isFavorite: isRefIss || noradNum === cfg.ISS_NORAD_ID,
          modelEligible: modelEligible && meta.apogeeKm <= cfg.LEO_MAX_APOGEE_KM,
          rawRow: rowForBackend,
          rawColumns: colsForBackend,
          // Model prediction fields (populated only by backend /api/predict "pred" & "p")
          pred: null,
          pDebris: null,
          predStatus: null,
          predNote: "",
          modelName: null,
          colorHex: isRefIss ? cfg.COLORS.ISS : cfg.COLORS.NEUTRAL,
          // Orbital elements & SGP4 runtime state
          inclinationDeg: inclination,
          eccentricity: eccentricity,
          periodMin: meta.periodMin,
          apogeeKm: meta.apogeeKm,
          perigeeKm: meta.perigeeKm,
          epochMs: epochMs,
          satrec: satrec,
          visible: true,
          decayed: false,
          posUnits: { x: 0, y: 0, z: 0 },
          velUnitsPerSec: { x: 0, y: 0, z: 0 },
          speedKmS: 0,
          speedKmH: 0,
          heightKm: 0,
          latDeg: 0,
          lonDeg: 0
        }
      };
    } catch (e) {
      return { reason: "invalid" };
    }
  }

  function findMissingColumns(headers) {
    const set = new Set(headers);
    const missing = [];
    for (let i = 0; i < cfg.REQUIRED_CSV_COLUMNS.length; i++) {
      const col = cfg.REQUIRED_CSV_COLUMNS[i];
      if (!set.has(col)) missing.push(col);
    }
    return missing;
  }

  function formatCsvError(filename, parsed, detail) {
    const delim = parsed && parsed.delimiterLabel ? parsed.delimiterLabel : "unknown";
    const preview = parsed && parsed.headerPreview ? parsed.headerPreview : "(empty)";
    return (
      filename + ": " + detail +
      " [delimiter: " + delim + "; header: \"" + preview + "\"]"
    );
  }

  // Fetch a local static CSV file from /data/ (Vite publicDir) or /public/data/
  async function fetchLocalCsv(filename) {
    const candidates = ["data/" + filename, "public/data/" + filename];
    for (let i = 0; i < candidates.length; i++) {
      try {
        const resp = await fetch(candidates[i]);
        if (resp.ok) {
          const ct = (resp.headers.get("content-type") || "").toLowerCase();
          const text = await resp.text();
          // Ignore SPA HTML fallback pages when file is missing
          if (
            ct.indexOf("text/html") !== -1 ||
            /^\s*<!doctype\s+html/i.test(text) ||
            /^\s*<html[\s>]/i.test(text)
          ) {
            continue;
          }
          return { ok: true, text: text };
        }
      } catch (e) {
        // Try next candidate
      }
    }
    return { ok: false, text: "" };
  }

  /**
   * Build the default object set using DEFAULT_SEED = 42:
   * - Embedded ISS (NORAD 25544, own reference category, always loaded)
   * - Up to 10 random LEO debris rows (OBJECT_NAME contains "DEB") from the 4 debris CSVs
   * - Up to 10 random LEO active rows from gp_active.csv (excluding NORAD 25544) if present
   * A failed/missing file never stops the debris files or ISS from loading.
   */
  async function loadDefaultDataset() {
    const rng = createSeededRng(cfg.DEFAULT_SEED);
    const errors = [];

    // Always build embedded ISS first (not read from gp_active.csv)
    const issParsed = parseAndValidateRow(cfg.ISS_GP_DATA, { isReferenceIss: true });
    const issSat = issParsed.sat || null;

    // 1. Load 4 debris CSV files
    const debrisPool = [];
    const seenDebrisIds = new Set();

    const debrisResults = await Promise.all(
      cfg.DEFAULT_DEBRIS_FILES.map(function (fname) {
        return fetchLocalCsv(fname).then(function (res) {
          return { fname: fname, res: res };
        });
      })
    );

    for (let f = 0; f < debrisResults.length; f++) {
      const item = debrisResults[f];
      if (!item.res.ok) {
        errors.push("Missing local file: " + item.fname);
        continue;
      }
      const parsed = parseCsvText(item.res.text);
      const missing = findMissingColumns(parsed.headers);
      if (missing.length > 0) {
        errors.push(
          formatCsvError(item.fname, parsed, "missing columns (" + missing.join(", ") + ")")
        );
        continue;
      }
      for (let r = 0; r < parsed.rows.length; r++) {
        const row = parsed.rows[r];
        const objName = (row.OBJECT_NAME || "").toUpperCase();
        if (objName.indexOf("DEB") === -1) continue;
        const validated = parseAndValidateRow(row, {
          enforceLeo: true,
          rawRow: parsed.rawRows[r],
          rawColumns: parsed.rawHeaders
        });
        if (
          validated.sat &&
          validated.sat.noradId !== cfg.ISS_NORAD_ID &&
          !seenDebrisIds.has(validated.sat.noradId)
        ) {
          seenDebrisIds.add(validated.sat.noradId);
          debrisPool.push(validated.sat);
        }
      }
    }

    // 2. Load gp_active.csv (excluding NORAD 25544); missing file does not block ISS or debris
    const activePool = [];
    const seenActiveIds = new Set();

    const activeRes = await fetchLocalCsv(cfg.DEFAULT_ACTIVE_FILE);
    if (!activeRes.ok) {
      errors.push("Missing local file: " + cfg.DEFAULT_ACTIVE_FILE + " (loaded ISS + debris sample).");
    } else {
      const parsedActive = parseCsvText(activeRes.text);
      const missingActive = findMissingColumns(parsedActive.headers);
      if (missingActive.length > 0) {
        errors.push(
          formatCsvError(
            cfg.DEFAULT_ACTIVE_FILE,
            parsedActive,
            "missing columns (" + missingActive.join(", ") + ")"
          )
        );
      } else {
        for (let r = 0; r < parsedActive.rows.length; r++) {
          const row = parsedActive.rows[r];
          const noradId = parseStrictNumber(row.NORAD_CAT_ID);
          if (noradId === cfg.ISS_NORAD_ID) continue;

          const objName = (row.OBJECT_NAME || "").toUpperCase();
          if (objName.indexOf("DEB") !== -1) continue;

          const validated = parseAndValidateRow(row, {
            enforceLeo: true,
            rawRow: parsedActive.rawRows[r],
            rawColumns: parsedActive.rawHeaders
          });
          if (validated.sat && !seenActiveIds.has(validated.sat.noradId)) {
            seenActiveIds.add(validated.sat.noradId);
            activePool.push(validated.sat);
          }
        }
      }
    }

    const pickedDebris = pickSeededRandom(debrisPool, 10, rng);
    const pickedActive = pickSeededRandom(activePool, 10, rng);
    const combined = pickedDebris.concat(pickedActive);
    if (issSat) {
      combined.push(issSat);
    }

    return {
      satellites: combined,
      issSat: issSat,
      errorText: errors.join(" ")
    };
  }

  /**
   * Parse and validate a user-uploaded CelesTrak GP CSV file.
   */
  function parseUploadedCsv(csvText, fileName) {
    const label = fileName || "uploaded CSV";
    const parsed = parseCsvText(csvText);
    if (parsed.headers.length === 0) {
      return {
        error: formatCsvError(label, parsed, "file is empty or unreadable")
      };
    }

    const missing = findMissingColumns(parsed.headers);
    if (missing.length > 0) {
      return {
        error: formatCsvError(label, parsed, "missing required columns (" + missing.join(", ") + ")")
      };
    }

    const satellites = [];
    const seenIds = new Set();
    let totalRows = 0;
    let skippedInvalid = 0;
    let aboveLeoCount = 0;

    for (let i = 0; i < parsed.rows.length; i++) {
      const row = parsed.rows[i];
      totalRows += 1;

      const res = parseAndValidateRow(row, {
        enforceLeo: false,
        rawRow: parsed.rawRows[i],
        rawColumns: parsed.rawHeaders
      });
      if (res.sat) {
        if (!seenIds.has(res.sat.noradId)) {
          seenIds.add(res.sat.noradId);
          satellites.push(res.sat);
          if (res.sat.apogeeKm > cfg.LEO_MAX_APOGEE_KM) {
            aboveLeoCount += 1;
          }
        }
      } else {
        skippedInvalid += 1;
      }
    }

    if (satellites.length === 0) {
      return {
        error: formatCsvError(
          label,
          parsed,
          "no valid rows found (" + totalRows + " rows: " +
          skippedInvalid + " invalid). Keeping previous view"
        )
      };
    }

    const parts = ["Loaded " + satellites.length + " of " + totalRows + " objects from " + label + "."];
    if (skippedInvalid > 0) {
      parts.push(skippedInvalid + " skipped: empty or non-numeric required values.");
    }
    if (aboveLeoCount > 0) {
      parts.push(aboveLeoCount + " above 2000 km apogee (not classified by LEO model).");
    }

    return {
      satellites: satellites,
      summaryMessage: parts.join(" "),
      hasSkippedWarnings: skippedInvalid > 0 || aboveLeoCount > 0
    };
  }

  /**
   * Validate and create a single manually added satellite object.
   * Uses the same required/optional fields and rules as CSV upload (OBJECT_NAME optional).
   */
  function createAddedSatellite(fields, existingSatellites) {
    const noradNum = parseStrictNumber(fields.NORAD_CAT_ID);
    if (!Number.isInteger(noradNum) || noradNum <= 0) {
      return { error: "NORAD ID must be a positive whole number." };
    }

    if (Array.isArray(existingSatellites)) {
      for (let i = 0; i < existingSatellites.length; i++) {
        if (existingSatellites[i].noradId === noradNum) {
          return { error: "NORAD ID " + noradNum + " is already in the loaded set." };
        }
      }
    }

    let epochStr = String(fields.EPOCH || "").trim();
    if (!epochStr) {
      return { error: "EPOCH is required (e.g. 2026-12-08T20:58:27Z)." };
    }
    const epochCheck = (!epochStr.endsWith("Z") && !epochStr.includes("+")) ? epochStr + "Z" : epochStr;
    if (isNaN(Date.parse(epochCheck))) {
      return { error: "EPOCH must be a valid ISO UTC date/time." };
    }

    const numericChecks = [
      { key: "MEAN_MOTION", label: "MEAN_MOTION", minExclusive: 0 },
      { key: "ECCENTRICITY", label: "ECCENTRICITY", minInclusive: 0, maxExclusive: 1 },
      { key: "BSTAR", label: "BSTAR" },
      { key: "MEAN_MOTION_DOT", label: "MEAN_MOTION_DOT" },
      { key: "INCLINATION", label: "INCLINATION", minInclusive: 0, maxInclusive: 180 },
      { key: "RA_OF_ASC_NODE", label: "RA_OF_ASC_NODE" },
      { key: "ARG_OF_PERICENTER", label: "ARG_OF_PERICENTER" },
      { key: "MEAN_ANOMALY", label: "MEAN_ANOMALY" }
    ];

    for (let i = 0; i < numericChecks.length; i++) {
      const chk = numericChecks[i];
      const val = parseStrictNumber(fields[chk.key]);
      if (isNaN(val)) {
        return { error: chk.label + " is required and must be a valid number." };
      }
      if (chk.minExclusive !== undefined && val <= chk.minExclusive) {
        return { error: chk.label + " must be greater than " + chk.minExclusive + "." };
      }
      if (chk.minInclusive !== undefined && val < chk.minInclusive) {
        return { error: chk.label + " must be at least " + chk.minInclusive + "." };
      }
      if (chk.maxExclusive !== undefined && val >= chk.maxExclusive) {
        return { error: chk.label + " must be less than " + chk.maxExclusive + "." };
      }
      if (chk.maxInclusive !== undefined && val > chk.maxInclusive) {
        return { error: chk.label + " must be at most " + chk.maxInclusive + "." };
      }
    }

    const rawCols = cfg.REQUIRED_CSV_COLUMNS.slice();
    const rawObj = {};
    const optName = String(fields.OBJECT_NAME || "").trim();
    if (optName) {
      rawCols.unshift("OBJECT_NAME");
      rawObj.OBJECT_NAME = optName;
    }
    for (let i = 0; i < cfg.REQUIRED_CSV_COLUMNS.length; i++) {
      const col = cfg.REQUIRED_CSV_COLUMNS[i];
      rawObj[col] = String(fields[col] !== undefined ? fields[col] : "").trim();
    }

    const res = parseAndValidateRow(fields, {
      enforceLeo: false,
      rawRow: rawObj,
      rawColumns: rawCols
    });
    if (!res.sat) {
      return { error: "Orbital elements could not be propagated by SGP4. Check values." };
    }

    return { sat: res.sat };
  }

  /**
   * Health check against Python Model API: GET {API_BASE_URL}/api/health
   */
  async function checkApiHealth() {
    try {
      const resp = await fetch(cfg.API_BASE_URL + "/api/health");
      return resp.ok;
    } catch (e) {
      return false;
    }
  }

  function clearPredictionFields(sat) {
    if (!sat) return;
    if (sat.isReferenceIss) {
      sat.pred = null;
      sat.pDebris = null;
      sat.predStatus = null;
      sat.predNote = "";
      sat.modelName = null;
      sat.colorHex = cfg.COLORS.ISS;
      return;
    }
    sat.pred = null;
    sat.pDebris = null;
    sat.predStatus = null;
    sat.predNote = "";
    sat.modelName = null;
    sat.colorHex = cfg.COLORS.NEUTRAL;
  }

  /**
   * Request predictions from Python Model API: POST {API_BASE_URL}/api/predict
   * Body: { "sats": [ {row}, ... ], "columns": [...] }
   * Response: { "model", "count", "results": { "<NORAD_CAT_ID>": { "p", "pred", "status", "note" } } }
   * Sends batches of up to 50000. Never invents predictions.
   */
  async function fetchPredictions(satellites, onProgress) {
    if (!satellites || satellites.length === 0) {
      return { ok: true, model: null, apiError: null };
    }

    const classifiable = [];

    for (let i = 0; i < satellites.length; i++) {
      const sat = satellites[i];
      clearPredictionFields(sat);
      if (sat.isReferenceIss) continue;
      if (!sat.modelEligible || sat.apogeeKm > cfg.LEO_MAX_APOGEE_KM) continue;
      classifiable.push(sat);
    }

    if (classifiable.length === 0) {
      const healthy = await checkApiHealth();
      return { ok: healthy, model: null, apiError: null };
    }

    let modelName = null;
    if (typeof onProgress === "function") {
      onProgress(0, classifiable.length);
    }

    try {
      for (let start = 0; start < classifiable.length; start += cfg.PREDICT_BATCH_SIZE) {
        const batch = classifiable.slice(start, start + cfg.PREDICT_BATCH_SIZE);
        const colSet = new Set();
        const columns = [];
        for (let b = 0; b < batch.length; b++) {
          const cols = batch[b].rawColumns || [];
          for (let c = 0; c < cols.length; c++) {
            if (!colSet.has(cols[c])) {
              colSet.add(cols[c]);
              columns.push(cols[c]);
            }
          }
        }

        const payload = {
          sats: batch.map(function (s) {
            return s.rawRow;
          }),
          columns: columns
        };

        let data = null;
        let lastApiError = null;
        let lastNetworkError = false;

        for (let attempt = 0; attempt < 2; attempt++) {
          lastApiError = null;
          lastNetworkError = false;
          try {
            const resp = await fetch(cfg.API_BASE_URL + "/api/predict", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload)
            });

            if (!resp.ok) {
              let detail = "HTTP " + resp.status;
              try {
                const errJson = await resp.json();
                if (errJson && errJson.detail) {
                  detail = String(errJson.detail);
                }
              } catch (e) {
                // Keep HTTP status message
              }
              lastApiError = detail;
              continue;
            }

            data = await resp.json();
            break;
          } catch (e) {
            lastNetworkError = true;
          }
        }

        if (!data) {
          for (let i = 0; i < classifiable.length; i++) {
            clearPredictionFields(classifiable[i]);
          }
          if (lastNetworkError && !lastApiError) {
            return { ok: false, model: null, apiError: null };
          }
          return { ok: true, model: null, apiError: lastApiError || "Prediction request failed" };
        }

        if (data && data.model) modelName = data.model;

        const results = data && data.results && typeof data.results === "object"
          ? data.results
          : {};

        for (let b = 0; b < batch.length; b++) {
          const sat = batch[b];
          const item = results[String(sat.noradId)];
          if (!item) {
            clearPredictionFields(sat);
            continue;
          }

          if (
            item.status !== "REFUSED" &&
            (item.pred === 0 || item.pred === 1) &&
            typeof item.p === "number" &&
            isFinite(item.p)
          ) {
            sat.pred = item.pred;
            sat.pDebris = item.p;
            sat.predStatus = item.status || "OK";
            sat.predNote = item.note || "";
            sat.modelName = modelName;
            sat.colorHex = item.pred === 1 ? cfg.COLORS.DEBRIS_LIKE : cfg.COLORS.ACTIVE_LIKE;
          } else {
            sat.pred = null;
            sat.pDebris = null;
            sat.predStatus = item.status || null;
            sat.predNote = item.note || "";
            sat.modelName = null;
            sat.colorHex = cfg.COLORS.NEUTRAL;
          }
        }

        if (typeof onProgress === "function") {
          onProgress(Math.min(start + batch.length, classifiable.length), classifiable.length, true);
        }
      }

      return { ok: true, model: modelName, apiError: null };
    } catch (e) {
      for (let i = 0; i < classifiable.length; i++) {
        clearPredictionFields(classifiable[i]);
      }
      return { ok: false, model: null, apiError: null };
    }
  }

  return {
    loadDefaultDataset: loadDefaultDataset,
    parseUploadedCsv: parseUploadedCsv,
    createAddedSatellite: createAddedSatellite,
    checkApiHealth: checkApiHealth,
    clearPredictionFields: clearPredictionFields,
    fetchPredictions: fetchPredictions
  };
})();
