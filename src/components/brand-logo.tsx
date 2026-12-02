import { useId } from 'react'

interface BrandLogoProps {
  className?: string
  watermark?: boolean
}

/**
 * 电子料理 · 光弧标识
 * 灵感源自深黑磨砂圆角底 + 银白丝缕光弧（monochrome obsidian & luminous silk arc）。
 */
export function BrandLogo({ className = 'size-8', watermark = false }: BrandLogoProps) {
  const uid = useId().replace(/:/g, '')

  if (watermark) {
    return (
      <svg
        viewBox="0 0 128 128"
        fill="none"
        aria-hidden="true"
        className={className}
      >
        <rect
          x="4"
          y="4"
          width="120"
          height="120"
          rx="26"
          stroke="currentColor"
          strokeWidth="2.5"
        />
        <path
          d="M 106 4 C 42 32, 37 98, 92 124"
          stroke="currentColor"
          strokeWidth="6"
          strokeLinecap="round"
        />
        <path
          d="M 112 6 C 50 34, 46 98, 99 124"
          stroke="currentColor"
          strokeWidth="2"
          strokeOpacity="0.65"
        />
      </svg>
    )
  }

  return (
    <svg
      viewBox="0 0 128 128"
      fill="none"
      aria-label="电子料理 Logo"
      className={className}
    >
      <defs>
        <clipPath id={`sq-${uid}`}>
          <rect width="128" height="128" rx="28" />
        </clipPath>
        <radialGradient id={`cr-${uid}`} cx="85%" cy="52%" r="65%">
          <stop offset="0%" stopColor="#26282e" />
          <stop offset="65%" stopColor="#191a1f" />
          <stop offset="100%" stopColor="#0d0e11" />
        </radialGradient>
        <linearGradient id={`ab-${uid}`} x1="108" y1="0" x2="88" y2="128" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#d4d7de" stopOpacity="0.72" />
          <stop offset="32%" stopColor="#ffffff" stopOpacity="1" />
          <stop offset="56%" stopColor="#f3f4f6" stopOpacity="0.98" />
          <stop offset="82%" stopColor="#b8bcc6" stopOpacity="0.82" />
          <stop offset="100%" stopColor="#7c808a" stopOpacity="0.45" />
        </linearGradient>
        <linearGradient id={`as-${uid}`} x1="114" y1="0" x2="96" y2="128" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#a6abb6" stopOpacity="0.45" />
          <stop offset="50%" stopColor="#ffffff" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#9095a0" stopOpacity="0.3" />
        </linearGradient>
        <filter id={`gl-${uid}`} x="-30%" y="-20%" width="160%" height="140%">
          <feGaussianBlur stdDeviation="3.2" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <g clipPath={`url(#sq-${uid})`}>
        <rect width="128" height="128" fill="#050507" />
        <path
          d="M 116 -10 C 48 22, 42 104, 102 138 L 138 138 L 138 -10 Z"
          fill={`url(#cr-${uid})`}
        />
        <path
          d="M 112 -8 C 40 24, 34 102, 94 136"
          stroke="#ffffff"
          strokeOpacity="0.22"
          strokeWidth="11"
          strokeLinecap="round"
          filter={`url(#gl-${uid})`}
        />
        <path
          d="M 109 -8 C 36 25, 31 102, 91 136"
          stroke={`url(#as-${uid})`}
          strokeWidth="1.4"
          strokeOpacity="0.55"
        />
        <path
          d="M 112 -8 C 41 25, 36 102, 95 136"
          stroke={`url(#ab-${uid})`}
          strokeWidth="3.2"
          filter={`url(#gl-${uid})`}
        />
        <path
          d="M 114 -8 C 44 26, 39 102, 97 136"
          stroke="#ffffff"
          strokeWidth="1.35"
          strokeOpacity="0.96"
        />
        <path
          d="M 118 -8 C 50 28, 45 103, 102 136"
          stroke={`url(#as-${uid})`}
          strokeWidth="1.1"
          strokeOpacity="0.6"
        />
        <path
          d="M 115 -6 C 46 34, 41 94, 99 134"
          stroke="#ffffff"
          strokeWidth="0.7"
          strokeOpacity="0.55"
        />
      </g>
    </svg>
  )
}
