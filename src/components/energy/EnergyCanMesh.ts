import * as THREE from 'three';
import type { EnergyCanSize, EnergyFlavorItem } from '../../types/domain';

export interface SharedCanAssets {
  bodyGeometry: THREE.BufferGeometry;
  rimGeometry: THREE.BufferGeometry;
  pullTabGeometry: THREE.BufferGeometry;
}

let cachedAssets: SharedCanAssets | null = null;
const textureCache = new Map<string, THREE.Texture>();

/**
 * Cria UMA ÚNICA geometria 3D otimizada de latinha de energético com morphTarget "crush"
 * pré-calculado na GPU (usada tanto no engradado quanto no preview do /back).
 */
export function getSharedCanAssets(): SharedCanAssets {
  if (cachedAssets) return cachedAssets;

  const radialSegments = 36;
  const heightSegments = 18;
  const radius = 0.5;
  const height = 1.6;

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
      profileScale = 1.0 - 0.12 * (t * t);
    } else if (normY < 0.08) {
      const t = (0.08 - normY) / 0.08;
      profileScale = 1.0 - 0.1 * (t * t);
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

  // Tampa superior/inferior encaixada perfeitamente no ombro afunilado (0.88)
  const rimGeo = new THREE.CylinderGeometry(radius * 0.885, radius * 0.9, height * 0.996, 32, 1, false);
  const pullTabGeo = new THREE.TorusGeometry(radius * 0.19, 0.026, 8, 18);
  pullTabGeo.rotateX(Math.PI / 2);
  pullTabGeo.translate(0, height * 0.504, -radius * 0.14);

  cachedAssets = {
    bodyGeometry: bodyGeo,
    rimGeometry: rimGeo,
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
  material.customProgramCacheKey = () => 'camblu-can-bottom-circle-clip-unlit-v3';
}

function buildProceduralLabelCanvas(flavor: EnergyFlavorItem, size: EnergyCanSize): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const accent = flavor.accentHex || '#22c55e';
  const bg = ctx.createLinearGradient(0, 0, canvas.width, 0);
  bg.addColorStop(0, '#d2d7de');
  bg.addColorStop(0.5, '#eef2f6');
  bg.addColorStop(1, '#d2d7de');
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
 * Gera textura cilíndrica 360° contínua a partir da foto 2D oficial da lata (Fruki/Elev)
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

  if (sourceUrl) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const targetCanvas = document.createElement('canvas');
      targetCanvas.width = 1024;
      targetCanvas.height = 512;
      const ctx = targetCanvas.getContext('2d');
      if (!ctx) return;

      if (flavor.texture3dUrl) {
        ctx.drawImage(img, 0, 0, targetCanvas.width, targetCanvas.height);
      } else {
        // Recorta apenas o corpo cilíndrico central da lata oficial (sem tampa/base e sem bordas escuras)
        const sx = Math.round(img.width * 0.13);
        const sy = Math.round(img.height * 0.075);
        const sw = Math.round(img.width * 0.74);
        const sh = Math.round(img.height * 0.835);

        // Frente centralizada em u = 0.5 (x = 256..768)
        const frontW = 512;
        const frontX = 256;
        ctx.drawImage(img, sx, sy, sw, sh, frontX, 0, frontW, targetCanvas.height);

        // Continuação espelhada suave nas laterais e verso (u = 0..0.25 e 0.75..1.0)
        const edgeStripW = Math.max(12, Math.round(sw * 0.25));

        ctx.save();
        ctx.translate(frontX, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(img, sx, sy, edgeStripW, sh, 0, 0, 256, targetCanvas.height);
        ctx.restore();

        ctx.save();
        ctx.translate(frontX + frontW, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(img, sx + sw - edgeStripW, sy, edgeStripW, sh, -256, 0, 256, targetCanvas.height);
        ctx.restore();
      }

      texture.image = targetCanvas;
      texture.needsUpdate = true;
    };
    img.src = sourceUrl;
  }

  return texture;
}

export interface CanRig {
  group: THREE.Group;
  bodyMesh: THREE.Mesh;
  bodyMaterial: THREE.MeshBasicMaterial;
  rimMaterial: THREE.MeshBasicMaterial;
  rimMesh: THREE.Mesh;
  pullTabMesh: THREE.Mesh;
  slotClipUniform: { value: THREE.Vector4 };
  setCrush: (amount: number) => void;
  setSlotMask: (cxPx: number, cyGlPx: number, radiusPx: number, enabled: boolean) => void;
  dispose: () => void;
}

export function createCanRig(flavor: EnergyFlavorItem, size: EnergyCanSize): CanRig {
  const assets = getSharedCanAssets();
  const labelTexture = getFlavorLabelTexture(flavor, size);
  const slotClipUniform = { value: new THREE.Vector4(0, 0, 0, 0) };

  // Material unlit (sem luz, brilho ou reflexo) para preservar 100% as cores originais da arte da lata
  const bodyMaterial = new THREE.MeshBasicMaterial({
    map: labelTexture,
  });
  applyBottomCircleClipShader(bodyMaterial, slotClipUniform);

  const rimMaterial = new THREE.MeshBasicMaterial({
    color: 0xd8dee6,
  });
  applyBottomCircleClipShader(rimMaterial, slotClipUniform);

  const bodyMesh = new THREE.Mesh(assets.bodyGeometry, bodyMaterial);
  bodyMesh.morphTargetInfluences = [0];

  const rimMesh = new THREE.Mesh(assets.rimGeometry, rimMaterial);
  const pullTabMesh = new THREE.Mesh(assets.pullTabGeometry, rimMaterial);

  const group = new THREE.Group();
  group.add(rimMesh);
  group.add(bodyMesh);
  group.add(pullTabMesh);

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
    rimMesh.scale.set(1 - amount * 0.14, 1 - amount * 0.36, 1 - amount * 0.14);
    pullTabMesh.position.y = -amount * 0.28;
    pullTabMesh.rotation.z = amount * 0.45;
  };

  const setSlotMask = (cxPx: number, cyGlPx: number, radiusPx: number, enabled: boolean) => {
    slotClipUniform.value.set(cxPx, cyGlPx, radiusPx, enabled ? 1.0 : 0.0);
  };

  const dispose = () => {
    bodyMaterial.dispose();
    rimMaterial.dispose();
  };

  return {
    group,
    bodyMesh,
    bodyMaterial,
    rimMaterial,
    rimMesh,
    pullTabMesh,
    slotClipUniform,
    setCrush,
    setSlotMask,
    dispose,
  };
}
