import { useId } from 'react';

/** Original emblem: two swept hull blades around a plasma core. */
export default function WraithMark({ size = 32 }: { size?: number }) {
  const id = useId();
  const hull = `${id}hull`;
  const core = `${id}core`;
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="wraith-mark">
      <defs>
        <linearGradient id={hull} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#9a7cff" />
          <stop offset="0.55" stopColor="#c45cff" />
          <stop offset="1" stopColor="#ff5fd2" />
        </linearGradient>
        <radialGradient id={core}>
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.38" stopColor="#a8f2ff" />
          <stop offset="1" stopColor="#6fe4ff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path
        d="M2.5 5.5C8 6.4 11.4 13.2 14.6 26.5h-2.7C9.6 18.6 6.9 11.2 2.5 5.5Z"
        fill={`url(#${hull})`}
      />
      <path
        d="M29.5 5.5C24 6.4 20.6 13.2 17.4 26.5h2.7c2.3-7.9 5-15.3 9.4-21Z"
        fill={`url(#${hull})`}
      />
      <path
        d="M16 8.5c-1.5 3.6-1.5 6.9 0 10.4 1.5-3.5 1.5-6.8 0-10.4Z"
        fill={`url(#${hull})`}
        opacity="0.85"
      />
      <circle cx="16" cy="22.2" r="4.2" fill={`url(#${core})`} />
    </svg>
  );
}
