/* ==========================================================================
   Earth, Clouds, Atmosphere, and Starfield
   - Custom ShaderMaterial blending Day/Night textures across solar terminator
   - Matte surface (no specular glare) + surface normal perturbation
   - Real-time GMST Earth rotation via satellite.gstime(date)
   - BackSide Fresnel atmosphere glow brighter on sun side
   - Fallback to shaded blue sphere if textures fail to load
   ========================================================================== */

window.SAT = window.SAT || {};

window.SAT.earth = (function () {
  "use strict";

  const cfg = window.SAT.config;

  let earthMesh = null;
  let earthMaterial = null;
  let cloudsMesh = null;
  let atmoMaterial = null;
  let sunLight = null;

  const EARTH_VERTEX_SHADER = [
    "varying vec2 vUv;",
    "varying vec3 vWorldNormal;",
    "varying vec3 vWorldTangent;",
    "varying vec3 vWorldBitangent;",
    "varying vec3 vWorldPos;",
    "void main() {",
    "  vUv = uv;",
    "  vec3 nLocal = normalize(normal);",
    "  vec3 upRef = abs(nLocal.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);",
    "  vec3 tLocal = normalize(cross(upRef, nLocal));",
    "  vec3 bLocal = cross(nLocal, tLocal);",
    "  mat3 m3 = mat3(modelMatrix);",
    "  vWorldNormal = normalize(m3 * nLocal);",
    "  vWorldTangent = normalize(m3 * tLocal);",
    "  vWorldBitangent = normalize(m3 * bLocal);",
    "  vec4 worldPos = modelMatrix * vec4(position, 1.0);",
    "  vWorldPos = worldPos.xyz;",
    "  gl_Position = projectionMatrix * viewMatrix * worldPos;",
    "}"
  ].join("\n");

  const EARTH_FRAGMENT_SHADER = [
    "uniform sampler2D uDayTex;",
    "uniform sampler2D uNightTex;",
    "uniform sampler2D uNormalTex;",
    "uniform float uHasDayTex;",
    "uniform float uHasNightTex;",
    "uniform float uHasNormalTex;",
    "uniform vec3 uSunDir;",
    "varying vec2 vUv;",
    "varying vec3 vWorldNormal;",
    "varying vec3 vWorldTangent;",
    "varying vec3 vWorldBitangent;",
    "varying vec3 vWorldPos;",
    "void main() {",
    "  vec3 geomNormal = normalize(vWorldNormal);",
    "  vec3 sunDir = normalize(uSunDir);",
    "  vec3 surfaceNormal = geomNormal;",
    "  if (uHasNormalTex > 0.5) {",
    "    vec3 mapN = texture2D(uNormalTex, vUv).xyz * 2.0 - 1.0;",
    "    mapN.xy *= 0.55;",
    "    mat3 tbn = mat3(normalize(vWorldTangent), normalize(vWorldBitangent), geomNormal);",
    "    surfaceNormal = normalize(tbn * mapN);",
    "  }",
    "  float ndotlGeom = dot(geomNormal, sunDir);",
    "  float ndotlSurf = dot(surfaceNormal, sunDir);",
    "  // Fallback flat blue sphere if day texture not loaded",
    "  vec3 dayAlbedo = vec3(0.08, 0.28, 0.56);",
    "  if (uHasDayTex > 0.5) {",
    "    dayAlbedo = texture2D(uDayTex, vUv).rgb;",
    "  }",
    "  // Matte diffuse shading (no specular highlight / glare)",
    "  float dayShade = max(ndotlSurf, 0.0) * 1.0 + 0.08;",
    "  vec3 dayColor = dayAlbedo * dayShade;",
    "  // Dim but visible night side + city lights if night texture loaded",
    "  vec3 nightColor = dayAlbedo * 0.085;",
    "  if (uHasNightTex > 0.5) {",
    "    vec3 lights = texture2D(uNightTex, vUv).rgb;",
    "    float nightMask = 1.0 - smoothstep(-0.16, 0.08, ndotlGeom);",
    "    nightColor += lights * nightMask * 1.25;",
    "  }",
    "  // Smooth sunrise/sunset terminator blend",
    "  float dayMix = smoothstep(-0.14, 0.18, ndotlGeom);",
    "  float twilightBand = exp(-pow(ndotlGeom * 7.5, 2.0));",
    "  vec3 twilightTint = vec3(0.55, 0.22, 0.08) * twilightBand * 0.35;",
    "  vec3 color = mix(nightColor, dayColor, dayMix) + twilightTint;",
    "  gl_FragColor = vec4(color, 1.0);",
    "}"
  ].join("\n");

  const ATMO_VERTEX_SHADER = [
    "varying vec3 vWorldNormal;",
    "varying vec3 vWorldPos;",
    "void main() {",
    "  vWorldNormal = normalize(mat3(modelMatrix) * normal);",
    "  vec4 worldPos = modelMatrix * vec4(position, 1.0);",
    "  vWorldPos = worldPos.xyz;",
    "  gl_Position = projectionMatrix * viewMatrix * worldPos;",
    "}"
  ].join("\n");

  const ATMO_FRAGMENT_SHADER = [
    "uniform vec3 uSunDir;",
    "varying vec3 vWorldNormal;",
    "varying vec3 vWorldPos;",
    "void main() {",
    "  vec3 viewDir = normalize(cameraPosition - vWorldPos);",
    "  vec3 normal = normalize(vWorldNormal);",
    "  // Smooth limb glow around Earth horizon on BackSide sphere",
    "  float rim = clamp(-dot(normal, viewDir) / 0.32, 0.0, 1.0);",
    "  float fresnel = pow(rim, 1.9);",
    "  float sunSide = smoothstep(-0.35, 0.65, dot(normal, normalize(uSunDir)));",
    "  float intensity = fresnel * (0.22 + 0.85 * sunSide);",
    "  vec3 glowColor = mix(vec3(0.10, 0.32, 0.72), vec3(0.32, 0.68, 1.0), sunSide);",
    "  gl_FragColor = vec4(glowColor * intensity, intensity);",
    "}"
  ].join("\n");

  // 3500+ stars with varying size and brightness
  function createStarfield(scene) {
    const count = 3600;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const r = 460 + Math.random() * 350;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);

      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi);
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

      // Subtle star color temperature (cool white / warm white / pale blue)
      const temp = Math.random();
      const brightness = 0.45 + Math.random() * 0.55;
      if (temp < 0.25) {
        colors[i * 3] = 0.80 * brightness;
        colors[i * 3 + 1] = 0.88 * brightness;
        colors[i * 3 + 2] = 1.00 * brightness;
      } else if (temp < 0.4) {
        colors[i * 3] = 1.00 * brightness;
        colors[i * 3 + 1] = 0.92 * brightness;
        colors[i * 3 + 2] = 0.80 * brightness;
      } else {
        colors[i * 3] = brightness;
        colors[i * 3 + 1] = brightness;
        colors[i * 3 + 2] = brightness;
      }

      sizes[i] = 1.0 + Math.pow(Math.random(), 2.2) * 3.0;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
    geo.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));

    const mat = new THREE.ShaderMaterial({
      vertexShader: [
        "attribute float aSize;",
        "attribute vec3 aColor;",
        "varying vec3 vColor;",
        "void main() {",
        "  vColor = aColor;",
        "  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);",
        "  gl_PointSize = aSize;",
        "  gl_Position = projectionMatrix * mvPos;",
        "}"
      ].join("\n"),
      fragmentShader: [
        "varying vec3 vColor;",
        "void main() {",
        "  float d = length(gl_PointCoord - vec2(0.5));",
        "  if (d > 0.5) discard;",
        "  float alpha = smoothstep(0.5, 0.05, d);",
        "  gl_FragColor = vec4(vColor, alpha);",
        "}"
      ].join("\n"),
      transparent: true,
      depthWrite: false
    });

    scene.add(new THREE.Points(geo, mat));
  }

  function create(scene, onTexturesSettled) {
    createStarfield(scene);

    // Low ambient light so night side of clouds stays dark
    const ambientLight = new THREE.AmbientLight(0x405982, 0.18);
    scene.add(ambientLight);

    // Directional sunlight matching sun direction
    sunLight = new THREE.DirectionalLight(0xfff8ee, 1.3);
    scene.add(sunLight);

    // 1. Earth sphere with Day/Night custom shader
    const earthGeo = new THREE.SphereGeometry(cfg.EARTH_RADIUS, 64, 48);
    earthMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uDayTex: { value: null },
        uNightTex: { value: null },
        uNormalTex: { value: null },
        uHasDayTex: { value: 0 },
        uHasNightTex: { value: 0 },
        uHasNormalTex: { value: 0 },
        uSunDir: { value: new THREE.Vector3(1, 0, 0) }
      },
      vertexShader: EARTH_VERTEX_SHADER,
      fragmentShader: EARTH_FRAGMENT_SHADER
    });

    earthMesh = new THREE.Mesh(earthGeo, earthMaterial);
    scene.add(earthMesh);

    // 2. Clouds layer (slightly larger, transparent)
    const cloudsGeo = new THREE.SphereGeometry(cfg.EARTH_RADIUS * 1.011, 64, 48);
    const cloudsMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      visible: false
    });
    cloudsMesh = new THREE.Mesh(cloudsGeo, cloudsMat);
    scene.add(cloudsMesh);

    // 3. Atmosphere Fresnel shell
    const atmoGeo = new THREE.SphereGeometry(cfg.EARTH_RADIUS * 1.045, 64, 48);
    atmoMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: new THREE.Vector3(1, 0, 0) }
      },
      vertexShader: ATMO_VERTEX_SHADER,
      fragmentShader: ATMO_FRAGMENT_SHADER,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false
    });
    scene.add(new THREE.Mesh(atmoGeo, atmoMaterial));

    // Load Earth textures asynchronously with safe error fallback + readiness callback
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin("anonymous");

    let settledCount = 0;
    const totalTextures = 4;
    const failedAssets = [];

    function markSettled(label, failed) {
      if (failed) failedAssets.push(label);
      settledCount += 1;
      if (settledCount >= totalTextures && typeof onTexturesSettled === "function") {
        onTexturesSettled({ failedAssets: failedAssets });
      }
    }

    loader.load(
      cfg.TEXTURES.day,
      function (tex) {
        earthMaterial.uniforms.uDayTex.value = tex;
        earthMaterial.uniforms.uHasDayTex.value = 1;
        markSettled("Earth day texture", false);
      },
      undefined,
      function () {
        // Fallback already renders flat blue sphere via uHasDayTex = 0
        markSettled("Earth day texture", true);
      }
    );

    loader.load(
      cfg.TEXTURES.night,
      function (tex) {
        earthMaterial.uniforms.uNightTex.value = tex;
        earthMaterial.uniforms.uHasNightTex.value = 1;
        markSettled("Earth night texture", false);
      },
      undefined,
      function () {
        markSettled("Earth night texture", true);
      }
    );

    loader.load(
      cfg.TEXTURES.normal,
      function (tex) {
        earthMaterial.uniforms.uNormalTex.value = tex;
        earthMaterial.uniforms.uHasNormalTex.value = 1;
        markSettled("Earth normal map", false);
      },
      undefined,
      function () {
        markSettled("Earth normal map", true);
      }
    );

    loader.load(
      cfg.TEXTURES.clouds,
      function (tex) {
        cloudsMat.map = tex;
        cloudsMat.visible = true;
        cloudsMat.needsUpdate = true;
        markSettled("Earth clouds texture", false);
      },
      undefined,
      function () {
        cloudsMesh.visible = false;
        markSettled("Earth clouds texture", true);
      }
    );
  }

  /**
   * Update Earth GMST rotation, clouds drift, and sun direction.
   */
  function update(simDate, sunDir, precomputedGmst) {
    // Real-time Earth orientation matching ECI frame
    const gmst = typeof precomputedGmst === "number" ? precomputedGmst : satellite.gstime(simDate);
    if (earthMesh) {
      earthMesh.rotation.y = gmst;
    }

    // Clouds rotate slightly slower than Earth
    if (cloudsMesh) {
      const drift = (simDate.getTime() / 1000) * 0.000012;
      cloudsMesh.rotation.y = gmst - (drift % (Math.PI * 2));
    }

    // Update shader & directional light sun vector
    if (earthMaterial) {
      earthMaterial.uniforms.uSunDir.value.copy(sunDir);
    }
    if (atmoMaterial) {
      atmoMaterial.uniforms.uSunDir.value.copy(sunDir);
    }
    if (sunLight) {
      sunLight.position.copy(sunDir).multiplyScalar(150);
    }
  }

  function getEarthMesh() {
    return earthMesh;
  }

  return {
    create: create,
    update: update,
    getEarthMesh: getEarthMesh
  };
})();
