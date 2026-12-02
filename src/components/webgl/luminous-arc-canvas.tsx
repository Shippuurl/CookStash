import { useEffect, useRef } from 'react'
import * as THREE from 'three'

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position, 1.0);
  }
`

const FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;
  uniform vec2 uMouse;
  uniform vec2 uRes;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  void main() {
    vec2 uv = vUv;
    float aspect = uRes.x / max(uRes.y, 1.0);
    vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

    // Subtle pointer parallax on eclipse center (framed cleanly to the right)
    vec2 center = vec2(0.76 * aspect, 0.0) + (uMouse - 0.5) * vec2(-0.06, 0.05);
    float dist = length(p - center);

    // Breathing luminous eclipse radius
    float baseR = 0.56 * aspect + sin(uTime * 0.45) * 0.008;
    float d = abs(dist - baseR);

    // Inner obsidian crescent fill on the right + pitch-black void on the left
    float innerMask = smoothstep(baseR + 0.015, baseR - 0.06, dist);
    vec3 col = vec3(0.012, 0.012, 0.016);
    col += innerMask * vec3(0.11, 0.114, 0.128) * (0.78 + 0.22 * sin(uTime * 0.3 + uv.y * 2.0));

    // Multi-filament silver-white glowing arcs (inspired by eclipse refraction ribbons)
    float angle = atan(p.y - center.y, p.x - center.x);
    float wave1 = sin(angle * 4.0 + uTime * 0.55) * 0.0035;
    float wave2 = cos(angle * 7.0 - uTime * 0.8) * 0.0028;
    float wave3 = sin(angle * 11.0 + uTime * 1.1) * 0.0018;

    float coreArc = exp(-pow(abs(dist - (baseR + wave1)) * 110.0, 1.35));
    float silkArc1 = exp(-pow(abs(dist - (baseR + 0.012 + wave2)) * 68.0, 1.3)) * 0.52;
    float silkArc2 = exp(-pow(abs(dist - (baseR - 0.010 + wave3)) * 82.0, 1.3)) * 0.34;
    float halo = exp(-d * 13.5) * 0.24;

    // Brighter focus along the sweeping left belly of the eclipse
    float belly = smoothstep(-0.25, 0.95, cos(angle - 3.14159));
    float arcEnergy = (coreArc * 1.05 + silkArc1 + silkArc2 + halo) * (0.32 + 0.72 * belly);

    // Crisp monochrome silver-white arc tint
    vec3 arcColor = mix(vec3(0.76, 0.78, 0.84), vec3(1.0, 0.99, 0.98), coreArc);
    col += arcColor * arcEnergy;

    // Very subtle interactive pointer mist
    vec2 mp = (uMouse - 0.5) * vec2(aspect, 1.0);
    float mGlow = exp(-length(p - mp) * 3.8) * 0.06;
    col += vec3(0.95, 0.94, 0.90) * mGlow;

    // Delicate film grain to prevent gradient banding
    float grain = (hash(uv * uRes + fract(uTime)) - 0.5) * 0.018;
    col += grain;

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`

export function LuminousArcCanvas({ className = '' }: { className?: string }) {
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'low-power' })
    } catch {
      return
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    host.appendChild(renderer.domElement)
    renderer.domElement.style.width = '100%'
    renderer.domElement.style.height = '100%'
    renderer.domElement.style.display = 'block'

    const scene = new THREE.Scene()
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)

    const uniforms = {
      uTime: { value: 0 },
      uMouse: { value: new THREE.Vector2(0.5, 0.5) },
      uRes: { value: new THREE.Vector2(host.clientWidth || 600, host.clientHeight || 800) },
    }
    const targetMouse = new THREE.Vector2(0.5, 0.5)

    const geo = new THREE.PlaneGeometry(2, 2)
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms,
    })
    const quad = new THREE.Mesh(geo, mat)
    scene.add(quad)

    const resize = () => {
      const w = Math.max(1, host.clientWidth)
      const h = Math.max(1, host.clientHeight)
      renderer.setSize(w, h, false)
      uniforms.uRes.value.set(w, h)
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(host)

    const onPointerMove = (e: PointerEvent) => {
      const rect = host.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      targetMouse.set(
        THREE.MathUtils.clamp((e.clientX - rect.left) / rect.width, 0, 1),
        THREE.MathUtils.clamp(1 - (e.clientY - rect.top) / rect.height, 0, 1)
      )
    }
    window.addEventListener('pointermove', onPointerMove, { passive: true })

    let visible = true
    const io = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true
      },
      { threshold: 0.05 }
    )
    io.observe(host)

    let raf = 0
    const clock = new THREE.Clock()
    const animate = () => {
      raf = window.requestAnimationFrame(animate)
      if (!visible) return
      const dt = Math.min(clock.getDelta(), 0.05)
      uniforms.uTime.value += dt
      uniforms.uMouse.value.lerp(targetMouse, 0.06)
      renderer.render(scene, camera)
    }
    animate()

    return () => {
      window.cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', onPointerMove)
      ro.disconnect()
      io.disconnect()
      geo.dispose()
      mat.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    }
  }, [])

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 overflow-hidden bg-[#050507] ${className}`}
    />
  )
}
