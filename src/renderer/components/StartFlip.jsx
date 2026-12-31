import { useEffect, useRef, useState } from 'react';
import { ArrowRight, LogIn, UserPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

const OUT_MS = 160;
const IN_MS = 240;
const calm = () => Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

// The first screen of a new workspace (Gate): two cards, "I am new here" and "I have an account". Pressing one turns the panel
// over to the sign-in buttons for that choice (children(door)); Back turns it over again. Only one side is ever in the page,
// so nothing hidden can be reached. With reduced motion the side just changes. Focus goes to the new side, and back to the card.
export default function StartFlip({ door, onDoor, children }) {
  const { t } = useTranslation('gate');
  const [turn, setTurn] = useState(''); // '' | 'out' | 'in'
  const timers = useRef([]);
  const side = useRef(null);
  const cards = useRef({});
  const last = useRef(door);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  function go(next) {
    if (turn) return;
    if (calm()) { onDoor(next); return; }
    setTurn('out');
    timers.current = [setTimeout(() => { onDoor(next); setTurn('in'); }, OUT_MS), setTimeout(() => setTurn(''), OUT_MS + IN_MS)];
  }
  useEffect(() => {
    if (last.current === door) return;
    const from = last.current; last.current = door;
    const el = door ? side.current : cards.current[from];
    if (el) el.focus({ preventScroll: true });
  }, [door]);

  const card = (id, Icon, main) => (
    <button key={id} type="button" ref={(el) => { cards.current[id] = el; }} onClick={() => go(id)}
      className={`group flex w-full items-center gap-4 rounded-xl border p-4 text-start transition-colors ${main ? 'border-transparent bg-[var(--auth-cta)] text-primary-foreground hover:bg-[var(--auth-cta-hover)]' : 'border-border-strong bg-transparent text-foreground hover:bg-secondary'}`}>
      <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-lg ${main ? 'bg-white/15' : 'bg-primary/10 text-primary'}`}><Icon className="h-5 w-5" aria-hidden="true" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15.5px] font-semibold">{t(`start.${id}Title`)}</span>
        <span className={`mt-0.5 block text-[13.5px] leading-snug ${main ? '' : 'text-muted-foreground'}`}>{t(`start.${id}Body`)}</span>
      </span>
      <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
    </button>
  );

  return (
    <div className="[perspective:1400px]">
      <div inert={turn === 'out'} className={turn === 'out' ? 'sg-turn-out' : turn === 'in' ? 'sg-turn-in' : ''} data-testid="start-flip" data-side={door || 'start'}>
        {door ? (
          <div ref={side} tabIndex={-1} role="group" aria-label={t(`start.${door}Title`)} className="outline-none">{children(door, () => go(null))}</div>
        ) : (
          <>
            <h1 className="font-display text-[28px] leading-tight font-semibold tracking-tight">{t('start.title')}</h1>
            <p className="mb-6 mt-2 text-[15px] leading-relaxed text-muted-foreground">{t('start.body')}</p>
            <div className="space-y-3">{card('new', UserPlus, true)}{card('returning', LogIn, false)}</div>
            <p className="mt-5 text-[13.5px] leading-relaxed text-muted-foreground">{t('start.note')}</p>
          </>
        )}
      </div>
    </div>
  );
}
