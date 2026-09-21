interface SprayLogoProps {
  className?: string;
}

export default function SprayLogo({ className = 'w-20 h-20' }: SprayLogoProps) {
  return (
    <svg viewBox="0 0 200 200" className={className} role="img" aria-label="FumiTec">
      <g className="animate-spin-slow" style={{ transformOrigin: '100px 100px' }}>
        <circle cx="100" cy="100" r="88" fill="none" stroke="rgba(52,211,153,0.35)" strokeWidth="2" strokeDasharray="6 10" />
      </g>

      <circle cx="100" cy="100" r="62" fill="rgba(52,211,153,0.08)" />

      {/* Cuerpo de la boquilla */}
      <rect x="82" y="16" width="36" height="46" rx="9" fill="#10b981" />
      <rect x="78" y="40" width="44" height="10" rx="5" fill="#047857" />
      <path d="M100 52 L84 70 L116 70 Z" fill="#10b981" />
      <rect x="94" y="12" width="12" height="10" rx="3" fill="#047857" />

      {/* Corriente de aspersion */}
      <g strokeLinecap="round" strokeLinejoin="round" fill="none">
        <path id="spray1" d="M100 70 C 82 92, 74 118, 70 146" stroke="#34d399" strokeWidth="3"
              className="animate-spray-flow" strokeDasharray="4 14"
              opacity="0.85" />
        <path id="sprayc" d="M100 70 C 97 98, 99 122, 100 150" stroke="#6ee7b7" strokeWidth="3.5"
              className="animate-spray-flow" strokeDasharray="5 15"
              opacity="0.9" />
        <path id="spray2" d="M100 70 C 118 92, 126 118, 130 146" stroke="#34d399" strokeWidth="3"
              className="animate-spray-flow" strokeDasharray="4 14"
              opacity="0.85" />
      </g>

      {/* Gotas viajando por la corriente */}
      <circle r="3.6" fill="#a7f3d0" opacity="0.9">
        <animateMotion dur="1.5s" repeatCount="indefinite">
          <mpath href="#spray1" />
        </animateMotion>
      </circle>
      <circle r="4.2" fill="#d1fae5">
        <animateMotion dur="1.1s" repeatCount="indefinite">
          <mpath href="#sprayc" />
        </animateMotion>
      </circle>
      <circle r="3.6" fill="#a7f3d0" opacity="0.9">
        <animateMotion dur="1.7s" repeatCount="indefinite">
          <mpath href="#spray2" />
        </animateMotion>
      </circle>

      {/* Gota grande final */}
      <g className="animate-drop-fall" style={{ transformOrigin: '100px 150px' }}>
        <path d="M100 128 c-7 10-12 16-12 23 a12 12 0 1 0 24 0 c0-7-5-13-12-23 Z" fill="#34d399" />
        <ellipse cx="96" cy="150" rx="3" ry="5" fill="rgba(10,10,10,0.25)" />
      </g>
    </svg>
  );
}