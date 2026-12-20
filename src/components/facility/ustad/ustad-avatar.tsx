"use client";

import { cn } from "@/lib/utils";

/**
 * Ustad's face: a kindly scholar — turban, round spectacles, white beard — on the clinic's
 * teal, with a gold ring. Blinks now and then (respects reduced motion).
 */
export function UstadAvatar({ size = 40, className, ring = true }: { size?: number; className?: string; ring?: boolean }) {
  return (
    <span
      className={cn("relative inline-flex shrink-0 items-center justify-center rounded-full", ring && "p-[2px] bg-gradient-to-br from-amber-300 via-amber-500 to-amber-700 shadow-md", className)}
      style={{ width: size, height: size }}
      aria-hidden
    >
      <svg viewBox="0 0 64 64" className="h-full w-full rounded-full">
        <defs>
          <linearGradient id="ustad-bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#127a6b" />
            <stop offset="1" stopColor="#0b4d44" />
          </linearGradient>
          <linearGradient id="ustad-turban" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fdfaf2" />
            <stop offset="1" stopColor="#e7dcc3" />
          </linearGradient>
        </defs>
        <circle cx="32" cy="32" r="32" fill="url(#ustad-bg)" />
        {/* shoulders / robe */}
        <path d="M10 64c2-11 11-17 22-17s20 6 22 17z" fill="#c7963f" />
        <path d="M27 48h10l-5 9z" fill="#f6ead0" />
        {/* face */}
        <ellipse cx="32" cy="33" rx="11" ry="12.5" fill="#d9a77c" />
        {/* beard */}
        <path d="M21 34c0 10 5 17 11 17s11-7 11-17c-2 3-5 4-11 4s-9-1-11-4z" fill="#f4f1ea" />
        <path d="M28 41.5c1.3.9 2.6 1.3 4 1.3s2.7-.4 4-1.3" stroke="#b9b2a5" strokeWidth="1" fill="none" strokeLinecap="round" />
        {/* turban */}
        <path d="M19 27c0-9 6-15 13-15s13 6 13 15c-3-2-8-3-13-3s-10 1-13 3z" fill="url(#ustad-turban)" />
        <path d="M20.5 22.5c4-3 18-3 23 0M22 18.5c4-2.5 15-2.5 20 0" stroke="#cdbf9f" strokeWidth="1.2" fill="none" strokeLinecap="round" />
        <circle cx="32" cy="20" r="2.2" fill="#c7963f" />
        {/* spectacles */}
        <g stroke="#3b2f22" strokeWidth="1.1" fill="none">
          <circle cx="27.5" cy="31.5" r="3.4" />
          <circle cx="36.5" cy="31.5" r="3.4" />
          <path d="M30.9 31.5h2.2" />
        </g>
        {/* eyes (blink) */}
        <g className="ustad-eyes" fill="#2b2118">
          <circle cx="27.5" cy="31.7" r="1.05" />
          <circle cx="36.5" cy="31.7" r="1.05" />
        </g>
        {/* smile */}
        <path d="M29.5 37.2c1.6 1.1 3.4 1.1 5 0" stroke="#8a5a3a" strokeWidth="1" fill="none" strokeLinecap="round" />
      </svg>
      <style>{`
        @keyframes ustad-blink { 0%, 94%, 100% { transform: scaleY(1); } 97% { transform: scaleY(0.1); } }
        .ustad-eyes { transform-origin: 32px 31.7px; animation: ustad-blink 5s infinite; }
        @media (prefers-reduced-motion: reduce) { .ustad-eyes { animation: none; } }
      `}</style>
    </span>
  );
}
