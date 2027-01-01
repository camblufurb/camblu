import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import type { EnergyCanSize, EnergyFlavorItem } from '../../types/domain';
import { createCanRig, preloadEnergyCanAssets, type CanRig } from './EnergyCanMesh';

export interface CrateSlotCan {
  instanceId: string;
  slotIndex: number;
  flavor: EnergyFlavorItem;
}

export interface FlyInCommand {
  id: string;
  instanceId: string;
  slotIndex: number;
  flavor: EnergyFlavorItem;
  sourceRect: { left: number; top: number; width: number; height: number };
}

export interface CrushTossCommand {
  id: string;
  instanceId: string;
  slotIndex: number;
  flavor: EnergyFlavorItem;
}

interface EnergyCrateStage3DProps {
  size: EnergyCanSize;
  preloadFlavors?: EnergyFlavorItem[];
  seatedCans: CrateSlotCan[];
  hoveredSlotIndex: number | null;
  slotElementsRef: React.MutableRefObject<Map<number, HTMLElement>>;
  flyInQueue: FlyInCommand[];
  onFlyInComplete: (id: string) => void;
  crushQueue: CrushTossCommand[];
  onCrushComplete: (id: string) => void;
  discountUnlocked: boolean;
}

interface ActiveFlight {
  id: string;
  instanceId: string;
  slotIndex: number;
  rig: CanRig;
  startTime: number;
  durationMs: number;
  startX: number;
  startY: number;
  startScale: number;
}

interface ActiveCrush {
  id: string;
  rig: CanRig;
  startTime: number;
  durationMs: number;
  startX: number;
  startY: number;
  baseScale: number;
}

// Em THREE.CylinderGeometry, u=0.5 (frente do rótulo) fica em -Z (PI rad).
// Rotacionar Math.PI traz u=0.5 exatamente para +Z (câmera); -0.45 rad mostra a frente num ângulo ~26-30°.
const FRONT_FACE_YAW = Math.PI;
const HERO_FRONT_YAW = Math.PI - 0.48;
const HERO_TILT_X = 0.22;

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Palco WebGL único e transparente sobre a viewport que sincroniza em 60fps:
 * 1) Todas as latinhas 3D encaixadas nos círculos pontilhados do engradado (~30° mostrando a frente);
 * 2) Animação 2D -> 3D (levanta da imagem do sabor, gira e desliza até o círculo);
 * 3) Animação de remoção (levanta do círculo, amassa via morphTarget e joga pra esquerda fora da tela).
 */
export function EnergyCrateStage3D({
  size,
  preloadFlavors = [],
  seatedCans,
  hoveredSlotIndex,
  slotElementsRef,
  flyInQueue,
  onFlyInComplete,
  crushQueue,
  onCrushComplete,
  discountUnlocked,
}: EnergyCrateStage3DProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const seatedRigsRef = useRef<Map<string, { rig: CanRig; slotIndex: number; flavorId: string; size: EnergyCanSize }>>(
    new Map(),
  );
  const activeFlightsRef = useRef<Map<string, ActiveFlight>>(new Map());
  const activeCrushesRef = useRef<Map<string, ActiveCrush>>(new Map());
  const hoveredRef = useRef<number | null>(hoveredSlotIndex);
  const discountRef = useRef<boolean>(discountUnlocked);
  const onFlyInCompleteRef = useRef(onFlyInComplete);
  const onCrushCompleteRef = useRef(onCrushComplete);
  const sizeRef = useRef(size);
  const reducedMotionRef = useRef(false);

  hoveredRef.current = hoveredSlotIndex;
  discountRef.current = discountUnlocked;
  onFlyInCompleteRef.current = onFlyInComplete;
  onCrushCompleteRef.current = onCrushComplete;
  sizeRef.current = size;

  // Inicializa Renderer + Camera Ortográfica mapeada 1:1 em pixels da viewport
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    reducedMotionRef.current =
      typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const getDims = () => {
      const rect = canvas.getBoundingClientRect();
      return {
        w: Math.max(1, Math.round(rect.width || window.innerWidth)),
        h: Math.max(1, Math.round(rect.height || window.innerHeight)),
      };
    };

    const { w, h } = getDims();
    const camera = new THREE.OrthographicCamera(0, w, 0, -h, -600, 600);
    camera.position.z = 260;

    const renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    renderer.toneMapping = THREE.NoToneMapping;
    rendererRef.current = renderer;
    cameraRef.current = camera;

    let lastW = w;
    let lastH = h;
    const syncRendererSize = () => {
      const dims = getDims();
      if (dims.w === lastW && dims.h === lastH) return dims;
      lastW = dims.w;
      lastH = dims.h;
      camera.right = dims.w;
      camera.bottom = -dims.h;
      camera.updateProjectionMatrix();
      renderer.setSize(dims.w, dims.h, false);
      return dims;
    };
    window.addEventListener('resize', syncRendererSize);

    let rafId = 0;
    const renderLoop = (now: number) => {
      rafId = window.requestAnimationFrame(renderLoop);
      syncRendererSize();
      const canvasRect = canvas.getBoundingClientRect();
      void discountRef.current;

      const flyingInstanceIds = new Set<string>();
      for (const flight of activeFlightsRef.current.values()) {
        flyingInstanceIds.add(flight.instanceId);
      }

      // 1) Atualiza todas as latinhas encaixadas nos círculos do engradado
      // A parte de baixo é recortada pela curva do círculo (uSlotClip), enquanto o topo faz overflow acima!
      const dpr = renderer.getPixelRatio();
      for (const [instanceId, entry] of seatedRigsRef.current.entries()) {
        const slotEl = slotElementsRef.current.get(entry.slotIndex);
        if (!slotEl || flyingInstanceIds.has(instanceId)) {
          entry.rig.group.visible = false;
          continue;
        }
        const rect = slotEl.getBoundingClientRect();
        const isVisibleInViewport = rect.bottom > -120 && rect.top < canvasRect.bottom + 120;
        entry.rig.group.visible = isVisibleInViewport;
        if (!isVisibleInViewport) continue;

        const cx = rect.left - canvasRect.left + rect.width / 2;
        const cyDom = rect.top - canvasRect.top + rect.height / 2;
        const cy = -cyDom;
        const slotRadius = Math.min(rect.width, rect.height) / 2;
        const targetUnitScale = Math.min(rect.width, rect.height) * 0.72;
        const isHovered = hoveredRef.current === entry.slotIndex;
        const hoverLift = isHovered && !reducedMotionRef.current ? 10 : 0;
        const idleBob = reducedMotionRef.current ? 0 : Math.sin(now * 0.0024 + entry.slotIndex * 0.9) * 1.4;

        const sizeScaleX = entry.size === '473ml' ? 1.0 : 0.86;
        const sizeScaleY = entry.size === '473ml' ? 1.14 : 0.94;
        const hoverScale = isHovered ? 1.05 : 1.0;

        // Desloca para cima para a base encaixar dentro da máscara circular inferior e o topo fazer overflow
        const verticalOverflowOffset = slotRadius * 0.42;
        entry.rig.group.position.set(cx, cy + verticalOverflowOffset + hoverLift + idleBob, 20);
        entry.rig.group.scale.set(
          targetUnitScale * sizeScaleX * hoverScale,
          targetUnitScale * sizeScaleY * hoverScale,
          targetUnitScale * sizeScaleX * hoverScale,
        );
        entry.rig.group.rotation.set(
          HERO_TILT_X - (isHovered ? 0.06 : 0),
          HERO_FRONT_YAW + (isHovered ? 0.14 : 0),
          isHovered ? -0.05 : 0,
        );

        // Coordenadas físicas exatas relativas ao canvas (imune à barra de endereço mobile)
        const cxGl = cx * dpr;
        const cyGl = (canvasRect.height - cyDom) * dpr;
        const rGl = Math.max(1, slotRadius - 2) * dpr;
        entry.rig.setSlotMask(cxGl, cyGl, rGl, true);
      }

      // 2) Atualiza animações 2D -> 3D (levanta da imagem, gira e encaixa no círculo ~30°)
      const finishedFlights: string[] = [];
      for (const [id, flight] of activeFlightsRef.current.entries()) {
        const tRaw = (now - flight.startTime) / flight.durationMs;
        if (tRaw >= 1) {
          finishedFlights.push(id);
          continue;
        }
        const slotEl = slotElementsRef.current.get(flight.slotIndex);
        if (!slotEl) {
          finishedFlights.push(id);
          continue;
        }
        const rect = slotEl.getBoundingClientRect();
        const slotRadius = Math.min(rect.width, rect.height) / 2;
        const endX = rect.left - canvasRect.left + rect.width / 2;
        const endY = -(rect.top - canvasRect.top + rect.height / 2) + slotRadius * 0.42;
        const endUnitScale = Math.min(rect.width, rect.height) * 0.72;

        const tPos = easeInOutCubic(tRaw);
        const arcLift = Math.sin(tRaw * Math.PI) * 95;
        const x = THREE.MathUtils.lerp(flight.startX, endX, tPos);
        const y = THREE.MathUtils.lerp(flight.startY, endY, tPos) + arcLift;
        const z = 30 + Math.sin(tRaw * Math.PI) * 140;

        // Levanta da tela (2D -> 3D scale pop) e pousa com bounce suave
        const scalePop = 1 + Math.sin(tRaw * Math.PI) * 0.32;
        const unitScale = THREE.MathUtils.lerp(flight.startScale, endUnitScale, easeOutBack(Math.min(1, tRaw))) * scalePop;
        const sizeScaleX = sizeRef.current === '473ml' ? 1.0 : 0.86;
        const sizeScaleY = sizeRef.current === '473ml' ? 1.14 : 0.94;

        flight.rig.group.position.set(x, y, z);
        flight.rig.group.scale.set(unitScale * sizeScaleX, unitScale * sizeScaleY, unitScale * sizeScaleX);

        // Começa de frente (2D -> FRONT_FACE_YAW), gira 360° e para exatamente em ~30° (HERO_FRONT_YAW)
        const spinYaw = THREE.MathUtils.lerp(FRONT_FACE_YAW, HERO_FRONT_YAW + Math.PI * 2, easeInOutCubic(tRaw));
        const tiltX = THREE.MathUtils.lerp(0, HERO_TILT_X, tPos) + Math.sin(tRaw * Math.PI) * 0.25;
        const rollZ = Math.sin(tRaw * Math.PI) * -0.22;
        flight.rig.group.rotation.set(tiltX, spinYaw, rollZ);
      }

      for (const id of finishedFlights) {
        const flight = activeFlightsRef.current.get(id);
        if (flight) {
          scene.remove(flight.rig.group);
          flight.rig.dispose();
          activeFlightsRef.current.delete(id);
          onFlyInCompleteRef.current(id);
        }
      }

      // 3) Atualiza animações de remoção (levanta do círculo, amassa a latinha e joga pra esquerda fora da tela)
      const finishedCrushes: string[] = [];
      for (const [id, crush] of activeCrushesRef.current.entries()) {
        const tRaw = (now - crush.startTime) / crush.durationMs;
        if (tRaw >= 1) {
          finishedCrushes.push(id);
          continue;
        }

        const sizeScaleX = sizeRef.current === '473ml' ? 1.0 : 0.86;
        const sizeScaleY = sizeRef.current === '473ml' ? 1.14 : 0.94;

        let x = crush.startX;
        let y = crush.startY;
        let z = 60;
        let crushAmount = 0;
        let rotX = HERO_TILT_X;
        let rotY = HERO_FRONT_YAW;
        let rotZ = 0;

        if (tRaw < 0.24) {
          // Fase 1: Levanta do círculo
          const p = easeOutBack(tRaw / 0.24);
          y = crush.startY + p * 46;
          z = 60 + p * 60;
          rotX = HERO_TILT_X - p * 0.12;
        } else if (tRaw < 0.56) {
          // Fase 2: Amassa a latinha com vibração tátil
          const p = (tRaw - 0.24) / 0.32;
          crushAmount = easeInOutCubic(p);
          const jitter = Math.sin(p * Math.PI * 6) * (1 - p) * 5;
          x = crush.startX + jitter;
          y = crush.startY + 46 + Math.sin(p * Math.PI) * 10;
          z = 120;
          rotY = HERO_FRONT_YAW + p * 0.65;
          rotZ = Math.sin(p * Math.PI * 3) * 0.14;
        } else {
          // Fase 3: Arremessada (tossed) para a esquerda fora da tela em arco balístico
          const p = (tRaw - 0.56) / 0.44;
          crushAmount = 1;
          const throwDist = crush.startX + 260;
          x = crush.startX - Math.pow(p, 1.35) * throwDist;
          y = crush.startY + 46 + Math.sin(p * Math.PI * 0.85) * 85 - p * p * 180;
          z = 120 - p * 40;
          rotX = HERO_TILT_X + p * 4.2;
          rotY = HERO_FRONT_YAW + 0.65 + p * 5.8;
          rotZ = p * 6.5;
        }

        crush.rig.setCrush(crushAmount);
        crush.rig.group.position.set(x, y, z);
        crush.rig.group.scale.set(
          crush.baseScale * sizeScaleX * 1.08,
          crush.baseScale * sizeScaleY * 1.08,
          crush.baseScale * sizeScaleX * 1.08,
        );
        crush.rig.group.rotation.set(rotX, rotY, rotZ);
      }

      for (const id of finishedCrushes) {
        const crush = activeCrushesRef.current.get(id);
        if (crush) {
          scene.remove(crush.rig.group);
          crush.rig.dispose();
          activeCrushesRef.current.delete(id);
          onCrushCompleteRef.current(id);
        }
      }

      renderer.render(scene, camera);
    };

    rafId = window.requestAnimationFrame(renderLoop);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', syncRendererSize);
      for (const entry of seatedRigsRef.current.values()) {
        scene.remove(entry.rig.group);
        entry.rig.dispose();
      }
      seatedRigsRef.current.clear();
      for (const f of activeFlightsRef.current.values()) {
        scene.remove(f.rig.group);
        f.rig.dispose();
      }
      activeFlightsRef.current.clear();
      for (const c of activeCrushesRef.current.values()) {
        scene.remove(c.rig.group);
        c.rig.dispose();
      }
      activeCrushesRef.current.clear();
      renderer.dispose();
      rendererRef.current = null;
      cameraRef.current = null;
      sceneRef.current = null;
    };
  }, [slotElementsRef]);

  // Aquece geometria, shaders customizados e texturas 360° de todos os sabores logo ao abrir a página
  useEffect(() => {
    if (preloadFlavors.length === 0) return;
    let cancelled = false;

    const runWarmup = () => {
      void preloadEnergyCanAssets(preloadFlavors, ['473ml', '269ml']).then((textures) => {
        if (cancelled) return;
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const camera = cameraRef.current;
        if (!renderer || !scene || !camera) return;

        for (const tex of textures) {
          renderer.initTexture(tex);
        }

        const firstActive = preloadFlavors.find((f) => f.active);
        if (firstActive) {
          const warmupRig = createCanRig(firstActive, sizeRef.current);
          warmupRig.group.position.set(-9999, -9999, -500);
          scene.add(warmupRig.group);
          renderer.compile(scene, camera);
          scene.remove(warmupRig.group);
          warmupRig.dispose();
        }
      });
    };

    const idleApi = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (typeof idleApi.requestIdleCallback === 'function') {
      const handle = idleApi.requestIdleCallback(runWarmup, { timeout: 600 });
      return () => {
        cancelled = true;
        idleApi.cancelIdleCallback?.(handle);
      };
    }

    const timer = window.setTimeout(runWarmup, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [preloadFlavors]);

  // Sincroniza latinhas encaixadas no engradado
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    const activeIds = new Set(seatedCans.map((c) => c.instanceId));
    // Remove latinhas que saíram
    for (const [id, entry] of seatedRigsRef.current.entries()) {
      if (!activeIds.has(id) || entry.size !== size) {
        scene.remove(entry.rig.group);
        entry.rig.dispose();
        seatedRigsRef.current.delete(id);
      }
    }

    // Adiciona novas latinhas
    for (const can of seatedCans) {
      const existing = seatedRigsRef.current.get(can.instanceId);
      if (existing) {
        existing.slotIndex = can.slotIndex;
      } else {
        const rig = createCanRig(can.flavor, size);
        scene.add(rig.group);
        seatedRigsRef.current.set(can.instanceId, {
          rig,
          slotIndex: can.slotIndex,
          flavorId: can.flavor.id,
          size,
        });
      }
    }
  }, [seatedCans, size]);

  // Processa fila de voos 2D -> 3D
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    for (const cmd of flyInQueue) {
      if (activeFlightsRef.current.has(cmd.id)) continue;
      if (reducedMotionRef.current) {
        onFlyInCompleteRef.current(cmd.id);
        continue;
      }
      const rig = createCanRig(cmd.flavor, size);
      scene.add(rig.group);
      activeFlightsRef.current.set(cmd.id, {
        id: cmd.id,
        instanceId: cmd.instanceId,
        slotIndex: cmd.slotIndex,
        rig,
        startTime: performance.now(),
        durationMs: 740,
        startX: cmd.sourceRect.left + cmd.sourceRect.width / 2,
        startY: -(cmd.sourceRect.top + cmd.sourceRect.height / 2),
        startScale: Math.max(36, Math.min(cmd.sourceRect.width, cmd.sourceRect.height) * 0.48),
      });
    }
  }, [flyInQueue, size]);

  // Processa fila de amassar + jogar pra esquerda fora da tela
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    for (const cmd of crushQueue) {
      if (activeCrushesRef.current.has(cmd.id)) continue;
      if (reducedMotionRef.current) {
        onCrushCompleteRef.current(cmd.id);
        continue;
      }
      const slotEl = slotElementsRef.current.get(cmd.slotIndex);
      if (!slotEl) {
        onCrushCompleteRef.current(cmd.id);
        continue;
      }
      const rect = slotEl.getBoundingClientRect();
      const canvasRect = canvasRef.current?.getBoundingClientRect();
      const slotRadius = Math.min(rect.width, rect.height) / 2;
      const rig = createCanRig(cmd.flavor, size);
      scene.add(rig.group);
      activeCrushesRef.current.set(cmd.id, {
        id: cmd.id,
        rig,
        startTime: performance.now(),
        durationMs: 820,
        startX: rect.left - (canvasRect?.left || 0) + rect.width / 2,
        startY: -(rect.top - (canvasRect?.top || 0) + rect.height / 2) + slotRadius * 0.42,
        baseScale: Math.min(rect.width, rect.height) * 0.72,
      });
    }
  }, [crushQueue, size, slotElementsRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        inlineSize: '100%',
        blockSize: '100%',
        pointerEvents: 'none',
        zIndex: 45,
      }}
    />
  );
}
