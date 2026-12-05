/**
 * A line ornament (rangoli-like rosette) that sits faintly in a corner of a
 * card or band. Decorative; drawn here, not taken from anywhere. The parent
 * needs `relative` and usually `overflow-hidden`; size, position and colour
 * come from `className` (e.g. "-right-24 -top-28 h-72 w-72 text-white/15").
 */
export function Rosette({ className = "" }: { className?: string }) {
  const petals = (n: number, r: number, len: number, w: number) =>
    Array.from({ length: n }, (_, i) => (
      <path
        key={`${r}-${i}`}
        transform={`rotate(${(360 / n) * i})`}
        d={`M0 ${-r}c${w} ${-len * 0.45} ${w} ${-len * 0.8} 0 ${-len}c${-w} ${len * 0.2} ${-w} ${len * 0.55} 0 ${len}z`}
      />
    ));
  return (
    <svg aria-hidden viewBox="-100 -100 200 200" fill="none" stroke="currentColor" strokeWidth="0.7" className={`pointer-events-none absolute ${className}`}>
      <circle r="6" />
      <circle r="13" strokeDasharray="1.5 2.5" />
      {petals(8, 13, 24, 8)}
      <circle r="42" />
      <circle r="46" strokeDasharray="1.5 3" />
      {petals(16, 46, 20, 6)}
      <circle r="70" />
      {petals(28, 70, 16, 4.5)}
      <circle r="90" strokeDasharray="1.5 3" />
      <circle r="95" />
    </svg>
  );
}
