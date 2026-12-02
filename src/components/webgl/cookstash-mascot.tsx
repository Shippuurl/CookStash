import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'

export type MascotMood = 'idle' | 'cooking' | 'happy' | 'scanning' | 'matched' | 'wink'

const MOOD_ORDER: MascotMood[] = ['idle', 'cooking', 'happy', 'scanning', 'matched', 'wink']

const MOOD_ACCENT: Record<MascotMood, string> = {
  idle: '#f4f2ee',
  cooking: '#fb923c',
  happy: '#34d399',
  scanning: '#38bdf8',
  matched: '#fbbf24',
  wink: '#a7f3d0',
}

interface CookStashMascotProps {
  mood?: MascotMood
  size?: 'hero' | 'mini'
  interactive?: boolean
  className?: string
  onPoke?: (nextMood: MascotMood) => void
}

const OLED_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const OLED_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D uTex;
  uniform float uTime;

  void main() {
    vec4 tex = texture2D(uTex, vUv);
    // Subtle OLED pixel-matrix scanlines + glass vignette
    float scan = 0.90 + 0.10 * sin(vUv.y * 96.0 + uTime * 2.0);
    float edge = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x)
               * smoothstep(0.0, 0.08, vUv.y) * smoothstep(1.0, 0.92, vUv.y);
    vec3 bg = vec3(0.025, 0.027, 0.035);
    vec3 col = mix(bg, tex.rgb * 1.18, tex.a) * scan;
    // Soft diagonal glass sheen
    float sheen = smoothstep(0.55, 0.95, vUv.x * 0.6 + vUv.y * 0.5) * 0.06;
    col += vec3(sheen) * edge;
    gl_FragColor = vec4(col, 1.0);
  }
`

function drawPixelFace(
  ctx: CanvasRenderingContext2D,
  mood: MascotMood,
  blink: boolean,
  scanPhase: number
) {
  const W = 24
  const H = 16
  ctx.clearRect(0, 0, W, H)

  const px = (x: number, y: number, color: string) => {
    ctx.fillStyle = color
    ctx.fillRect(x, y, 1, 1)
  }

  const drawGrid = (ox: number, oy: number, rows: string[], color: string) => {
    rows.forEach((row, ry) => {
      for (let rx = 0; rx < row.length; rx++) {
        if (row[rx] === '#') px(ox + rx, oy + ry, color)
      }
    })
  }

  const eyeCol = '#f8f7f4'
  const accent = MOOD_ACCENT[mood]

  if (mood === 'scanning') {
    const barX = Math.floor(((Math.sin(scanPhase * 3.2) + 1) * 0.5) * 16) + 2
    for (let x = 2; x < 22; x++) {
      px(x, 7, '#0ea5e955')
      px(x, 8, '#0ea5e955')
    }
    for (let dx = 0; dx < 5; dx++) {
      px(barX + dx, 6, '#38bdf8')
      px(barX + dx, 7, '#e0f2fe')
      px(barX + dx, 8, '#38bdf8')
    }
    // Tiny mouth tick
    drawGrid(10, 12, ['####'], '#38bdf8')
    return
  }

  if (blink && (mood === 'idle' || mood === 'happy')) {
    drawGrid(4, 7, ['####'], eyeCol)
    drawGrid(16, 7, ['####'], eyeCol)
    drawGrid(10, 11, ['.##.'], accent)
    return
  }

  switch (mood) {
    case 'idle':
      drawGrid(5, 4, ['.##.', '####', '####', '####', '.##.'], eyeCol)
      drawGrid(15, 4, ['.##.', '####', '####', '####', '.##.'], eyeCol)
      drawGrid(10, 11, ['#..#', '.##.'], '#d4d7de')
      break
    case 'cooking':
      // Determined > < eyes + warm sizzling cheeks
      drawGrid(4, 4, ['##..', '..##', '....', '..##', '##..'], '#fff7ed')
      drawGrid(16, 4, ['..##', '##..', '....', '##..', '..##'], '#fff7ed')
      drawGrid(3, 10, ['##'], '#fb923c')
      drawGrid(19, 10, ['##'], '#fb923c')
      drawGrid(10, 11, ['####'], '#fdba74')
      break
    case 'happy':
      drawGrid(4, 5, ['.##.', '#..#', '#..#'], eyeCol)
      drawGrid(16, 5, ['.##.', '#..#', '#..#'], eyeCol)
      drawGrid(9, 10, ['#....#', '.####.'], '#34d399')
      break
    case 'matched':
      // Sparkling star eyes
      drawGrid(4, 4, ['..#..', '..#..', '#####', '..#..', '..#..'], '#fde68a')
      drawGrid(15, 4, ['..#..', '..#..', '#####', '..#..', '..#..'], '#fde68a')
      drawGrid(10, 11, ['#..#', '.##.'], '#34d399')
      break
    case 'wink':
      drawGrid(5, 4, ['.##.', '####', '####', '.##.'], eyeCol)
      drawGrid(16, 6, ['.##.', '#..#'], '#a7f3d0')
      drawGrid(10, 11, ['#..#', '.##.'], '#a7f3d0')
      break
  }
}

function createChipSurfaceTextures(): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const S = 128
  const colCanvas = document.createElement('canvas')
  colCanvas.width = S
  colCanvas.height = S
  const cctx = colCanvas.getContext('2d')!
  cctx.fillStyle = '#3a3f4b'
  cctx.fillRect(0, 0, S, S)

  const bumpCanvas = document.createElement('canvas')
  bumpCanvas.width = S
  bumpCanvas.height = S
  const bctx = bumpCanvas.getContext('2d')!
  bctx.fillStyle = '#808080'
  bctx.fillRect(0, 0, S, S)

  // Deterministic brushed ceramic-epoxy grain (reads clearly straight-on)
  let seed = 1337
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }
  for (let y = 0; y < S; y += 2) {
    const streak = Math.floor((rand() - 0.5) * 14)
    cctx.fillStyle = `rgb(${58 + streak}, ${63 + streak}, ${75 + streak})`
    cctx.fillRect(0, y, S, 1)
  }
  for (let i = 0; i < 1400; i++) {
    const x = Math.floor(rand() * S)
    const y = Math.floor(rand() * S)
    const v = Math.floor((rand() - 0.5) * 24)
    cctx.fillStyle = `rgb(${60 + v}, ${66 + v}, ${78 + v})`
    cctx.fillRect(x, y, 2, 2)
    const bv = 128 + v * 2
    bctx.fillStyle = `rgb(${bv}, ${bv}, ${bv})`
    bctx.fillRect(x, y, 2, 2)
  }
  // Subtle machined perimeter silkscreen hairline
  cctx.strokeStyle = 'rgba(226, 232, 240, 0.16)'
  cctx.lineWidth = 2
  cctx.strokeRect(5, 5, S - 10, S - 10)

  const map = new THREE.CanvasTexture(colCanvas)
  map.wrapS = THREE.RepeatWrapping
  map.wrapT = THREE.RepeatWrapping
  map.colorSpace = THREE.SRGBColorSpace
  const bumpMap = new THREE.CanvasTexture(bumpCanvas)
  bumpMap.wrapS = THREE.RepeatWrapping
  bumpMap.wrapT = THREE.RepeatWrapping
  return { map, bumpMap }
}

function createChamferedChipGeometry(): THREE.ExtrudeGeometry {
  const s = new THREE.Shape()
  const w = 0.86
  const h = 0.72
  const c = 0.16
  s.moveTo(-w + c, -h)
  s.lineTo(w - c, -h)
  s.lineTo(w, -h + c)
  s.lineTo(w, h - c)
  s.lineTo(w - c, h)
  s.lineTo(-w + c, h)
  s.lineTo(-w, h - c)
  s.lineTo(-w, -h + c)
  s.closePath()
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: 0.78,
    bevelEnabled: true,
    bevelThickness: 0.09,
    bevelSize: 0.08,
    bevelSegments: 3,
  })
  geo.center()
  return geo
}

export function CookStashMascot({
  mood: externalMood,
  size = 'hero',
  interactive = true,
  className = '',
  onPoke,
}: CookStashMascotProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [localMood, setLocalMood] = useState<MascotMood>(externalMood ?? 'idle')
  const moodRef = useRef<MascotMood>(externalMood ?? 'idle')
  const pokeVelocityRef = useRef(0)

  useEffect(() => {
    if (externalMood) {
      setLocalMood(externalMood)
      moodRef.current = externalMood
    }
  }, [externalMood])

  useEffect(() => {
    moodRef.current = localMood
  }, [localMood])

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
    renderer.toneMappingExposure = 1.24
    host.appendChild(renderer.domElement)
    renderer.domElement.style.width = '100%'
    renderer.domElement.style.height = '100%'
    renderer.domElement.style.display = 'block'

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 30)
    // Generous vertical headroom so elastic hop never clips the top edge
    camera.position.set(0, 0.24, size === 'hero' ? 5.9 : 5.15)
    camera.lookAt(0, 0.22, 0)

    // Front-readable studio 4-point lighting (crisp texture & bevels at neutral angle)
    scene.add(new THREE.HemisphereLight(0xf8fafc, 0x475569, 1.45))
    const frontKey = new THREE.DirectionalLight(0xfff9f0, 1.85)
    frontKey.position.set(-1.9, 1.8, 5.4)
    scene.add(frontKey)
    const frontFill = new THREE.DirectionalLight(0xe2e8f0, 1.15)
    frontFill.position.set(3.2, 1.2, 4.2)
    scene.add(frontFill)
    const rimLight = new THREE.DirectionalLight(0xfef3c7, 0.95)
    rimLight.position.set(0.0, 3.6, -3.2)
    scene.add(rimLight)

    const disposables: { dispose: () => void }[] = []
    const track = <T extends { dispose: () => void }>(d: T): T => {
      disposables.push(d)
      return d
    }

    const mascot = new THREE.Group()
    scene.add(mascot)

    // 1. Chamfered QFP brushed graphite chip body (readable straight-on)
    const bodyGeo = track(createChamferedChipGeometry())
    const { map: bodyMap, bumpMap: bodyBump } = createChipSurfaceTextures()
    track(bodyMap)
    track(bodyBump)
    const bodyMat = track(
      new THREE.MeshStandardMaterial({
        color: 0xdbe2ee,
        map: bodyMap,
        bumpMap: bodyBump,
        bumpScale: 0.025,
        roughness: 0.46,
        metalness: 0.12,
      })
    )
    const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat)
    mascot.add(bodyMesh)

    // Gold Pin-1 corner marker dot on top-left bezel
    const goldMat = track(
      new THREE.MeshStandardMaterial({
        color: 0xf2c96b,
        roughness: 0.28,
        metalness: 0.48,
      })
    )
    const pinDot = new THREE.Mesh(track(new THREE.CylinderGeometry(0.055, 0.055, 0.03, 14)), goldMat)
    pinDot.rotation.x = Math.PI / 2
    pinDot.position.set(-0.62, 0.52, 0.49)
    mascot.add(pinDot)

    // 2. 8 Gull-wing gold IC pins (4 left, 4 right)
    const leftPins: THREE.Group[] = []
    const rightPins: THREE.Group[] = []
    const pinUpperGeo = track(new THREE.BoxGeometry(0.24, 0.075, 0.1))
    const pinFootGeo = track(new THREE.BoxGeometry(0.08, 0.14, 0.1))
    const pinYPositions = [-0.39, -0.13, 0.13, 0.39]
    for (const py of pinYPositions) {
      for (const side of [-1, 1]) {
        const pg = new THREE.Group()
        pg.position.set(side * 0.93, py, 0.02)
        const arm = new THREE.Mesh(pinUpperGeo, goldMat)
        arm.position.set(side * 0.08, 0, 0)
        const tip = new THREE.Mesh(pinFootGeo, goldMat)
        tip.position.set(side * 0.19, -0.05, 0)
        pg.add(arm, tip)
        mascot.add(pg)
        if (side < 0) leftPins.push(pg)
        else rightPins.push(pg)
      }
    }

    // 3. Sculpted matte warm-white Chef's Toque (厨师帽) crown
    const hatGroup = new THREE.Group()
    hatGroup.position.set(0, 0.82, 0)
    const ceramicWhite = track(
      new THREE.MeshStandardMaterial({
        color: 0xf4f2ee,
        roughness: 0.42,
        metalness: 0.04,
      })
    )
    const hatBand = new THREE.Mesh(track(new THREE.CylinderGeometry(0.46, 0.50, 0.24, 24)), ceramicWhite)
    hatBand.position.y = 0.08
    hatGroup.add(hatBand)

    // Single glowing status pill LED on toque brim
    const statusMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x34d399,
        emissive: 0x34d399,
        emissiveIntensity: 1.4,
        roughness: 0.2,
      })
    )
    const statusPill = new THREE.Mesh(track(new THREE.BoxGeometry(0.26, 0.06, 0.06)), statusMat)
    statusPill.position.set(0, 0.08, 0.49)
    hatGroup.add(statusPill)

    // 3 soft billowing puffs on top of toque
    const puffGeo = track(new THREE.SphereGeometry(0.28, 18, 16))
    const puffCenter = new THREE.Mesh(puffGeo, ceramicWhite)
    puffCenter.position.set(0, 0.34, 0)
    puffCenter.scale.set(1.12, 0.95, 1.05)
    const puffLeft = new THREE.Mesh(puffGeo, ceramicWhite)
    puffLeft.position.set(-0.26, 0.27, 0.02)
    puffLeft.scale.set(0.88, 0.82, 0.88)
    const puffRight = new THREE.Mesh(puffGeo, ceramicWhite)
    puffRight.position.set(0.26, 0.27, 0.02)
    puffRight.scale.set(0.88, 0.82, 0.88)
    hatGroup.add(puffCenter, puffLeft, puffRight)
    mascot.add(hatGroup)

    // 4. Recessed glossy OLED pixel-matrix visor
    const bezel = new THREE.Mesh(
      track(new THREE.BoxGeometry(1.36, 0.92, 0.06)),
      track(new THREE.MeshStandardMaterial({ color: 0x0b0b0f, roughness: 0.15, metalness: 0.5 }))
    )
    bezel.position.set(0, -0.02, 0.47)
    mascot.add(bezel)

    const faceCanvas = document.createElement('canvas')
    faceCanvas.width = 24
    faceCanvas.height = 16
    const faceCtx = faceCanvas.getContext('2d')!
    const faceTex = track(new THREE.CanvasTexture(faceCanvas))
    faceTex.magFilter = THREE.NearestFilter
    faceTex.minFilter = THREE.NearestFilter
    faceTex.colorSpace = THREE.SRGBColorSpace

    const oledUniforms = {
      uTex: { value: faceTex },
      uTime: { value: 0 },
    }
    const visorMat = track(
      new THREE.ShaderMaterial({
        vertexShader: OLED_VERT,
        fragmentShader: OLED_FRAG,
        uniforms: oledUniforms,
      })
    )
    const visor = new THREE.Mesh(track(new THREE.PlaneGeometry(1.24, 0.82)), visorMat)
    visor.position.set(0, -0.02, 0.505)
    mascot.add(visor)

    // 5. Tiny floating voxel sparks when poked / cooking
    const sparkCount = 10
    const sparkPos = new Float32Array(sparkCount * 3)
    const sparkGeo = track(new THREE.BufferGeometry())
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3))
    const sparkMat = track(
      new THREE.PointsMaterial({ color: 0xfde68a, size: 0.09, transparent: true, opacity: 0.85 })
    )
    const sparks = new THREE.Points(sparkGeo, sparkMat)
    mascot.add(sparks)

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

    let targetYaw = 0
    let targetPitch = 0
    const onMove = (e: PointerEvent) => {
      const rect = host.getBoundingClientRect()
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      const dx = THREE.MathUtils.clamp((e.clientX - cx) / Math.max(window.innerWidth * 0.45, 220), -1, 1)
      const dy = THREE.MathUtils.clamp((e.clientY - cy) / Math.max(window.innerHeight * 0.45, 220), -1, 1)
      targetYaw = dx * 0.46
      targetPitch = dy * 0.28
    }
    window.addEventListener('pointermove', onMove, { passive: true })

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
    let hopY = 0
    let spinPulse = 0
    let lastMoodDrawn: MascotMood | null = null
    let lastBlink = false

    const renderFrame = (dt: number) => {
      elapsed += dt
      oledUniforms.uTime.value = elapsed

      const curMood = moodRef.current

      // Bounded elastic micro-hop + squash/stretch on poke (never leaves viewport)
      if (pokeVelocityRef.current !== 0 || hopY > 0.001) {
        hopY += pokeVelocityRef.current * dt
        pokeVelocityRef.current -= 18.0 * dt
        if (hopY > 0.18) {
          hopY = 0.18
          if (pokeVelocityRef.current > 0) pokeVelocityRef.current = 0
        }
        if (hopY <= 0) {
          hopY = 0
          pokeVelocityRef.current = 0
        }
        spinPulse = Math.max(0, spinPulse - dt * 2.4)
      }

      const stretch = 1 + hopY * 0.45
      const squash = 1 / Math.sqrt(stretch)
      mascot.scale.set(squash, stretch, squash)

      // Natural idle hover + cooking rhythm (suppressed when reduced-motion is requested)
      const bobSpeed = curMood === 'cooking' ? 6.2 : 2.1
      const bobAmp = reducedMotion ? 0 : curMood === 'cooking' ? 0.06 : 0.045
      mascot.position.y = Math.sin(elapsed * bobSpeed) * bobAmp + hopY

      // Smooth spring pointer tracking
      mascot.rotation.y = reducedMotion
        ? 0
        : THREE.MathUtils.lerp(
            mascot.rotation.y,
            targetYaw + Math.sin(elapsed * 0.9) * 0.06 + spinPulse * 0.45,
            0.1
          )
      mascot.rotation.x = reducedMotion ? 0 : THREE.MathUtils.lerp(mascot.rotation.x, targetPitch, 0.1)
      mascot.rotation.z = reducedMotion ? 0 : Math.sin(elapsed * (curMood === 'cooking' ? 5.2 : 1.3)) * 0.04

      // Hat subtle secondary follow-through
      hatGroup.rotation.z = -mascot.rotation.z * 1.4
      const accentHex = new THREE.Color(MOOD_ACCENT[curMood])
      statusMat.color.lerp(accentHex, 0.15)
      statusMat.emissive.lerp(accentHex, 0.15)

      // Gull-wing IC pin wiggle
      const wiggleAmp = reducedMotion ? 0 : curMood === 'happy' || curMood === 'cooking' || hopY > 0.02 ? 0.18 : 0.035
      const wiggleFreq = curMood === 'cooking' ? 12 : 4.5
      leftPins.forEach((p, idx) => {
        p.rotation.z = Math.sin(elapsed * wiggleFreq + idx * 0.9) * wiggleAmp
      })
      rightPins.forEach((p, idx) => {
        p.rotation.z = -Math.sin(elapsed * wiggleFreq + idx * 0.9) * wiggleAmp
      })

      // Update spark cloud
      const showSparks = !reducedMotion && (curMood === 'cooking' || curMood === 'matched' || hopY > 0.01)
      sparks.visible = showSparks
      if (showSparks) {
        const arr = sparkGeo.attributes.position.array as Float32Array
        for (let i = 0; i < sparkCount; i++) {
          const u = (elapsed * 0.9 + i / sparkCount) % 1
          const a = i * 1.9 + elapsed * 1.8
          const r = 0.65 + u * 0.55
          arr[i * 3] = Math.cos(a) * r
          arr[i * 3 + 1] = 0.35 + u * 1.05
          arr[i * 3 + 2] = Math.sin(a) * 0.45
        }
        sparkGeo.attributes.position.needsUpdate = true
      }

      // Redraw OLED pixel face on blink / mood change / scanning
      const blinkCycle = elapsed % 4.1
      const blink = !reducedMotion && blinkCycle > 3.92
      if (curMood === 'scanning' || curMood !== lastMoodDrawn || blink !== lastBlink) {
        drawPixelFace(faceCtx, curMood, blink, elapsed)
        faceTex.needsUpdate = true
        lastMoodDrawn = curMood
        lastBlink = blink
      }

      renderer.render(scene, camera)
    }

    const animate = () => {
      raf = window.requestAnimationFrame(animate)
      if (!visible || pageHidden) return
      const dt = Math.min(clock.getDelta(), 0.05)
      if (reducedMotion && lastMoodDrawn === moodRef.current && hopY <= 0.001 && pokeVelocityRef.current === 0) {
        return
      }
      renderFrame(dt)
    }
    renderFrame(0.016)
    animate()

    return () => {
      window.cancelAnimationFrame(raf)
      document.removeEventListener('visibilitychange', onVisChange)
      window.removeEventListener('pointermove', onMove)
      ro.disconnect()
      io.disconnect()
      for (const d of disposables) d.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    }
  }, [size])

  function handlePoke() {
    if (!interactive) return
    const nextIdx = (MOOD_ORDER.indexOf(localMood) + 1) % MOOD_ORDER.length
    const next = MOOD_ORDER[nextIdx]
    setLocalMood(next)
    pokeVelocityRef.current = 2.1
    onPoke?.(next)
  }

  return (
    <div
      ref={hostRef}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={handlePoke}
      onKeyDown={(e) => {
        if (interactive && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          handlePoke()
        }
      }}
      className={`select-none ${interactive ? 'cursor-pointer' : ''} ${className}`}
    />
  )
}
