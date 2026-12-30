/* ==========================================================================
   Configuration & Shared Namespace (window.SAT)
   ========================================================================== */

const DEFAULT_SEED = 42;
const API_BASE_URL = "";

window.SAT = window.SAT || {};

window.SAT.config = {
  DEFAULT_SEED: DEFAULT_SEED,
  API_BASE_URL: API_BASE_URL,

  // Scale: 1 scene unit = 1000 km
  EARTH_RADIUS_KM: 6371,
  SCALE: 1 / 1000,
  EARTH_RADIUS: 6.371,
  MU: 398600.4418, // Earth standard gravitational parameter (km^3 / s^2)

  // Camera & Controls
  CAMERA_START_DISTANCE: 25,
  CAMERA_NEAR: 0.1,
  CAMERA_FAR: 1500,
  CONTROLS_MIN_DIST: 8.0,
  CONTROLS_MAX_DIST: 155,

  // Simulation time multipliers
  TIME_SPEEDS: [
    { label: "Pause", value: 0 },
    { label: "1x", value: 1 },
    { label: "10x", value: 10 },
    { label: "100x", value: 100 },
    { label: "1000x", value: 1000 }
  ],

  // Local static CelesTrak GP CSV datasets (served from /public/data/)
  DEFAULT_ACTIVE_FILE: "gp_active.csv",
  DEFAULT_DEBRIS_FILES: [
    "gp_cosmos-2251-debris.csv",
    "gp_fengyun-1c-debris.csv",
    "gp_iridium-33-debris.csv",
    "gp_cosmos-1408-debris.csv"
  ],
  ISS_NORAD_ID: 25544,

  // Embedded real ISS GP element set (epoch 2026-12-08 20:58:27 UTC)
  ISS_GP_DATA: {
    OBJECT_NAME: "ISS (ZARYA)",
    OBJECT_ID: "1998-067A",
    EPOCH: "2026-12-08T20:58:27.010272",
    MEAN_MOTION: 15.49795198,
    ECCENTRICITY: 0.0007275,
    INCLINATION: 51.6298,
    RA_OF_ASC_NODE: 155.5549,
    ARG_OF_PERICENTER: 109.318,
    MEAN_ANOMALY: 250.8597,
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: "U",
    NORAD_CAT_ID: 25544,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 59883,
    BSTAR: 0.00015276,
    MEAN_MOTION_DOT: 0.00008214,
    MEAN_MOTION_DDOT: 0
  },

  // Required CelesTrak GP CSV columns (OBJECT_NAME is optional)
  REQUIRED_MODEL_COLUMNS: [
    "NORAD_CAT_ID",
    "MEAN_MOTION",
    "ECCENTRICITY",
    "BSTAR",
    "MEAN_MOTION_DOT"
  ],
  REQUIRED_ORBIT_COLUMNS: [
    "INCLINATION",
    "RA_OF_ASC_NODE",
    "ARG_OF_PERICENTER",
    "MEAN_ANOMALY",
    "EPOCH"
  ],
  REQUIRED_CSV_COLUMNS: [
    "NORAD_CAT_ID",
    "MEAN_MOTION",
    "ECCENTRICITY",
    "BSTAR",
    "MEAN_MOTION_DOT",
    "INCLINATION",
    "RA_OF_ASC_NODE",
    "ARG_OF_PERICENTER",
    "MEAN_ANOMALY",
    "EPOCH"
  ],

  // LEO filter rules (model is trained on LEO only; apogee <= 2000 km)
  LEO_MIN_MEAN_MOTION: 11.25,
  LEO_MAX_ECCENTRICITY: 0.25,
  LEO_MAX_APOGEE_KM: 2000,

  // Model API batch size (2000 rows per request for progressive updates)
  PREDICT_BATCH_SIZE: 2000,

  // Background SGP4 propagation interval (ms)
  BG_PROPAGATE_INTERVAL_MS: 1000,

  // Prediction-based marker colors (hex)
  COLORS: {
    DEBRIS_LIKE: 0xff3b5c,     // Red
    ACTIVE_LIKE: 0x00e5ff,     // Cyan
    ISS: 0x22c55e,             // Green (ISS reference object)
    NEUTRAL: 0x94a3b8,         // Grey (no prediction / refused / >2000 km)
    ORBIT: 0x00ff88,           // Bright green selected orbit
    SELECTION_RING: 0xffffff   // White selection ring
  },

  // Earth textures (Three.js r128 examples via jsDelivr)
  TEXTURES: {
    day: "https://cdn.jsdelivr.net/gh/mrdoob/three.js@r128/examples/textures/planets/earth_atmos_2048.jpg",
    night: "https://cdn.jsdelivr.net/gh/mrdoob/three.js@r128/examples/textures/planets/earth_lights_2048.png",
    clouds: "https://cdn.jsdelivr.net/gh/mrdoob/three.js@r128/examples/textures/planets/earth_clouds_1024.png",
    specular: "https://cdn.jsdelivr.net/gh/mrdoob/three.js@r128/examples/textures/planets/earth_specular_2048.jpg",
    normal: "https://cdn.jsdelivr.net/gh/mrdoob/three.js@r128/examples/textures/planets/earth_normal_2048.jpg"
  }
};
