import { useEffect, useRef } from 'react'
import * as THREE from 'three'

export type MotionSceneKind = 'sort' | 'dispatch' | 'cook'

interface CookStashMotionCanvasProps {
  scene: MotionSceneKind
  className?: string
}

const FLOOR_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

// GLSL Shader 1: Transparent alignment grid + emerald verification sweep (整理料理单)
const SORT_FLOOR_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;

  void main() {
    vec2 g = abs(fract(vUv * 12.0 - 0.5) - 0.5) / fwidth(vUv * 12.0);
    float grid = 1.0 - min(min(g.x, g.y), 1.0);

    float sweepPos = fract(uTime * 0.28) * 1.4 - 0.2;
    float beam = exp(-pow((vUv.x - sweepPos) * 15.0, 2.0));
    float trailing = smoothstep(sweepPos + 0.04, sweepPos - 0.22, vUv.x) * step(vUv.x, sweepPos + 0.02);

    float rad = length(vUv - 0.5);
    float vignette = smoothstep(0.56, 0.14, rad);

    float gridAlpha = grid * 0.22 * vignette;
    float beamAlpha = (beam * 0.52 + trailing * 0.12) * vignette;
    float totalAlpha = clamp(gridAlpha + beamAlpha, 0.0, 0.72);

    vec3 gridCol = vec3(0.22, 0.26, 0.34);
    vec3 beamCol = vec3(0.06, 0.68, 0.45);
    vec3 col = mix(gridCol, beamCol, clamp(beamAlpha / max(totalAlpha, 0.001), 0.0, 1.0));
    gl_FragColor = vec4(col, totalAlpha);
  }
`

// GLSL Shader 2: Transparent concentric market broadcast radar rings (发送到料场)
const RADAR_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;

  void main() {
    vec2 p = vUv - 0.5;
    float r = length(p);
    float ring1 = exp(-pow((r - fract(uTime * 0.42) * 0.50) * 44.0, 2.0));
    float ring2 = exp(-pow((r - fract(uTime * 0.42 + 0.33) * 0.50) * 44.0, 2.0));
    float ring3 = exp(-pow((r - fract(uTime * 0.42 + 0.66) * 0.50) * 44.0, 2.0));
    float staticRing = exp(-pow((r - 0.34) * 75.0, 2.0)) * 0.38;
    float fade = smoothstep(0.5, 0.06, r);

    float pulse = (ring1 + ring2 + ring3) * fade * 0.75;
    float energy = pulse + staticRing;
    vec3 col = mix(vec3(0.28, 0.34, 0.44), vec3(0.06, 0.65, 0.44), clamp(pulse * 1.4, 0.0, 1.0));
    float alpha = clamp(energy * 0.85, 0.0, 0.85);
    gl_FragColor = vec4(col, alpha);
  }
`

// GLSL Shader 3: Transparent induction burner heat coil under skillet (平底锅炒料)
const BURNER_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;

  void main() {
    vec2 p = vUv - 0.5;
    float r = length(p);
    float pulse = 0.86 + 0.14 * sin(uTime * 4.5);

    float c1 = exp(-pow((r - 0.14) * 34.0, 2.0));
    float c2 = exp(-pow((r - 0.25) * 34.0, 2.0));
    float c3 = exp(-pow((r - 0.36) * 34.0, 2.0));
    float glow = exp(-r * 6.8) * 0.36;

    float heat = (c1 + c2 * 0.9 + c3 * 0.75 + glow) * pulse;
    vec3 col = mix(vec3(0.92, 0.36, 0.08), vec3(0.98, 0.64, 0.18), clamp(heat * 0.85, 0.0, 1.0));
    float alpha = clamp(heat * smoothstep(0.5, 0.34, r) * 0.9, 0.0, 0.88);
    gl_FragColor = vec4(col, alpha);
  }
`

function buildSmdChipMesh(isIc: boolean, accentColor: number): THREE.Group {
  const g = new THREE.Group()
  const bodyMat = new THREE.MeshStandardMaterial({
    color: isIc ? 0x383e4a : accentColor,
    roughness: isIc ? 0.44 : 0.42,
    metalness: isIc ? 0.16 : 0.12,
  })
  const metalMat = new THREE.MeshStandardMaterial({
    color: 0xeab954,
    roughness: 0.28,
    metalness: 0.46,
  })

  if (isIc) {
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.46), bodyMat)
    g.add(body)
    // Gold Pin-1 dot
    const dot = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.02, 12), metalMat)
    dot.position.set(-0.14, 0.075, -0.14)
    g.add(dot)
    for (let i = -1; i <= 1; i++) {
      for (const side of [-1, 1]) {
        const pin = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.035, 0.045), metalMat)
        pin.position.set(side * 0.26, -0.02, i * 0.13)
        g.add(pin)
      }
    }
  } else {
    // 0603 SMD capacitor / resistor
    const core = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.11, 0.15), bodyMat)
    g.add(core)
    const capMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.28, metalness: 0.42 })
    for (const side of [-1, 1]) {
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.118, 0.156), capMat)
      cap.position.set(side * 0.145, 0, 0)
      g.add(cap)
    }
  }
  return g
}

export function CookStashMotionCanvas({ scene: kind, className = '' }: CookStashMotionCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
    } catch {
      return
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.22
    host.appendChild(renderer.domElement)
    renderer.domElement.style.width = '100%'
    renderer.domElement.style.height = '100%'
    renderer.domElement.style.display = 'block'

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(36, 1.6, 0.1, 50)
    camera.position.set(0, 3.3, 4.9)
    camera.lookAt(0, 0, 0)

    scene.add(new THREE.HemisphereLight(0xffffff, 0x64748b, 1.45))
    const key = new THREE.DirectionalLight(0xfff8ee, 1.85)
    key.position.set(2.8, 5.5, 4.5)
    scene.add(key)
    const fill = new THREE.DirectionalLight(0xe2e8f0, 1.1)
    fill.position.set(-3.2, 2.6, 3.6)
    scene.add(fill)
    const rim = new THREE.DirectionalLight(0xfef3c7, 0.85)
    rim.position.set(0, 3.2, -3.5)
    scene.add(rim)

    const root = new THREE.Group()
    scene.add(root)

    const uniforms = { uTime: { value: 0 } }
    const disposables: { dispose: () => void }[] = []

    const track = <T extends { dispose: () => void }>(item: T): T => {
      disposables.push(item)
      return item
    }

    // Per-scene updater
    let updateScene: (t: number, dt: number) => void = () => undefined

    if (kind === 'sort') {
      // Scene 1: 整理料理单 — SMD components snapping into neat BOM rows under a GLSL laser scan
      const floorGeo = track(new THREE.PlaneGeometry(5.8, 3.8))
      const floorMat = track(
        new THREE.ShaderMaterial({
          vertexShader: FLOOR_VERT,
          fragmentShader: SORT_FLOOR_FRAG,
          uniforms,
          transparent: true,
        })
      )
      const floor = new THREE.Mesh(floorGeo, floorMat)
      floor.rotation.x = -Math.PI / 2
      floor.position.y = -0.15
      root.add(floor)

      const palette = [0xc9965b, 0x3b82f6, 0x10b981, 0xb8844c]
      interface SortChip {
        mesh: THREE.Group
        home: THREE.Vector3
        scatter: THREE.Vector3
        scatterRot: THREE.Euler
        phase: number
      }
      const chips: SortChip[] = []
      const cols = 4
      const rows = 3
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const idx = r * cols + c
          const isIc = c === 0 || idx === 5 || idx === 10
          const mesh = buildSmdChipMesh(isIc, palette[idx % palette.length])
          const home = new THREE.Vector3((c - 1.5) * 1.1, 0.02, (r - 1) * 0.85)
          const angle = idx * 1.7 + 0.4
          const scatter = new THREE.Vector3(
            home.x + Math.cos(angle) * 0.48,
            0.22 + (idx % 3) * 0.14,
            home.z + Math.sin(angle) * 0.42
          )
          const scatterRot = new THREE.Euler(
            Math.sin(angle) * 0.35,
            angle * 0.8,
            Math.cos(angle) * 0.25
          )
          root.add(mesh)
          chips.push({ mesh, home, scatter, scatterRot, phase: idx * 0.11 })
        }
      }

      // Translucent emerald laser bar
      const laserGeo = track(new THREE.PlaneGeometry(0.09, 3.1))
      const laserMat = track(
        new THREE.MeshBasicMaterial({
          color: 0x34d399,
          transparent: true,
          opacity: 0.72,
          side: THREE.DoubleSide,
        })
      )
      const laser = new THREE.Mesh(laserGeo, laserMat)
      laser.rotation.x = -Math.PI / 2
      laser.position.y = 0.24
      root.add(laser)

      updateScene = (t) => {
        const cycle = (t * 0.28) % 1
        // 0..0.38: magnetize into crisp BOM grid; 0.38..0.82: hold aligned while scanned; 0.82..1: soft float scatter
        let alignFactor = 1
        if (cycle < 0.28) {
          alignFactor = THREE.MathUtils.smoothstep(cycle, 0.0, 0.28)
        } else if (cycle > 0.82) {
          alignFactor = 1 - THREE.MathUtils.smoothstep(cycle, 0.82, 1.0)
        }
        const scanX = (cycle * 1.4 - 0.2 - 0.5) * 5.8
        laser.position.x = scanX
        laser.visible = cycle > 0.18 && cycle < 0.86

        for (const ch of chips) {
          ch.mesh.position.lerpVectors(ch.scatter, ch.home, alignFactor)
          ch.mesh.rotation.set(
            THREE.MathUtils.lerp(ch.scatterRot.x, 0, alignFactor),
            THREE.MathUtils.lerp(ch.scatterRot.y, 0, alignFactor),
            THREE.MathUtils.lerp(ch.scatterRot.z, 0, alignFactor)
          )
          // Little verification pop when laser crosses
          const scanDist = Math.abs(ch.mesh.position.x - scanX)
          if (alignFactor > 0.9 && scanDist < 0.35) {
            ch.mesh.position.y += (1 - scanDist / 0.35) * 0.14
          }
        }
      }
    } else if (kind === 'dispatch') {
      // Scene 2: 发送到料场 — Component reel parcel broadcasting GLSL radar pulses to orbiting stash nodes
      camera.position.set(0, 3.6, 5.2)
      camera.lookAt(0, 0.15, 0)

      const radarGeo = track(new THREE.PlaneGeometry(5.6, 5.6))
      const radarMat = track(
        new THREE.ShaderMaterial({
          vertexShader: FLOOR_VERT,
          fragmentShader: RADAR_FRAG,
          uniforms,
          transparent: true,
          depthWrite: false,
        })
      )
      const radar = new THREE.Mesh(radarGeo, radarMat)
      radar.rotation.x = -Math.PI / 2
      radar.position.y = -0.22
      root.add(radar)

      // Center component reel / parcel
      const parcel = new THREE.Group()
      const reelMat = track(new THREE.MeshStandardMaterial({ color: 0x343a46, roughness: 0.4, metalness: 0.2 }))
      const hubMat = track(new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.32, metalness: 0.12 }))
      const rimTop = new THREE.Mesh(track(new THREE.CylinderGeometry(0.68, 0.68, 0.06, 28)), reelMat)
      rimTop.position.y = 0.18
      const rimBot = new THREE.Mesh(track(new THREE.CylinderGeometry(0.68, 0.68, 0.06, 28)), reelMat)
      rimBot.position.y = -0.14
      const core = new THREE.Mesh(track(new THREE.CylinderGeometry(0.28, 0.28, 0.34, 20)), hubMat)
      core.position.y = 0.02
      const goldBand = new THREE.Mesh(
        track(new THREE.TorusGeometry(0.45, 0.03, 12, 32)),
        track(new THREE.MeshStandardMaterial({ color: 0xeab954, roughness: 0.28, metalness: 0.45 }))
      )
      goldBand.rotation.x = Math.PI / 2
      goldBand.position.y = 0.02
      parcel.add(rimTop, rimBot, core, goldBand)
      root.add(parcel)

      // Orbiting Chef Stash Nodes + flying signal packets
      const nodeCount = 5
      const nodes: { group: THREE.Group; beacon: THREE.Mesh; angle: number; radius: number }[] = []
      const packets: { mesh: THREE.Mesh; targetIdx: number; offset: number }[] = []
      const nodeGeo = track(new THREE.OctahedronGeometry(0.22, 0))
      const packetGeo = track(new THREE.SphereGeometry(0.065, 12, 12))

      for (let i = 0; i < nodeCount; i++) {
        const angle = (i / nodeCount) * Math.PI * 2
        const radius = 1.95
        const g = new THREE.Group()
        const mat = track(
          new THREE.MeshStandardMaterial({
            color: i % 2 === 0 ? 0x10b981 : 0x475569,
            emissive: i % 2 === 0 ? 0x059669 : 0x1e293b,
            emissiveIntensity: 0.25,
            roughness: 0.34,
            metalness: 0.25,
          })
        )
        const beacon = new THREE.Mesh(nodeGeo, mat)
        g.add(beacon)
        root.add(g)
        nodes.push({ group: g, beacon, angle, radius })

        const pMat = track(
          new THREE.MeshBasicMaterial({ color: i % 2 === 0 ? 0x059669 : 0xd97706 })
        )
        const pm = new THREE.Mesh(packetGeo, pMat)
        root.add(pm)
        packets.push({ mesh: pm, targetIdx: i, offset: i * 0.2 })
      }

      updateScene = (t) => {
        parcel.position.y = 0.22 + Math.sin(t * 2.2) * 0.1
        parcel.rotation.y = t * 0.75
        parcel.rotation.z = Math.sin(t * 1.4) * 0.08

        for (const n of nodes) {
          const a = n.angle + t * 0.32
          n.group.position.set(
            Math.cos(a) * n.radius,
            0.12 + Math.sin(t * 2 + n.angle) * 0.12,
            Math.sin(a) * n.radius * 0.72
          )
          n.beacon.rotation.y = -t * 1.2
        }

        for (const p of packets) {
          const u = (t * 0.55 + p.offset) % 1
          const target = nodes[p.targetIdx].group.position
          const start = parcel.position
          p.mesh.position.set(
            THREE.MathUtils.lerp(start.x, target.x, u),
            THREE.MathUtils.lerp(start.y, target.y, u) + Math.sin(u * Math.PI) * 0.85,
            THREE.MathUtils.lerp(start.z, target.z, u)
          )
          const s = Math.sin(u * Math.PI) * 1.15 + 0.2
          p.mesh.scale.setScalar(s)
        }
      }
    } else {
      // Scene 3: 平底锅炒料 — Cast-iron skillet tossing 3D SMD parts over GLSL induction coils
      camera.position.set(0.3, 2.85, 4.9)
      camera.lookAt(0.15, 0.35, 0)

      // Induction coil burner GLSL disc
      const burnerGeo = track(new THREE.PlaneGeometry(3.4, 3.4))
      const burnerMat = track(
        new THREE.ShaderMaterial({
          vertexShader: FLOOR_VERT,
          fragmentShader: BURNER_FRAG,
          uniforms,
          transparent: true,
          depthWrite: false,
        })
      )
      const burner = new THREE.Mesh(burnerGeo, burnerMat)
      burner.rotation.x = -Math.PI / 2
      burner.position.set(-0.25, -0.55, 0)
      root.add(burner)

      // Cast-iron skillet assembly
      const panGroup = new THREE.Group()
      panGroup.position.set(-0.25, -0.1, 0)
      const ironMat = track(
        new THREE.MeshStandardMaterial({ color: 0x323742, roughness: 0.46, metalness: 0.26 })
      )
      const handleMat = track(
        new THREE.MeshStandardMaterial({ color: 0xd49a60, roughness: 0.45, metalness: 0.14 })
      )

      const panBase = new THREE.Mesh(track(new THREE.CylinderGeometry(1.32, 1.12, 0.14, 36)), ironMat)
      panGroup.add(panBase)

      // Sloped pan wall (open cylinder)
      const wall = new THREE.Mesh(
        track(new THREE.CylinderGeometry(1.48, 1.32, 0.36, 36, 1, true)),
        track(
          new THREE.MeshStandardMaterial({
            color: 0x3c424f,
            roughness: 0.42,
            metalness: 0.28,
            side: THREE.DoubleSide,
          })
        )
      )
      wall.position.y = 0.22
      panGroup.add(wall)

      // Rim bevel ring
      const rimRing = new THREE.Mesh(track(new THREE.TorusGeometry(1.48, 0.045, 12, 36)), ironMat)
      rimRing.rotation.x = Math.PI / 2
      rimRing.position.y = 0.4
      panGroup.add(rimRing)

      // Skillet handle extending right
      const neck = new THREE.Mesh(track(new THREE.BoxGeometry(0.65, 0.09, 0.2)), ironMat)
      neck.position.set(1.7, 0.38, 0)
      neck.rotation.z = 0.16
      const grip = new THREE.Mesh(track(new THREE.CylinderGeometry(0.11, 0.13, 1.05, 16)), handleMat)
      grip.rotation.z = Math.PI / 2 - 0.16
      grip.position.set(2.38, 0.5, 0)
      panGroup.add(neck, grip)
      root.add(panGroup)

      // Warm under-glow light
      const heatLight = new THREE.PointLight(0xff8c38, 2.2, 6)
      heatLight.position.set(-0.25, -0.25, 0.2)
      root.add(heatLight)

      // 14 sizzling miniature SMD parts tossed inside the skillet!
      interface TossedPart {
        mesh: THREE.Group
        baseX: number
        baseZ: number
        phase: number
        peakH: number
        spin: THREE.Vector3
      }
      const parts: TossedPart[] = []
      const colors = [0xc9965b, 0x34d399, 0xe8b86d, 0x60a5fa, 0xf4f2ee]
      for (let i = 0; i < 14; i++) {
        const isIc = i % 3 === 0
        const m = buildSmdChipMesh(isIc, colors[i % colors.length])
        m.scale.setScalar(isIc ? 0.72 : 0.95)
        const ang = (i / 14) * Math.PI * 2 + (i % 3) * 0.4
        const rad = 0.18 + ((i * 37) % 100) / 145
        root.add(m)
        parts.push({
          mesh: m,
          baseX: -0.25 + Math.cos(ang) * rad,
          baseZ: Math.sin(ang) * rad * 0.85,
          phase: (i * 0.065) % 0.35,
          peakH: 0.72 + ((i * 29) % 100) / 120,
          spin: new THREE.Vector3(2.8 + (i % 3), 3.4 + (i % 4), 2.2 + (i % 2)),
        })
      }

      // Tiny rising heat sparks
      const sparkCount = 18
      const sparkPos = new Float32Array(sparkCount * 3)
      const sparkGeo = track(new THREE.BufferGeometry())
      sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3))
      const sparkMat = track(
        new THREE.PointsMaterial({ color: 0xea580c, size: 0.08, transparent: true, opacity: 0.85 })
      )
      const sparks = new THREE.Points(sparkGeo, sparkMat)
      root.add(sparks)

      updateScene = (t) => {
        // Periodic chef skillet wrist-flick every ~1.65s
        const period = 1.65
        const u = (t % period) / period
        const flick = Math.sin(u * Math.PI * 2)
        const tossImpulse = u < 0.25 ? Math.sin((u / 0.25) * Math.PI) : 0

        panGroup.position.y = -0.1 + tossImpulse * 0.2
        panGroup.position.x = -0.25 - tossImpulse * 0.14
        panGroup.rotation.z = flick * 0.08 + tossImpulse * 0.16
        panGroup.rotation.x = Math.cos(u * Math.PI * 2) * 0.04

        for (const p of parts) {
          // Ballistic arc launched right after wrist-flick
          const airT = (u - 0.08 - p.phase * 0.35 + 1) % 1
          const flightLen = 0.68
          if (airT < flightLen) {
            const f = airT / flightLen
            const arc = 4 * f * (1 - f) // clean parabola 0 -> 1 -> 0
            p.mesh.position.set(
              p.baseX + Math.sin(f * Math.PI) * 0.16,
              0.04 + arc * p.peakH,
              p.baseZ + Math.cos(f * Math.PI) * 0.08
            )
            p.mesh.rotation.set(f * p.spin.x * Math.PI, f * p.spin.y * Math.PI, f * p.spin.z * Math.PI)
          } else {
            p.mesh.position.set(p.baseX, 0.04 + tossImpulse * 0.16, p.baseZ)
            p.mesh.rotation.set(0, p.phase * 8, 0)
          }
        }

        const arr = sparkGeo.attributes.position.array as Float32Array
        for (let i = 0; i < sparkCount; i++) {
          const su = (t * 0.55 + i / sparkCount) % 1
          const a = i * 2.1 + t * 0.9
          const r = 0.25 + su * 0.95
          arr[i * 3] = -0.25 + Math.cos(a) * r
          arr[i * 3 + 1] = 0.15 + su * 1.9
          arr[i * 3 + 2] = Math.sin(a) * r * 0.8
        }
        sparkGeo.attributes.position.needsUpdate = true
      }
    }

    const resize = () => {
      const w = Math.max(1, host.clientWidth)
      const h = Math.max(1, host.clientHeight)
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(host)

    let targetRotY = 0
    let targetRotX = 0
    const onMove = (e: PointerEvent) => {
      const rect = host.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const nx = (e.clientX - rect.left) / rect.width - 0.5
      const ny = (e.clientY - rect.top) / rect.height - 0.5
      targetRotY = THREE.MathUtils.clamp(nx * 0.32, -0.22, 0.22)
      targetRotX = THREE.MathUtils.clamp(ny * 0.18, -0.14, 0.14)
    }
    const onLeave = () => {
      targetRotY = 0
      targetRotX = 0
    }
    host.addEventListener('pointermove', onMove, { passive: true })
    host.addEventListener('pointerleave', onLeave)

    let visible = true
    let pageHidden = document.hidden
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const onVisChange = () => {
      pageHidden = document.hidden
    }
    document.addEventListener('visibilitychange', onVisChange)
    const io = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true
      },
      { threshold: 0.05 }
    )
    io.observe(host)

    let raf = 0
    const clock = new THREE.Clock()
    let elapsed = 0
    // Always draw initial crisp frame (also serves as static frame under prefers-reduced-motion)
    uniforms.uTime.value = 1.2
    updateScene(1.2, 0.016)
    renderer.render(scene, camera)

    const animate = () => {
      if (reducedMotion) return
      raf = window.requestAnimationFrame(animate)
      if (!visible || pageHidden) return
      const dt = Math.min(clock.getDelta(), 0.05)
      elapsed += dt
      uniforms.uTime.value = elapsed
      root.rotation.y = THREE.MathUtils.lerp(root.rotation.y, targetRotY, 0.08)
      root.rotation.x = THREE.MathUtils.lerp(root.rotation.x, targetRotX, 0.08)
      updateScene(elapsed, dt)
      renderer.render(scene, camera)
    }
    animate()

    return () => {
      window.cancelAnimationFrame(raf)
      document.removeEventListener('visibilitychange', onVisChange)
      host.removeEventListener('pointermove', onMove)
      host.removeEventListener('pointerleave', onLeave)
      ro.disconnect()
      io.disconnect()
      for (const d of disposables) d.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    }
  }, [kind])

  return (
    <div
      ref={hostRef}
      className={`relative h-full w-full overflow-hidden ${className}`}
    />
  )
}
