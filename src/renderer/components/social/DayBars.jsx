import { useState } from 'react';
import { niceMax } from '@/lib/socialDash.mjs';
import { formatCount } from '@/lib/socialLibrary.mjs';

// New numbers per day as bars, with the exact value of a day on hover or keyboard focus. data: [{ day: 'YYYY-MM-DD', value }]
export default function DayBars({ data, label, locale }) {
  const [at, setAt] = useState(null);
  const top = niceMax(Math.max(0, ...data.map((d) => d.value)));
  const day = (k) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(new Date(`${k}T12:00:00`));
  const text = (d) => `${day(d.day)}: ${new Intl.NumberFormat(locale).format(d.value)}`;
  return (
    <figure className="m-0" aria-label={label}>
      <div className="relative mt-6 h-36 flex items-end gap-0.5 border-b border-border" onMouseLeave={() => setAt(null)}>
        {[1, 0.5].map((f) => <span key={f} aria-hidden="true" className="absolute inset-x-0 border-t border-dashed border-border text-[12px] leading-none pt-1 text-muted-foreground pointer-events-none" style={{ top: `${(1 - f) * 100}%` }}>{formatCount(top * f, locale)}</span>)}
        {data.map((d, i) => (
          <button key={d.day} type="button" aria-label={text(d)} onMouseEnter={() => setAt(i)} onFocus={() => setAt(i)} onBlur={() => setAt(null)} className="relative flex-1 min-w-0 h-full flex items-end justify-center">
            <span className="block w-full max-w-7 rounded-t bg-primary" style={{ height: d.value ? `max(3px, ${(d.value / top) * 100}%)` : 0, opacity: at == null || at === i ? 1 : 0.55 }} />
          </button>
        ))}
        {at != null && data[at] && <span aria-hidden="true" className="absolute -top-6 z-10 px-2 py-0.5 rounded-md bg-foreground text-background text-[12px] font-semibold whitespace-nowrap pointer-events-none -translate-x-1/2" style={{ insetInlineStart: 'auto', left: `clamp(3.5rem, ${((at + 0.5) / data.length) * 100}%, calc(100% - 3.5rem))` }}>{text(data[at])}</span>}
      </div>
      <figcaption className="mt-1.5 flex justify-between text-[12px] text-muted-foreground" aria-hidden="true"><span>{data[0] && day(data[0].day)}</span><span>{data.length > 2 && day(data[Math.floor(data.length / 2)].day)}</span><span>{data.length > 0 && day(data[data.length - 1].day)}</span></figcaption>
    </figure>
  );
}
