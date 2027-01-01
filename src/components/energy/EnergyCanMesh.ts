import * as THREE from 'three';
import type { EnergyCanSize, EnergyFlavorItem } from '../../types/domain';

export interface SharedCanAssets {
  bodyGeometry: THREE.BufferGeometry;
  topCapGeometry: THREE.BufferGeometry;
  bottomCapGeometry: THREE.BufferGeometry;
  lipRingGeometry: THREE.BufferGeometry;
  pullTabGeometry: THREE.BufferGeometry;
}

let cachedAssets: SharedCanAssets | null = null;
const textureCache = new Map<string, THREE.Texture>();
const textureLoadPromises = new Map<string, Promise<THREE.Texture>>();

/**
 * Cria UMA ÚNICA geometria 3D otimizada de latinha de energético com morphTarget "crush"
 * pré-calculado na GPU (usada tanto no engradado quanto no preview do /back).
 */
export function getSharedCanAssets(): SharedCanAssets {
  if (cachedAssets) return cachedAssets;

  const radialSegments = 40;
  const heightSegments = 18;
  const radius = 0.5;
  const height = 1.6;
  const topRadius = radius * 0.875;
  const bottomRadius = radius * 0.895;

  const bodyGeo = new THREE.CylinderGeometry(radius, radius, height, radialSegments, heightSegments, true);
  const posAttr = bodyGeo.attributes.position as THREE.BufferAttribute;
  const basePositions = new Float32Array(posAttr.array.length);
  const crushedPositions = new Float32Array(posAttr.array.length);

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);

    const normY = (y + height / 2) / height;
    const angle = Math.atan2(z, x);

    let profileScale = 1.0;
    if (normY > 0.88) {
      const t = (normY - 0.88) / 0.12;
      profileScale = 1.0 - 0.125 * (t * t);
    } else if (normY < 0.08) {
      const t = (0.08 - normY) / 0.08;
      profileScale = 1.0 - 0.105 * (t * t);
    }

    const bx = x * profileScale;
    const by = y;
    const bz = z * profileScale;
    basePositions[i * 3] = bx;
    basePositions[i * 3 + 1] = by;
    basePositions[i * 3 + 2] = bz;

    // Morph target "crush": amassamento orgânico assimétrico + dobra em acordeão
    const centerWeight = Math.sin(normY * Math.PI);
    const pinchA = Math.sin(angle * 2 + 0.55) * 0.24 * centerWeight;
    const pinchB = Math.cos(angle * 3 - normY * 6.5) * 0.14 * centerWeight;
    const dentFront = Math.exp(-Math.pow((normY - 0.52) / 0.24, 2)) * (Math.cos(angle - 0.3) > 0 ? 0.34 : 0.18);
    const radialFactor = Math.max(0.42, 1.0 - dentFront + pinchA + pinchB);
    const twistAngle = angle + (normY - 0.5) * 0.35 * centerWeight;
    const baseRadius = Math.hypot(bx, bz) * radialFactor;

    crushedPositions[i * 3] = Math.cos(twistAngle) * baseRadius;
    crushedPositions[i * 3 + 1] = by * 0.64 + Math.sin(angle * 2) * 0.04 * centerWeight;
    crushedPositions[i * 3 + 2] = Math.sin(twistAngle) * baseRadius;
  }

  posAttr.array.set(basePositions);
  posAttr.needsUpdate = true;
  bodyGeo.computeVertexNormals();
  bodyGeo.morphAttributes.position = [new THREE.BufferAttribute(crushedPositions, 3)];

  // Tampas limpas (discos plano no topo e base, sem cilindro interno para evitar Z-fighting)
  const topCapGeo = new THREE.CircleGeometry(topRadius, 36);
  topCapGeo.rotateX(-Math.PI / 2);
  topCapGeo.translate(0, height * 0.5, 0);

  const bottomCapGeo = new THREE.CircleGeometry(bottomRadius, 36);
  bottomCapGeo.rotateX(Math.PI / 2);
  bottomCapGeo.translate(0, -height * 0.5, 0);

  // Borda metálica sutil do topo
  const lipRingGeo = new THREE.TorusGeometry(topRadius, 0.016, 10, 36);
  lipRingGeo.rotateX(Math.PI / 2);
  lipRingGeo.translate(0, height * 0.5, 0);

  // Anel/lacre sutil assentado na tampa
  const pullTabGeo = new THREE.TorusGeometry(radius * 0.17, 0.018, 8, 18);
  pullTabGeo.rotateX(Math.PI / 2);
  pullTabGeo.translate(0, height * 0.506, -radius * 0.12);

  cachedAssets = {
    bodyGeometry: bodyGeo,
    topCapGeometry: topCapGeo,
    bottomCapGeometry: bottomCapGeo,
    lipRingGeometry: lipRingGeo,
    pullTabGeometry: pullTabGeo,
  };
  return cachedAssets;
}

/**
 * Injeta máscara circular inferior em coordenadas físicas da tela (gl_FragCoord) no início de main():
 * - Metade INFERIOR (gl_FragCoord.y < cy): recorta exatamente na curva do círculo do engradado;
 * - Metade SUPERIOR (gl_FragCoord.y >= cy): sem recorte (overflowing livremente acima do círculo).
 */
function applyBottomCircleClipShader(
  material: THREE.MeshBasicMaterial,
  slotClipUniform: { value: THREE.Vector4 },
) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSlotClip = slotClipUniform;
    shader.fragmentShader =
      `uniform vec4 uSlotClip;\n` +
      shader.fragmentShader.replace(
        'void main() {',
        `void main() {
        if (uSlotClip.w > 0.5 && gl_FragCoord.y < uSlotClip.y) {
          vec2 epDelta = gl_FragCoord.xy - uSlotClip.xy;
          if (dot(epDelta, epDelta) > uSlotClip.z * uSlotClip.z) {
            discard;
          }
        }`,
      );
  };
  material.customProgramCacheKey = () => 'camblu-can-bottom-circle-clip-unlit-v4';
}

function buildProceduralLabelCanvas(flavor: EnergyFlavorItem, size: EnergyCanSize): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const accent = flavor.accentHex || '#22c55e';
  const bg = ctx.createLinearGradient(0, 0, canvas.width, 0);
  bg.addColorStop(0, '#cfd5dc');
  bg.addColorStop(0.5, '#e6ebf0');
  bg.addColorStop(1, '#cfd5dc');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = accent;
  ctx.fillRect(256, 60, 512, 300);

  ctx.textAlign = 'center';
  ctx.fillStyle = '#0f172a';
  ctx.font = '900 54px system-ui, -apple-system, sans-serif';
  ctx.fillText(flavor.name.toUpperCase().slice(0, 18), 512, 430);
  ctx.font = '700 28px system-ui, -apple-system, sans-serif';
  ctx.fillText(size === '473ml' ? '473 mL' : '269 mL', 512, 474);
  return canvas;
}

/**
 * Amostra a cor base predominante do corpo da lata (prata metálico nas Elev ou azul na Zero Açúcar)
 * para preencher o verso 360° sem espelhar textos nem criar costura.
 */
function sampleCanBaseColor(img: HTMLImageElement): string {
  const probe = document.createElement('canvas');
  probe.width = 64;
  probe.height = 128;
  const pCtx = probe.getContext('2d');
  if (!pCtx) return '#c9cfd6';
  pCtx.drawImage(img, 0, 0, 64, 128);
  const points: Array<[number, number]> = [
    [48, 102],
    [46, 108],
    [18, 104],
    [44, 14],
  ];
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (const [px, py] of points) {
    const data = pCtx.getImageData(px, py, 1, 1).data;
    if (data[3] > 200) {
      r += data[0];
      g += data[1];
      b += data[2];
      count += 1;
    }
  }
  if (count === 0) return '#c9cfd6';
  return `rgb(${Math.round(r / count)}, ${Math.round(g / count)}, ${Math.round(b / count)})`;
}

/**
 * Gera textura cilíndrica 360° limpa a partir da foto 2D oficial da lata (Fruki/Elev)
 * ou usa diretamente `texture3dUrl` quando gerada via IA no `/back`.
 */
export function getFlavorLabelTexture(flavor: EnergyFlavorItem, size: EnergyCanSize): THREE.Texture {
  const sourceUrl = flavor.texture3dUrl || flavor.image2dUrl || '';
  const cacheKey = `${flavor.id}::${size}::${sourceUrl}`;
  const existing = textureCache.get(cacheKey);
  if (existing) return existing;

  const fallbackCanvas = buildProceduralLabelCanvas(flavor, size);
  const texture = new THREE.CanvasTexture(fallbackCanvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = 4;
  textureCache.set(cacheKey, texture);

  if (sourceUrl && typeof Image !== 'undefined') {
    const loadPromise = new Promise<THREE.Texture>((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';

      const drawToTexture = () => {
        const targetCanvas = document.createElement('canvas');
        targetCanvas.width = 1024;
        targetCanvas.height = 512;
        const ctx = targetCanvas.getContext('2d');
        if (!ctx) {
          resolve(texture);
          return;
        }

        if (flavor.texture3dUrl) {
          ctx.drawImage(img, 0, 0, targetCanvas.width, targetCanvas.height);
        } else {
          // 1) Preenche todo o cilindro 360° com a cor real do corpo da lata (sem espelhar textos)
          const baseColor = sampleCanBaseColor(img);
          ctx.fillStyle = baseColor;
          ctx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);

          // Sutil faixa de acabamento acetinado no verso
          const backGrad = ctx.createLinearGradient(0, 0, targetCanvas.width, 0);
          backGrad.addColorStop(0, 'rgba(255,255,255,0.06)');
          backGrad.addColorStop(0.22, 'rgba(0,0,0,0.06)');
          backGrad.addColorStop(0.5, 'rgba(255,255,255,0.02)');
          backGrad.addColorStop(0.78, 'rgba(0,0,0,0.06)');
          backGrad.addColorStop(1, 'rgba(255,255,255,0.06)');
          ctx.fillStyle = backGrad;
          ctx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);

          // 2) Recorta apenas o corpo frontal limpo da foto oficial e desenha centralizado (u = 0.24..0.76)
          const sx = Math.round(img.width * 0.14);
          const sy = Math.round(img.height * 0.08);
          const sw = Math.round(img.width * 0.72);
          const sh = Math.round(img.height * 0.825);

          const frontCanvas = document.createElement('canvas');
          frontCanvas.width = 540;
          frontCanvas.height = 512;
          const fCtx = frontCanvas.getContext('2d');
          if (fCtx) {
            fCtx.drawImage(img, sx, sy, sw, sh, 0, 0, 540, 512);
            // Suaviza apenas os 24px laterais para fundir perfeitamente na cor base do cilindro
            fCtx.globalCompositeOperation = 'destination-in';
            const maskGrad = fCtx.createLinearGradient(0, 0, 540, 0);
            maskGrad.addColorStop(0, 'rgba(0,0,0,0)');
            maskGrad.addColorStop(0.06, 'rgba(0,0,0,1)');
            maskGrad.addColorStop(0.94, 'rgba(0,0,0,1)');
            maskGrad.addColorStop(1, 'rgba(0,0,0,0)');
            fCtx.fillStyle = maskGrad;
            fCtx.fillRect(0, 0, 540, 512);
            ctx.drawImage(frontCanvas, 242, 0);
          }
        }

        texture.image = targetCanvas;
        texture.needsUpdate = true;
        resolve(texture);
      };

      img.onload = () => {
        // Decodifica fora do caminho crítico da animação sempre que o navegador suportar
        if (typeof img.decode === 'function') {
          img.decode().then(drawToTexture, drawToTexture);
        } else {
          drawToTexture();
        }
      };
      img.onerror = () => resolve(texture);
      img.src = sourceUrl;
    });
    textureLoadPromises.set(cacheKey, loadPromise);
  }

  return texture;
}

/**
 * Pré-carrega geometria compartilhada (com morphTarget "crush") e todas as texturas 360°
 * dos sabores ativos logo na abertura da página, evitando picos de CPU durante as animações.
 */
export async function preloadEnergyCanAssets(
  flavors: EnergyFlavorItem[],
  sizes: EnergyCanSize[] = ['473ml', '269ml'],
): Promise<THREE.Texture[]> {
  if (typeof document === 'undefined') return [];

  getSharedCanAssets();

  const textures: THREE.Texture[] = [];
  const pending: Array<Promise<THREE.Texture>> = [];

  for (const flavor of flavors) {
    if (!flavor.active) continue;
    for (const size of sizes) {
      if (!flavor.sizes.includes(size)) continue;
      const sourceUrl = flavor.texture3dUrl || flavor.image2dUrl || '';
      const cacheKey = `${flavor.id}::${size}::${sourceUrl}`;
      const tex = getFlavorLabelTexture(flavor, size);
      textures.push(tex);
      const promise = textureLoadPromises.get(cacheKey);
      if (promise) {
        pending.push(promise);
      }
    }
  }

  await Promise.allSettled(pending);
  return textures;
}

export interface CanRig {
  group: THREE.Group;
  bodyMesh: THREE.Mesh;
  bodyMaterial: THREE.MeshBasicMaterial;
  capMaterial: THREE.MeshBasicMaterial;
  accentMetalMaterial: THREE.MeshBasicMaterial;
  slotClipUniform: { value: THREE.Vector4 };
  setCrush: (amount: number) => void;
  setSlotMask: (cxPx: number, cyGlPx: number, radiusPx: number, enabled: boolean) => void;
  dispose: () => void;
}

export function createCanRig(flavor: EnergyFlavorItem, size: EnergyCanSize): CanRig {
  const assets = getSharedCanAssets();
  const labelTexture = getFlavorLabelTexture(flavor, size);
  const slotClipUniform = { value: new THREE.Vector4(0, 0, 0, 0) };

  // Material unlit (sem luz, brilho ou reflexo) preservando 100% as cores originais da lata
  const bodyMaterial = new THREE.MeshBasicMaterial({
    map: labelTexture,
  });
  applyBottomCircleClipShader(bodyMaterial, slotClipUniform);

  const capMaterial = new THREE.MeshBasicMaterial({
    color: 0xdce2e9,
  });
  applyBottomCircleClipShader(capMaterial, slotClipUniform);

  const accentMetalMaterial = new THREE.MeshBasicMaterial({
    color: 0xb6c0cc,
  });
  applyBottomCircleClipShader(accentMetalMaterial, slotClipUniform);

  const bodyMesh = new THREE.Mesh(assets.bodyGeometry, bodyMaterial);
  bodyMesh.morphTargetInfluences = [0];

  const topCapMesh = new THREE.Mesh(assets.topCapGeometry, capMaterial);
  const bottomCapMesh = new THREE.Mesh(assets.bottomCapGeometry, capMaterial);
  const lipRingMesh = new THREE.Mesh(assets.lipRingGeometry, accentMetalMaterial);
  const pullTabMesh = new THREE.Mesh(assets.pullTabGeometry, accentMetalMaterial);

  const group = new THREE.Group();
  group.add(bodyMesh, topCapMesh, bottomCapMesh, lipRingMesh, pullTabMesh);

  if (size === '473ml') {
    group.scale.set(1.0, 1.14, 1.0);
  } else {
    group.scale.set(0.86, 0.94, 0.86);
  }

  const setCrush = (rawAmount: number) => {
    const amount = Math.max(0, Math.min(1, rawAmount));
    if (bodyMesh.morphTargetInfluences) {
      bodyMesh.morphTargetInfluences[0] = amount;
    }
    const yShift = -amount * 0.29;
    topCapMesh.position.y = yShift;
    lipRingMesh.position.y = yShift;
    pullTabMesh.position.y = yShift;
    pullTabMesh.rotation.z = amount * 0.45;
    bottomCapMesh.position.y = amount * 0.29;
  };

  const setSlotMask = (cxPx: number, cyGlPx: number, radiusPx: number, enabled: boolean) => {
    slotClipUniform.value.set(cxPx, cyGlPx, radiusPx, enabled ? 1.0 : 0.0);
  };

  const dispose = () => {
    bodyMaterial.dispose();
    capMaterial.dispose();
    accentMetalMaterial.dispose();
  };

  return {
    group,
    bodyMesh,
    bodyMaterial,
    capMaterial,
    accentMetalMaterial,
    slotClipUniform,
    setCrush,
    setSlotMask,
    dispose,
  };
}
