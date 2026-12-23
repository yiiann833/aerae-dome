import * as THREE from 'three';

export const SKY_PRESETS = {
  day: {
    label: '白天 (Day)',
    elevationDeg: 44,
    azimuthDeg: 148,
    fogDensity: 0.00055,
  },
  night: {
    label: '夜晚 (Night)',
    elevationDeg: -18,
    azimuthDeg: 320,
    fogDensity: 0.00072,
  },
};

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(wp.xyz - cameraPosition);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uZenithColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uGroundColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uStarIntensity;
  varying vec3 vWorldDir;

  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float h = dir.y;

    vec3 col;
    if (h >= 0.0) {
      float t = pow(clamp(h, 0.0, 1.0), 0.58);
      col = mix(uHorizonColor, uZenithColor, t);
    } else {
      float t = pow(clamp(-h, 0.0, 1.0), 0.45);
      col = mix(uHorizonColor, uGroundColor, t);
    }

    float sunCos = max(dot(dir, normalize(uSunDir)), 0.0);
    float sunGlow = pow(sunCos, 12.0) * 0.18 + pow(sunCos, 240.0) * 0.55;
    float sunDisc = smoothstep(0.99935, 0.99985, sunCos);
    float aboveHorizon = smoothstep(-0.08, 0.06, uSunDir.y);
    col += uSunColor * (sunGlow + sunDisc * 1.6) * aboveHorizon;

    if (uStarIntensity > 0.01 && h > 0.02) {
      vec3 grid = floor(dir * 340.0);
      float rnd = hash31(grid);
      if (rnd > 0.9965) {
        float fade = smoothstep(0.02, 0.35, h) * ((rnd - 0.9965) / 0.0035);
        col += vec3(0.82, 0.91, 1.0) * fade * uStarIntensity;
      }
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

/**
 * 將色溫 (4500K–8000K) 轉為視覺中性偏冷白光色彩：
 * - 4500K：柔和微暖白 (#fff2e2)
 * - 5500K：純白 (#ffffff)
 * - 6300K（預設）：清透中性微冷白 (#f7faff，介於 #ffffff 與 #f4f8ff 之間，無黃調)
 * - 8000K：清冽冷白 (#e4f0ff)
 */
export function kelvinToNeutralWhiteColor(kelvin = 6300, target = new THREE.Color()) {
  const k = THREE.MathUtils.clamp(Number(kelvin) || 6300, 4500, 8000);
  let r = 1.0;
  let g = 1.0;
  let b = 1.0;

  if (k < 5500) {
    const t = (k - 4500) / 1000.0; // 0 @ 4500K -> 1 @ 5500K
    r = 1.0;
    g = THREE.MathUtils.lerp(0.948, 1.0, t);
    b = THREE.MathUtils.lerp(0.885, 1.0, t);
  } else if (k <= 6500) {
    const t = (k - 5500) / 1000.0; // 0 @ 5500K -> 1 @ 6500K (#f4f8ff)
    r = THREE.MathUtils.lerp(1.0, 0.957, t);
    g = THREE.MathUtils.lerp(1.0, 0.973, t);
    b = 1.0;
  } else {
    const t = (k - 6500) / 1500.0; // 0 @ 6500K -> 1 @ 8000K (#e4f0ff)
    r = THREE.MathUtils.lerp(0.957, 0.894, t);
    g = THREE.MathUtils.lerp(0.973, 0.941, t);
    b = 1.0;
  }

  return target.setRGB(r, g, b, THREE.SRGBColorSpace);
}

export function createSkySystem(scene) {
  const uniforms = {
    uZenithColor: { value: new THREE.Color(0x64acf5) },
    uHorizonColor: { value: new THREE.Color(0xe6f2ff) },
    uGroundColor: { value: new THREE.Color(0xe8f1fa) },
    uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5).normalize() },
    uSunColor: { value: new THREE.Color(0xffffff) },
    uStarIntensity: { value: 0.0 },
  };

  const skyGeo = new THREE.SphereGeometry(950, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    name: 'mat_procedural_sky',
    uniforms,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
  });

  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.name = 'procedural_sky_dome';
  skyMesh.frustumCulled = false;
  skyMesh.castShadow = false;
  skyMesh.receiveShadow = false;
  skyMesh.renderOrder = -10;
  skyMesh.userData.perfCategory = '其他';
  scene.add(skyMesh);

  const hemiLight = new THREE.HemisphereLight(0xf8fbff, 0xcad6e4, 1.18);
  hemiLight.name = 'hemi_light';
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xffffff, 2.15);
  sunLight.name = 'sun_directional_light';
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -40;
  sunLight.shadow.camera.right = 40;
  sunLight.shadow.camera.top = 40;
  sunLight.shadow.camera.bottom = -40;
  sunLight.shadow.camera.near = 15;
  sunLight.shadow.camera.far = 420;
  sunLight.shadow.bias = -0.00035;
  sunLight.shadow.normalBias = 0.02;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const fogColor = new THREE.Color(0xe6f2ff);
  const fog = new THREE.FogExp2(fogColor.getHex(), SKY_PRESETS.day.fogDensity);
  scene.fog = fog;

  const state = {
    mode: 'day',
    elevationDeg: SKY_PRESETS.day.elevationDeg,
    azimuthDeg: SKY_PRESETS.day.azimuthDeg,
    fogEnabled: true,
    fogDensity: SKY_PRESETS.day.fogDensity,
    nightFactor: 0.0,
    colorTempK: 6300,
    warmthStrength: 0.0,
  };

  const cDayZenith = new THREE.Color(0x66aef6);
  const cDuskZenithCool = new THREE.Color(0x3a5273);
  const cDuskZenithWarm = new THREE.Color(0x284578);
  const cNightZenith = new THREE.Color(0x070d18);

  const cDayHorizon = new THREE.Color(0xe8f3ff);
  const cDuskHorizonNeutral = new THREE.Color(0xc8d9ee); // 預設無橘紅霧氣，僅微淡清冷暮色
  const cDuskHorizonWarm = new THREE.Color(0xf2b899);
  const cNightHorizon = new THREE.Color(0x142033);

  const cDayGround = new THREE.Color(0xebf2fa);
  const cNightGround = new THREE.Color(0x0c1320);

  const cSunLowSubtle = new THREE.Color(0xfff7ef); // 日出日落僅允許極淡暖白
  const cSunLowWarm = new THREE.Color(0xffc58f);
  const cMoonBase = new THREE.Color(0xe4f0ff);     // 夜間冷白月光

  const cHemiDaySky = new THREE.Color(0xf8fbff);
  const cHemiNightSky = new THREE.Color(0x3b4d68); // 夜間冷白漫射環境光
  const cHemiDayGnd = new THREE.Color(0xcad6e4);
  const cHemiNightGnd = new THREE.Color(0x141c28);

  const _tempWhite = new THREE.Color();
  const _sunNoonCol = new THREE.Color();
  const _sunLowCol = new THREE.Color();
  const _duskHorizCol = new THREE.Color();
  const _duskZenCol = new THREE.Color();
  const _moonCol = new THREE.Color();
  const _warmRef = new THREE.Color(0xfff3e0);

  const sunDir = new THREE.Vector3();
  const activeLightRayDir = new THREE.Vector3(0.4, 0.7, 0.5).normalize();
  const camFwd = new THREE.Vector3();

  function updateSkyFromAngles() {
    const elRad = THREE.MathUtils.degToRad(state.elevationDeg);
    const azRad = THREE.MathUtils.degToRad(state.azimuthDeg);
    const cosEl = Math.cos(elRad);
    sunDir.set(
      cosEl * Math.sin(azRad),
      Math.sin(elRad),
      -cosEl * Math.cos(azRad)
    ).normalize();
    uniforms.uSunDir.value.copy(sunDir);

    const warmth = THREE.MathUtils.clamp(Number(state.warmthStrength) || 0, 0, 1);
    kelvinToNeutralWhiteColor(state.colorTempK, _tempWhite);

    const dayT = THREE.MathUtils.smoothstep(state.elevationDeg, -4.0, 16.0);
    const nightT = 1.0 - THREE.MathUtils.smoothstep(state.elevationDeg, -14.0, 2.0);
    const duskT = Math.max(0.0, 1.0 - Math.abs(state.elevationDeg - 2.0) / 10.0);
    state.nightFactor = nightT;

    _duskZenCol.copy(cDuskZenithCool).lerp(cDuskZenithWarm, warmth);
    uniforms.uZenithColor.value.copy(cNightZenith).lerp(cDayZenith, dayT);
    if (duskT > 0.001) {
      uniforms.uZenithColor.value.lerp(_duskZenCol, duskT * 0.35);
    }

    _duskHorizCol.copy(cDuskHorizonNeutral).lerp(cDuskHorizonWarm, warmth);
    uniforms.uHorizonColor.value.copy(cNightHorizon).lerp(cDayHorizon, dayT);
    if (duskT > 0.001) {
      uniforms.uHorizonColor.value.lerp(_duskHorizCol, duskT * (0.28 + 0.32 * warmth));
    }
    uniforms.uHorizonColor.value.multiply(_tempWhite);

    uniforms.uGroundColor.value.copy(cNightGround).lerp(cDayGround, dayT);
    uniforms.uStarIntensity.value = nightT;

    // 太陽光：日間 (>= 10°) 為純中性白光，僅在日出日落極低仰角 (< 10°) 允許極淡暖白（受 warmthStrength 控制）
    _sunNoonCol.copy(_tempWhite).lerp(_warmRef, warmth * 0.35);
    _sunLowCol.copy(cSunLowSubtle).lerp(cSunLowWarm, warmth).multiply(_tempWhite);
    const lowSunT = THREE.MathUtils.smoothstep(state.elevationDeg, 0.0, 10.0);
    uniforms.uSunColor.value.copy(_sunLowCol).lerp(_sunNoonCol, lowSunT);

    if (state.elevationDeg >= -1.0) {
      activeLightRayDir.set(sunDir.x, Math.max(sunDir.y, 0.08), sunDir.z).normalize();
      sunLight.color.copy(uniforms.uSunColor.value);
      sunLight.intensity = THREE.MathUtils.lerp(0.38, 2.15, dayT);
    } else {
      activeLightRayDir.set(-sunDir.x, Math.max(0.35, -sunDir.y), -sunDir.z).normalize();
      _moonCol.copy(cMoonBase).multiply(_tempWhite);
      sunLight.color.copy(_moonCol);
      sunLight.intensity = 0.28;
    }

    hemiLight.color.copy(cHemiNightSky).lerp(cHemiDaySky, dayT).multiply(_tempWhite);
    hemiLight.groundColor.copy(cHemiNightGnd).lerp(cHemiDayGnd, dayT);
    hemiLight.intensity = THREE.MathUtils.lerp(0.36, 1.18, dayT);

    fogColor.copy(uniforms.uHorizonColor.value);
    fog.color.copy(fogColor);
    fog.density = state.fogDensity;
    scene.fog = state.fogEnabled ? fog : null;
  }

  function setLightingStyle({ colorTempK, warmthStrength } = {}) {
    if (colorTempK !== undefined) {
      state.colorTempK = THREE.MathUtils.clamp(Number(colorTempK) || 6300, 4500, 8000);
    }
    if (warmthStrength !== undefined) {
      state.warmthStrength = THREE.MathUtils.clamp(Number(warmthStrength) || 0, 0, 1);
    }
    updateSkyFromAngles();
  }

  /**
   * 動態更新方向光與陰影正交範圍：
   * - globalShadow=true：固定全場景 ±142m（方便比較）。
   * - globalShadow=false（預設）：
   *     * 鳥瞰（相機高度 > 75m）：僅涵蓋主建築（±114m，以原點為中心）。
   *     * 一般／中低高度：跟隨相機移動，涵蓋附近約 80m（半徑 40m），並隨相機高度平滑放大。
   */
  function syncToCamera(camera, { globalShadow = false } = {}) {
    skyMesh.position.copy(camera.position);

    const sunDist = 210.0;
    const shadowCam = sunLight.shadow.camera;
    let halfExtent = 142.0;
    let centerX = 0.0;
    let centerZ = 0.0;

    if (globalShadow) {
      halfExtent = 142.0;
      centerX = 0.0;
      centerZ = 0.0;
    } else if (camera.position.y > 75.0) {
      // 鳥瞰高度：只涵蓋主花形建築 (R <= 112m)
      halfExtent = 114.0;
      centerX = 0.0;
      centerZ = 0.0;
    } else {
      // 低高度涵蓋相機附近約 80m（±40m），隨高度爬升平滑擴大
      const heightExtra = Math.max(0.0, camera.position.y - 6.0) * 0.65;
      halfExtent = THREE.MathUtils.clamp(40.0 + heightExtra, 40.0, 96.0);

      camera.getWorldDirection(camFwd);
      const horizLen = Math.hypot(camFwd.x, camFwd.z);
      const lookAhead = Math.min(18.0, halfExtent * 0.3);
      let rawX = camera.position.x;
      let rawZ = camera.position.z;
      if (horizLen > 1e-3) {
        rawX += (camFwd.x / horizLen) * lookAhead;
        rawZ += (camFwd.z / horizLen) * lookAhead;
      }

      // 對齊陰影像素格，避免移動時陰影邊緣閃爍
      const mapRes = Math.max(512, sunLight.shadow.mapSize.x || 2048);
      const texel = (halfExtent * 2.0) / mapRes;
      centerX = Math.round(rawX / texel) * texel;
      centerZ = Math.round(rawZ / texel) * texel;
    }

    sunLight.target.position.set(centerX, 0.0, centerZ);
    sunLight.target.updateMatrixWorld();
    sunLight.position.set(
      centerX + activeLightRayDir.x * sunDist,
      activeLightRayDir.y * sunDist,
      centerZ + activeLightRayDir.z * sunDist
    );

    if (
      Math.abs(shadowCam.right - halfExtent) > 0.05 ||
      Math.abs(shadowCam.left + halfExtent) > 0.05
    ) {
      shadowCam.left = -halfExtent;
      shadowCam.right = halfExtent;
      shadowCam.top = halfExtent;
      shadowCam.bottom = -halfExtent;
      shadowCam.updateProjectionMatrix();
    }
  }

  function applyPreset(modeKey) {
    const preset = SKY_PRESETS[modeKey] || SKY_PRESETS.day;
    state.mode = modeKey;
    state.elevationDeg = preset.elevationDeg;
    state.azimuthDeg = preset.azimuthDeg;
    state.fogDensity = preset.fogDensity;
    updateSkyFromAngles();
  }

  function setFogEnabled(enabled) {
    state.fogEnabled = Boolean(enabled);
    scene.fog = state.fogEnabled ? fog : null;
  }

  applyPreset('day');

  return {
    state,
    skyMesh,
    hemiLight,
    sunLight,
    fog,
    applyPreset,
    updateSkyFromAngles,
    setLightingStyle,
    setFogEnabled,
    syncToCamera,
  };
}
