import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { CalibrationMap } from './domain';
import { formatValue, type Cell, type CellRange } from './editor/tableOps';
import { heatRgb, normalizer } from './ui/palette';

interface Props {
  map: CalibrationMap;
  range: CellRange;
  focus: Cell;
  onSelect: (cell: Cell, extend: boolean) => void;
  resetKey: number;
  decimals: number;
  /** Operating point in axis units, drawn as a separate marker. */
  trace?: { x: number; y: number } | null;
  /** Active theme. Scene colors come from CSS tokens, so a change triggers a rebuild. */
  theme?: string;
}

interface Layout {
  cols: number;
  rows: number;
  positions: Float32Array;
}

interface SceneState {
  renderer: THREE.WebGLRenderer;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  surface: THREE.Group;
  selection: THREE.Group;
  traceMarker: THREE.Group;
  mesh: THREE.Mesh | null;
  layout: Layout | null;
  userMoved: boolean;
  request: () => void;
  fit: () => void;
}

const WIDTH = 9;
const DEPTH = 5.6;
const BASE = 0.35;
const HEIGHT = 3.2;
const VIEW_DIRECTION = new THREE.Vector3(5.2, 7, 11).normalize();
/** Points the default view must show: floor, tick labels, axis titles, value scale, ceiling. */
const KEY_POINTS = (
  [
    [-WIDTH / 2, 0, -DEPTH / 2],
    [WIDTH / 2, 0, -DEPTH / 2],
    [-WIDTH / 2 - 0.3, -0.3, DEPTH / 2 + 0.6],
    [WIDTH / 2 + 0.4, -0.3, DEPTH / 2 + 0.6],
    [-1.5, -0.35, DEPTH / 2 + 1.3],
    [1.5, -0.35, DEPTH / 2 + 1.3],
    [-WIDTH / 2 - 0.9, -0.25, -DEPTH / 2],
    [-WIDTH / 2 - 2.9, -0.35, -0.2],
    [WIDTH / 2 + 0.45, BASE + HEIGHT + 0.25, -DEPTH / 2],
    [WIDTH / 2 + 1.6, BASE + HEIGHT + 0.2, -DEPTH / 2],
    [WIDTH / 2 + 1.6, BASE - 0.2, -DEPTH / 2],
    [-WIDTH / 2, BASE + HEIGHT, -DEPTH / 2],
    [-WIDTH / 2, BASE + HEIGHT, DEPTH / 2],
    [WIDTH / 2, BASE + HEIGHT, DEPTH / 2],
  ] as const
).map(([x, y, z]) => new THREE.Vector3(x, y, z));
const SCENE_CENTER = new THREE.Box3().setFromPoints(KEY_POINTS).getCenter(new THREE.Vector3());
const COLORS = {
  plasma: 0x6fe4ff,
  trace: 0xff5fd2,
};

/** Grid and label colors are theme tokens (--surface-*) defined in styles.css. */
function scenePalette(element: HTMLElement) {
  const css = getComputedStyle(element);
  const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    grid: token('--surface-grid', '#3b2f66'),
    wire: token('--surface-wire', '#1a0f30'),
    label: token('--surface-label', '#b9b0e0'),
    title: token('--surface-title', '#e4defc'),
  };
}

function glowTexture(color: string) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, color);
  gradient.addColorStop(0.25, color.replace(/[\d.]+\)$/, '0.55)'));
  gradient.addColorStop(1, color.replace(/[\d.]+\)$/, '0)'));
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function label(text: string, position: THREE.Vector3, height: number, color: string, weight = 500) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = `${weight} 40px "DM Sans", "Segoe UI", sans-serif`;
  ctx.font = font;
  const width = Math.ceil(ctx.measureText(text).width) + 24;
  canvas.width = width;
  canvas.height = 64;
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, width / 2, 33);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    }),
  );
  sprite.position.copy(position);
  sprite.scale.set((height * width) / 64, height, 1);
  sprite.renderOrder = 10;
  return sprite;
}

function orb(color: number, glow: string, radius: number) {
  const group = new THREE.Group();
  group.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(radius, 24, 16),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.55),
      }),
    ),
  );
  const halo = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture(glow),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  halo.scale.setScalar(radius * 9);
  group.add(halo);
  return group;
}

function dispose(group: THREE.Object3D) {
  group.traverse((object) => {
    const item = object as THREE.Mesh;
    item.geometry?.dispose();
    const materials = item.material
      ? Array.isArray(item.material)
        ? item.material
        : [item.material]
      : [];
    for (const material of materials) {
      (material as THREE.SpriteMaterial).map?.dispose();
      material.dispose();
    }
  });
  group.clear();
}

/** Map axis values to scene coordinates; nonuniform breakpoints keep their real spacing. */
function axisScale(values: number[], size: number) {
  const low = values[0];
  const span = values[values.length - 1] - low;
  return (value: number) => ((value - low) / span) * size - size / 2;
}

function locate(values: number[], value: number) {
  const clamped = Math.max(values[0], Math.min(values[values.length - 1], value));
  let i = 0;
  while (i < values.length - 2 && clamped > values[i + 1]) i++;
  const t = (clamped - values[i]) / (values[i + 1] - values[i]);
  return { i, t, value: clamped };
}

/** A lit WebGL surface. Values and nonuniform breakpoints determine every vertex. */
export default function MapSurface({
  map,
  range,
  focus,
  onSelect,
  resetKey,
  decimals,
  trace,
  theme,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const state = useRef<SceneState | null>(null);
  const latest = useRef({ map, onSelect, decimals });
  latest.current = { map, onSelect, decimals };
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const host = container.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setUnavailable(true);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    renderer.domElement.setAttribute(
      'aria-label',
      'Interactive 3D calibration surface. Drag to rotate, scroll to zoom, click a point to select it, Shift-click to extend. Use the table for keyboard editing.',
    );
    renderer.domElement.setAttribute('role', 'img');
    host.prepend(renderer.domElement);

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xd9d0ff, 0x1d1236, 1.9));
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(4, 10, 7);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x6fe4ff, 0.9);
    rim.position.set(-7, 3, -8);
    scene.add(rim);
    const surface = new THREE.Group();
    const selection = new THREE.Group();
    const traceMarker = orb(COLORS.trace, 'rgba(255, 95, 210, 1)', 0.1);
    traceMarker.visible = false;
    scene.add(surface, selection, traceMarker);

    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.1;
    controls.minDistance = 4;
    controls.maxDistance = 40;
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = Math.PI / 2 - 0.03;
    controls.target.copy(SCENE_CENTER);

    let frame = 0;
    const draw = () => {
      frame = 0;
      const moving = controls.update();
      renderer.render(scene, camera);
      if (moving) request();
    };
    const request = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    /**
     * Frame every key point from the default direction: find the closest distance that keeps
     * all points in view, then shift the target so their projection is centered, and repeat.
     */
    const fit = () => {
      const forward = VIEW_DIRECTION.clone().negate();
      const right = new THREE.Vector3().crossVectors(forward, camera.up).normalize();
      const up = new THREE.Vector3().crossVectors(right, forward).normalize();
      const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
      const tanH = tanV * camera.aspect;
      const target = SCENE_CENTER.clone();
      const distanceFor = (center: THREE.Vector3) => {
        let required = 0;
        for (const point of KEY_POINTS) {
          const offset = point.clone().sub(center);
          const depth = offset.dot(forward);
          required = Math.max(
            required,
            Math.abs(offset.dot(right)) / tanH - depth,
            Math.abs(offset.dot(up)) / tanV - depth,
          );
        }
        return required;
      };
      let distance = distanceFor(target);
      for (let pass = 0; pass < 3; pass++) {
        const eye = target.clone().addScaledVector(VIEW_DIRECTION, distance);
        let left = Infinity;
        let rightmost = -Infinity;
        let bottom = Infinity;
        let top = -Infinity;
        for (const point of KEY_POINTS) {
          const offset = point.clone().sub(eye);
          const depth = offset.dot(forward);
          const sx = offset.dot(right) / (depth * tanH);
          const sy = offset.dot(up) / (depth * tanV);
          left = Math.min(left, sx);
          rightmost = Math.max(rightmost, sx);
          bottom = Math.min(bottom, sy);
          top = Math.max(top, sy);
        }
        target
          .addScaledVector(right, ((left + rightmost) / 2) * distance * tanH)
          .addScaledVector(up, ((bottom + top) / 2) * distance * tanV);
        distance = distanceFor(target);
      }
      controls.target.copy(target);
      camera.position
        .copy(target)
        .addScaledVector(
          VIEW_DIRECTION,
          THREE.MathUtils.clamp(distance * 1.04, controls.minDistance, controls.maxDistance),
        );
      controls.update();
      request();
    };
    const s: SceneState = {
      renderer,
      camera,
      controls,
      surface,
      selection,
      traceMarker,
      mesh: null,
      layout: null,
      userMoved: false,
      request,
      fit,
    };
    state.current = s;

    const resize = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      if (!s.userMoved) fit();
      request();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();
    controls.addEventListener('change', request);
    controls.addEventListener('start', () => (s.userMoved = true));

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const nearestVertex = (event: PointerEvent) => {
      if (!s.mesh || !s.layout) return null;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        (-(event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObject(s.mesh)[0];
      if (!hit) return null;
      const { positions, cols } = s.layout;
      let nearest = 0;
      let distance = Infinity;
      for (let i = 0; i < positions.length / 3; i++) {
        const dx = positions[i * 3] - hit.point.x;
        const dy = positions[i * 3 + 1] - hit.point.y;
        const dz = positions[i * 3 + 2] - hit.point.z;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < distance) {
          distance = d;
          nearest = i;
        }
      }
      return { row: Math.floor(nearest / cols), col: nearest % cols };
    };

    let startX = 0;
    let startY = 0;
    let hoverFrame = 0;
    const down = (event: PointerEvent) => {
      startX = event.clientX;
      startY = event.clientY;
    };
    const up = (event: PointerEvent) => {
      if (event.button !== 0 || Math.hypot(event.clientX - startX, event.clientY - startY) > 5)
        return;
      const cell = nearestVertex(event);
      if (cell) latest.current.onSelect(cell, event.shiftKey);
    };
    const move = (event: PointerEvent) => {
      if (event.buttons) return;
      cancelAnimationFrame(hoverFrame);
      hoverFrame = requestAnimationFrame(() => {
        const tip = tooltip.current;
        if (!tip) return;
        const cell = nearestVertex(event);
        if (!cell) {
          tip.hidden = true;
          renderer.domElement.style.cursor = 'grab';
          return;
        }
        const { map, decimals } = latest.current;
        const rect = host.getBoundingClientRect();
        tip.hidden = false;
        tip.replaceChildren();
        const value = document.createElement('strong');
        value.textContent = `${formatValue(map.values[cell.row][cell.col], decimals)} ${map.unit}`;
        const where = document.createElement('span');
        where.textContent = `${map.xAxis.values[cell.col].toLocaleString()} ${map.xAxis.unit} · ${map.yAxis.values[cell.row].toLocaleString()} ${map.yAxis.unit}`;
        tip.append(value, where);
        const x = Math.min(event.clientX - rect.left + 14, rect.width - tip.offsetWidth - 8);
        const y = Math.max(event.clientY - rect.top - tip.offsetHeight - 12, 8);
        tip.style.transform = `translate(${x}px, ${y}px)`;
        renderer.domElement.style.cursor = 'pointer';
      });
    };
    const leave = () => {
      cancelAnimationFrame(hoverFrame);
      if (tooltip.current) tooltip.current.hidden = true;
    };
    const lost = (event: Event) => {
      event.preventDefault();
      setUnavailable(true);
    };
    const canvas = renderer.domElement;
    canvas.style.cursor = 'grab';
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerleave', leave);
    canvas.addEventListener('webglcontextlost', lost);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(hoverFrame);
      observer.disconnect();
      controls.dispose();
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('webglcontextlost', lost);
      dispose(scene);
      renderer.dispose();
      canvas.remove();
      state.current = null;
    };
  }, []);

  // Rebuild the surface, grid, and labels only when the map data or the theme changes.
  useEffect(() => {
    const s = state.current;
    if (!s) return;
    let active = true;
    const build = () => {
      if (!active) return;
      const tones = scenePalette(container.current!);
      dispose(s.surface);
      const cols = map.xAxis.values.length;
      const rows = map.yAxis.values.length;
      const heat = normalizer(map.values);
      const toX = axisScale(map.xAxis.values, WIDTH);
      const toZ = axisScale(map.yAxis.values, DEPTH);
      const positions = new Float32Array(rows * cols * 3);
      const colors = new Float32Array(rows * cols * 3);
      const indices: number[] = [];
      const edges: number[] = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const t = heat.at(map.values[r][c]);
          positions.set(
            [toX(map.xAxis.values[c]), BASE + t * HEIGHT, toZ(map.yAxis.values[r])],
            i * 3,
          );
          const color = new THREE.Color().setRGB(
            ...(heatRgb(t).map((v) => v / 255) as [number, number, number]),
            THREE.SRGBColorSpace,
          );
          colors.set([color.r, color.g, color.b], i * 3);
          if (c < cols - 1) edges.push(i, i + 1);
          if (r < rows - 1) edges.push(i, i + cols);
          if (c < cols - 1 && r < rows - 1)
            indices.push(i, i + cols, i + 1, i + 1, i + cols, i + cols + 1);
        }
      }
      s.layout = { cols, rows, positions };
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          side: THREE.DoubleSide,
          roughness: 0.48,
          metalness: 0.08,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        }),
      );
      s.surface.add(mesh);
      s.mesh = mesh;
      const wire = new THREE.BufferGeometry();
      wire.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      wire.setIndex(edges);
      s.surface.add(
        new THREE.LineSegments(
          wire,
          new THREE.LineBasicMaterial({ color: tones.wire, transparent: true, opacity: 0.5 }),
        ),
      );

      const floor: number[] = [];
      const ticks = (count: number) => Math.max(1, Math.ceil(count / 7));
      map.xAxis.values.forEach((value, c) => {
        const x = toX(value);
        floor.push(x, 0, -DEPTH / 2, x, 0, DEPTH / 2);
        if (c % ticks(cols) === 0 || c === cols - 1)
          s.surface.add(
            label(
              value.toLocaleString(),
              new THREE.Vector3(x, -0.05, DEPTH / 2 + 0.45),
              0.3,
              tones.label,
            ),
          );
      });
      map.yAxis.values.forEach((value, r) => {
        const z = toZ(value);
        floor.push(-WIDTH / 2, 0, z, WIDTH / 2, 0, z);
        if (r % ticks(rows) === 0 || r === rows - 1)
          s.surface.add(
            label(
              value.toLocaleString(),
              new THREE.Vector3(-WIDTH / 2 - 0.55, -0.05, z),
              0.3,
              tones.label,
            ),
          );
      });
      const floorGeometry = new THREE.BufferGeometry();
      floorGeometry.setAttribute('position', new THREE.Float32BufferAttribute(floor, 3));
      s.surface.add(
        new THREE.LineSegments(
          floorGeometry,
          new THREE.LineBasicMaterial({ color: tones.grid, transparent: true, opacity: 0.75 }),
        ),
      );
      s.surface.add(
        label(
          `${map.xAxis.name} (${map.xAxis.unit})`,
          new THREE.Vector3(0, -0.1, DEPTH / 2 + 1.05),
          0.36,
          tones.title,
          600,
        ),
        label(
          `${map.yAxis.name} (${map.yAxis.unit})`,
          new THREE.Vector3(-WIDTH / 2 - 1.55, -0.1, -0.2),
          0.34,
          tones.title,
          600,
        ),
      );
      const scaleX = WIDTH / 2 + 0.45;
      const scaleZ = -DEPTH / 2;
      const scale = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(scaleX, BASE, scaleZ),
        new THREE.Vector3(scaleX, BASE + HEIGHT, scaleZ),
      ]);
      s.surface.add(new THREE.Line(scale, new THREE.LineBasicMaterial({ color: tones.grid })));
      s.surface.add(
        label(
          `${formatValue(heat.low, decimals)} ${map.unit}`,
          new THREE.Vector3(scaleX + 0.75, BASE, scaleZ),
          0.3,
          tones.label,
        ),
        label(
          `${formatValue(heat.high, decimals)} ${map.unit}`,
          new THREE.Vector3(scaleX + 0.75, BASE + HEIGHT, scaleZ),
          0.3,
          tones.label,
        ),
      );
      s.request();
    };
    build();
    // Canvas labels need the bundled font; redraw once it has loaded.
    if (document.fonts && document.fonts.status !== 'loaded') void document.fonts.ready.then(build);
    return () => {
      active = false;
    };
  }, [map, decimals, theme]);

  // Selection outline and active-cell orb are cheap to rebuild on their own.
  useEffect(() => {
    const s = state.current;
    if (!s?.layout) return;
    dispose(s.selection);
    const { positions, cols } = s.layout;
    const point = (r: number, c: number, lift = 0.03) =>
      new THREE.Vector3(
        positions[(r * cols + c) * 3],
        positions[(r * cols + c) * 3 + 1] + lift,
        positions[(r * cols + c) * 3 + 2],
      );
    if (range.top !== range.bottom || range.left !== range.right) {
      const loop: THREE.Vector3[] = [];
      for (let c = range.left; c <= range.right; c++) loop.push(point(range.top, c));
      for (let r = range.top + 1; r <= range.bottom; r++) loop.push(point(r, range.right));
      for (let c = range.right - 1; c >= range.left; c--) loop.push(point(range.bottom, c));
      for (let r = range.bottom - 1; r > range.top; r--) loop.push(point(r, range.left));
      s.selection.add(
        new THREE.LineLoop(
          new THREE.BufferGeometry().setFromPoints(loop),
          new THREE.LineBasicMaterial({
            color: COLORS.plasma,
            depthTest: false,
            transparent: true,
          }),
        ),
      );
      const dots: THREE.Vector3[] = [];
      for (let r = range.top; r <= range.bottom; r++)
        for (let c = range.left; c <= range.right; c++) dots.push(point(r, c, 0.02));
      s.selection.add(
        new THREE.Points(
          new THREE.BufferGeometry().setFromPoints(dots),
          new THREE.PointsMaterial({
            color: COLORS.plasma,
            size: 5,
            sizeAttenuation: false,
            depthTest: false,
            transparent: true,
            opacity: 0.85,
          }),
        ),
      );
    }
    const at = point(focus.row, focus.col, 0);
    const marker = orb(COLORS.plasma, 'rgba(111, 228, 255, 1)', 0.1);
    marker.position.copy(at);
    marker.renderOrder = 5;
    s.selection.add(marker);
    s.selection.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(at.x, 0, at.z), at]),
        new THREE.LineBasicMaterial({ color: COLORS.plasma, transparent: true, opacity: 0.55 }),
      ),
    );
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.12, 0.17, 32),
      new THREE.MeshBasicMaterial({
        color: COLORS.plasma,
        transparent: true,
        opacity: 0.6,
        side: THREE.DoubleSide,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(at.x, 0.005, at.z);
    s.selection.add(ring);
    s.request();
  }, [map, range.top, range.left, range.bottom, range.right, focus.row, focus.col]);

  useEffect(() => {
    const s = state.current;
    if (!s?.layout) return;
    if (!trace) {
      if (s.traceMarker.visible) {
        s.traceMarker.visible = false;
        s.request();
      }
      return;
    }
    const xs = map.xAxis.values;
    const ys = map.yAxis.values;
    const cx = locate(xs, trace.x);
    const ry = locate(ys, trace.y);
    const v = (r: number, c: number) => map.values[r][c];
    const value =
      (1 - ry.t) * ((1 - cx.t) * v(ry.i, cx.i) + cx.t * v(ry.i, cx.i + 1)) +
      ry.t * ((1 - cx.t) * v(ry.i + 1, cx.i) + cx.t * v(ry.i + 1, cx.i + 1));
    const heat = normalizer(map.values);
    s.traceMarker.position.set(
      axisScale(xs, WIDTH)(cx.value),
      BASE + heat.at(value) * HEIGHT + 0.02,
      axisScale(ys, DEPTH)(ry.value),
    );
    s.traceMarker.visible = true;
    s.request();
  }, [map, trace]);

  useEffect(() => {
    const s = state.current;
    if (!s || !resetKey) return;
    s.userMoved = false;
    s.fit();
  }, [resetKey]);

  return (
    <div className="map-surface" ref={container}>
      <div className="surface-tooltip" ref={tooltip} hidden role="status" aria-live="off" />
      {unavailable && (
        <div className="surface-unavailable" role="status">
          <strong>3D rendering is unavailable on this device.</strong>
          <span>Use the table to inspect every value.</span>
        </div>
      )}
    </div>
  );
}
