import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type { EnergyCanSize, EnergyFlavorItem } from '../../types/domain';
import { createCanRig } from './EnergyCanMesh';

interface EnergyCanPreview3DProps {
  flavor: EnergyFlavorItem;
  size?: EnergyCanSize;
  height?: number;
  allowCrushTest?: boolean;
}

/**
 * Preview 3D interativo da latinha usando a mesma geometria única otimizada.
 * Usado no `/back` para validar a textura 3D gerada pela IA antes de salvar.
 */
export function EnergyCanPreview3D({
  flavor,
  size = '473ml',
  height = 220,
  allowCrushTest = false,
}: EnergyCanPreview3DProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const crushTargetRef = useRef(0);
  const [crushed, setCrushed] = useState(false);

  useEffect(() => {
    crushTargetRef.current = crushed ? 1 : 0;
  }, [crushed]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const width = Math.max(160, host.clientWidth || 220);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 50);
    camera.position.set(0, 0.2, 4.1);
    camera.lookAt(0, 0, 0);

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.NoToneMapping;
    host.innerHTML = '';
    host.appendChild(renderer.domElement);

    const rig = createCanRig(flavor, size);
    // Ângulo inicial ~30º mostrando a frente limpa (u=0.5 em Math.PI)
    rig.group.rotation.y = Math.PI - 0.48;
    rig.group.rotation.x = 0.16;
    scene.add(rig.group);

    let dragging = false;
    let lastX = 0;
    let userYaw = Math.PI - 0.48;
    let currentCrush = 0;
    let rafId = 0;

    const onPointerDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      renderer.domElement.setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      userYaw += dx * 0.012;
    };
    const onPointerUp = (e: PointerEvent) => {
      dragging = false;
      if (renderer.domElement.hasPointerCapture(e.pointerId)) {
        renderer.domElement.releasePointerCapture(e.pointerId);
      }
    };

    renderer.domElement.style.cursor = 'grab';
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const animate = () => {
      rafId = window.requestAnimationFrame(animate);
      if (!dragging) {
        userYaw += 0.008;
      }
      rig.group.rotation.y = userYaw;
      currentCrush += (crushTargetRef.current - currentCrush) * 0.14;
      rig.setCrush(currentCrush);
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      window.cancelAnimationFrame(rafId);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      rig.dispose();
      renderer.dispose();
    };
  }, [flavor, size, height]);

  return (
    <div style={{ display: 'grid', gap: '0.45rem', justifyItems: 'center' }}>
      <div
        ref={hostRef}
        style={{
          inlineSize: '100%',
          blockSize: `${height}px`,
          borderRadius: '14px',
          background: 'radial-gradient(circle at 50% 35%, rgba(52, 211, 153, 0.14), rgba(10, 15, 23, 0.96) 72%)',
          overflow: 'hidden',
        }}
        aria-label={`Pré-visualização 3D de ${flavor.name}`}
      />
      {allowCrushTest && (
        <button
          type="button"
          className="m3-btn m3-btn--outlined"
          style={{ minBlockSize: '34px', fontSize: '0.82rem' }}
          onClick={() => setCrushed((prev) => !prev)}
        >
          {crushed ? 'Desamassar preview' : 'Testar amassar lata'}
        </button>
      )}
    </div>
  );
}
