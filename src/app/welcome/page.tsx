"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { InitialsAvatar, StepArt, StoryArt, type StepArtKind } from "@/components/StoryArt";
import { Icon, type IconName } from "@/components/ui/Icon";
import { useIsStaff } from "@/lib/client/session";
import { LOCALES, useI18n, type MessageKey } from "@/lib/i18n";
import { dept, refLabel } from "@/lib/reference";
import { SAMPLE_STORIES, sampleFigures, type ResolutionFigures } from "@/lib/stories";

// Public landing page: what the Janata Darbar is, a status check, how it works,
// headline figures, photos, the organiser's message, sample citizen stories
// (clearly labelled) and staff sign-in. Signed-out visits to "/" land here.
//
// Travel-app style: a full-screen photo with the headline on it, content on a
// rounded sheet, one warm accent colour, pill buttons and a bottom bar on
// phones. The colours below are this page's own for now; the rest of the app
// still uses the tokens in globals.css.
//
//   accent  #c8321e  (white text 5.3:1)   deep  #a62816
//   gold    #f2a31b                        night #15161c
//   sand    #f7f2eb

/** Below this many real applications the figures say little; sample ones (labelled) are shown instead. */
const MIN_FOR_LIVE_FIGURES = 10;

/** How long each photo at the top stays before the next one, and how long a photo the visitor picked is held (ms). */
const HERO_MS = 4500;
const HERO_HOLD_MS = 12000;

/** Page column. */
const WRAP = "mx-auto w-full max-w-[72rem] px-5 lg:px-8";
/** A row of cards that swipes sideways on phones and tablets (wide screens lay the cards out in a grid). */
const RAIL =
  "-mx-5 flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain scroll-smooth px-5 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:mx-0 lg:overflow-visible lg:px-0";

/** Photos from Janata Darbar sessions, in public/darbar. `pos`: what to keep in view when the photo is cropped narrow. */
const HERO_PHOTOS: { src: string; alt: MessageKey; pos: string }[] = [
  { src: "/darbar/letter.jpg", alt: "welcome.photos.alt.letter", pos: "object-[52%_50%]" },
  { src: "/darbar/elder.jpg", alt: "welcome.photos.alt.elder", pos: "object-[50%_50%]" },
  { src: "/darbar/hall.jpg", alt: "welcome.photos.alt.hall", pos: "object-[42%_50%]" },
];
const DARBAR_PHOTOS: { src: string; alt: MessageKey; pos: string }[] = [
  { src: "/darbar/hall.jpg", alt: "welcome.photos.alt.hall", pos: "object-[42%_50%]" },
  { src: "/darbar/panel.jpg", alt: "welcome.photos.alt.panel", pos: "object-[50%_50%]" },
  { src: "/darbar/elder.jpg", alt: "welcome.photos.alt.elder", pos: "object-[50%_50%]" },
  { src: "/darbar/applicant.jpg", alt: "welcome.photos.alt.applicant", pos: "object-[22%_50%]" },
  { src: "/darbar/audience.jpg", alt: "welcome.photos.alt.audience", pos: "object-[55%_50%]" },
];

const STEPS: { art: StepArtKind; title: MessageKey; body: MessageKey }[] = [
  { art: "scan", title: "welcome.how.s1.title", body: "welcome.how.s1.body" },
  { art: "read", title: "welcome.how.s2.title", body: "welcome.how.s2.body" },
  { art: "token", title: "welcome.how.s3.title", body: "welcome.how.s3.body" },
  { art: "route", title: "welcome.how.s4.title", body: "welcome.how.s4.body" },
  { art: "track", title: "welcome.how.s5.title", body: "welcome.how.s5.body" },
];

/** Sections, top to bottom (the bottom bar and the top links jump to these). */
const SECTIONS = ["top", "how", "figures", "photos", "stories", "staff"] as const;
type SectionId = (typeof SECTIONS)[number];

function jump(e: React.MouseEvent, id: SectionId) {
  const el = document.getElementById(id);
  if (!el) return;
  e.preventDefault();
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
}

export default function WelcomePage() {
  return (
    // Text fields take their focus colour from --color-primary: the accent here.
    <div id="top" className="relative flex-1 bg-white" style={{ "--color-primary": "#c8321e" } as CSSProperties}>
      <TopBar />
      <main id="main" tabIndex={-1} className="outline-none">
        <Hero />
        {/* Everything after the photo sits on a sheet that slides up over it. */}
        <div className="relative z-10 -mt-7 overflow-hidden rounded-t-[28px] bg-white lg:-mt-9 lg:rounded-t-[36px]">
          <Intro />
          <HowItWorks />
          <Figures />
          <Photos />
          <About />
          <Stories />
          <Actions />
          <Footer />
        </div>
      </main>
      <BottomNav />
    </div>
  );
}

/* ---- Top bar (on the photo) ------------------------------------------------ */

function TopBar() {
  const { t } = useI18n();
  const staff = useIsStaff();
  const links: { id: SectionId; key: MessageKey }[] = [
    { id: "how", key: "welcome.how.title" },
    { id: "figures", key: "welcome.figures.title" },
    { id: "photos", key: "welcome.photos.title" },
    { id: "stories", key: "welcome.stories.title" },
  ];
  return (
    <header className="absolute inset-x-0 top-0 z-30 text-white" style={{ paddingTop: "env(safe-area-inset-top)" }}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-white focus:px-5 focus:py-3 focus:font-semibold focus:text-ink"
      >
        {t("a11y.skip")}
      </a>
      <div className={`${WRAP} flex items-center gap-3 py-3 lg:py-5`}>
        <span
          aria-hidden
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#c8321e] font-display text-[1.1rem] font-bold ring-2 ring-white/85 lg:h-11 lg:w-11"
        >
          ज
        </span>
        <p className="line-clamp-3 min-w-0 flex-1 font-display text-[0.8rem] font-semibold leading-tight [text-shadow:0_1px_8px_rgb(0_0_0/0.5)] lg:max-w-[11.5rem] lg:text-[0.9rem] xl:flex-none">
          {t("app.office")}
        </p>
        <nav aria-label={t("footer.nav")} className="mx-auto hidden items-center gap-4 xl:flex">
          {links.map((l) => (
            <a
              key={l.id}
              href={`#${l.id}`}
              onClick={(e) => jump(e, l.id)}
              className="whitespace-nowrap border-b-2 border-transparent py-1 text-[0.9rem] font-medium text-white/90 transition-colors [text-shadow:0_1px_8px_rgb(0_0_0/0.5)] hover:border-[#f2a31b] hover:text-white"
            >
              {t(l.key)}
            </a>
          ))}
        </nav>
        <LanguageMenu />
        <Link
          href={staff ? "/" : "/login"}
          className="hidden h-11 shrink-0 items-center rounded-full border-[1.5px] border-white/80 px-4 text-[0.95rem] font-semibold transition-colors hover:bg-white hover:text-ink lg:inline-flex"
        >
          {t(staff ? "welcome.staff.open" : "welcome.staff.button")}
        </Link>
      </div>
    </header>
  );
}

/** Language choice, as a frosted pill on the photo. */
function LanguageMenu() {
  const { t, locale, setLocale } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  const current = LOCALES.find((l) => l.code === locale)!;
  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t("lang.label")}: ${current.name}`}
        onClick={() => setOpen((o) => !o)}
        className="flex h-10 items-center gap-1.5 rounded-full bg-black/35 px-3.5 font-medium text-white ring-1 ring-white/45 backdrop-blur-md transition-colors hover:bg-black/55 lg:h-11"
      >
        <Icon name="globe" size={18} />
        <span className="text-[0.92rem]">{current.name}</span>
        <Icon name="chevronDown" size={16} className="max-lg:hidden" />
      </button>
      {open && (
        <ul role="menu" className="absolute right-0 top-12 z-40 w-48 overflow-hidden rounded-[18px] bg-white p-1.5 text-ink shadow-[0_18px_40px_-12px_rgb(0_0_0/0.45)]">
          {LOCALES.map((l) => (
            <li key={l.code} role="none">
              <button
                role="menuitemradio"
                aria-checked={l.code === locale}
                lang={l.tag}
                onClick={() => {
                  setLocale(l.code);
                  setOpen(false);
                }}
                className={`flex h-12 w-full items-center justify-between rounded-[12px] px-3.5 text-left text-[1rem] ${l.code === locale ? "bg-[#fdece8] font-semibold text-[#a62816]" : "hover:bg-ink/5"}`}
              >
                {l.name}
                {l.code === locale && <Icon name="check" size={20} />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---- Hero: full-screen photo, headline on it, status check ------------------ */

function Hero() {
  const { t, num, locale } = useI18n();
  const total = HERO_PHOTOS.length;
  const [current, setCurrent] = useState(0);
  const [auto, setAuto] = useState(false);
  const [picks, setPicks] = useState(0);
  // The photo changes by itself every few seconds, and the current dash fills
  // up to show it is about to. Picking a photo holds it for a while, then the
  // show carries on. Not at all when the device asks for less motion.
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setTimeout(() => setAuto(true), picks ? HERO_HOLD_MS : 0);
    return () => clearTimeout(id);
  }, [picks]);
  useEffect(() => {
    if (!auto) return;
    const id = setTimeout(() => setCurrent((c) => (c + 1) % total), HERO_MS);
    return () => clearTimeout(id);
  }, [auto, current, total]);
  const pick = (i: number) => {
    setAuto(false);
    setPicks((n) => n + 1);
    setCurrent(i);
  };

  return (
    <section aria-labelledby="hero-h" className="relative isolate overflow-hidden bg-[#15161c] text-white">
      {/* Phones: the photo fills a band below the top bar, fading to dark above (where the headline sits) and below
          (where the status box sits), so the people in it stay in view between the two. Wide screens: the whole hero. */}
      <div className="absolute inset-x-0 top-12 -z-10 h-[30rem] lg:inset-0 lg:h-auto">
        {HERO_PHOTOS.map((p, i) => (
          <Image
            key={p.src}
            src={p.src}
            alt={i === current ? t(p.alt) : ""}
            aria-hidden={i === current ? undefined : true}
            fill
            sizes="(min-width: 1024px) 100vw, 220vw"
            loading={i === 0 ? "eager" : "lazy"}
            fetchPriority={i === 0 ? "high" : "auto"}
            className={`object-cover transition-opacity duration-1000 motion-reduce:transition-none ${p.pos} ${i === current ? "opacity-100" : "opacity-0"}`}
          />
        ))}
        <div aria-hidden className="absolute inset-0 bg-[linear-gradient(to_bottom,#15161c_0%,rgb(21_22_28/0.6)_20%,transparent_40%,transparent_64%,rgb(21_22_28/0.88)_84%,#15161c_100%)] lg:hidden" />
        <div aria-hidden className="absolute inset-0 hidden bg-gradient-to-t from-[#15161c] via-[#15161c]/50 via-40% to-black/35 lg:block" />
        <div aria-hidden className="absolute inset-0 hidden bg-gradient-to-r from-[#15161c]/85 via-[#15161c]/35 to-transparent lg:block" />
      </div>

      <div className={`${WRAP} flex flex-col pb-14 pt-[5.25rem] lg:min-h-[43rem] lg:flex-row lg:items-end lg:justify-between lg:gap-12 lg:pb-24 lg:pt-28`}>
        <div className="lg:max-w-[25rem] lg:pb-2">
          <h1
            id="hero-h"
            className={`font-display font-bold leading-[1.2] tracking-tight [text-shadow:0_2px_24px_rgb(0_0_0/0.45)] lg:text-[4.4rem] ${locale === "en" ? "text-[clamp(2rem,11.2vw,2.5rem)]" : "text-[clamp(2.4rem,14vw,3.1rem)]"}`}
          >
            {t("app.name")}
          </h1>
          <p className="mt-1 max-w-[22rem] text-[1.2rem] font-semibold leading-snug text-white [text-shadow:0_1px_12px_rgb(0_0_0/0.6)] lg:mt-2 lg:max-w-none lg:text-balance lg:text-[1.45rem]">{t("welcome.tagline")}</p>
          <p className="mt-4 hidden text-[1.05rem] text-white/85 lg:block">{t("welcome.lead")}</p>
          {/* Phones: the gap above this row is where the photo shows through; the row
              sits on a dark strip so the caption reads over light parts of a photo. */}
          <div className="-mx-1 mt-[9.25rem] flex min-h-[3.1rem] items-center gap-3 rounded-[16px] bg-[#15161c]/60 px-3 py-1 backdrop-blur-sm lg:mx-0 lg:mt-7 lg:min-h-0 lg:rounded-none lg:bg-transparent lg:p-0 lg:backdrop-blur-none">
            <Dashes dark count={total} current={current} label={(n) => t("welcome.photos.goTo", { n: num(n), total: num(total) })} goTo={pick} fillMs={auto ? HERO_MS : undefined} />
            <p aria-hidden className="line-clamp-2 min-w-0 flex-1 text-[0.82rem] leading-snug text-white/90 [text-shadow:0_1px_6px_rgb(0_0_0/0.8)]">
              {t(HERO_PHOTOS[current].alt)}
            </p>
          </div>
        </div>
        <div className="mt-2 lg:mt-0 lg:w-[27rem] lg:shrink-0">
          <StatusCheck />
        </div>
      </div>
    </section>
  );
}

/** Token box: opens the status page with the token filled in (it asks for the mobile number there). */
function StatusCheck() {
  const { t } = useI18n();
  const router = useRouter();
  const [token, setToken] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        router.push(token.trim() ? `/track?t=${encodeURIComponent(token.trim())}` : "/track");
      }}
      className="rounded-[26px] bg-white p-4 text-ink shadow-[0_22px_48px_-14px_rgb(0_0_0/0.6)] lg:p-6"
    >
      <label htmlFor="welcome-token" className="block font-display text-[1.1rem] font-semibold leading-snug lg:text-[1.25rem]">
        {t("welcome.status.title")}
      </label>
      <p className="mt-0.5 text-[0.9rem] text-ink-3">{t("welcome.status.hint")}</p>
      <div className="relative mt-3">
        <Icon name="search" size={20} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink-3" />
        <input
          id="welcome-token"
          value={token}
          onChange={(e) => setToken(e.target.value.toUpperCase())}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          placeholder="TH-2211-7KQ4X"
          className="token h-13 w-full rounded-full border-[1.5px] border-line bg-[#f7f2eb] pl-11 pr-4 text-[1.1rem] text-ink placeholder:font-semibold placeholder:text-ink-3/70"
        />
      </div>
      <button
        type="submit"
        className="mt-2.5 inline-flex h-13 w-full items-center justify-center gap-2 rounded-full bg-[#c8321e] px-7 font-display text-[1.02rem] font-semibold text-white transition-colors hover:bg-[#a62816] active:bg-[#a62816]"
      >
        {t("welcome.status.check")}
        <Icon name="next" size={20} />
      </button>
    </form>
  );
}

/* ---- Shared pieces ---------------------------------------------------------- */

/** A line ornament (rangoli-like rosette) that sits faintly in a corner. Decorative. */
function Rosette({ className = "" }: { className?: string }) {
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

/** Position marks for a set of photos or cards: the current one is a longer, coloured dash. Buttons when `goTo` is given. */
function Dashes({
  count,
  current,
  goTo,
  label,
  dark,
  fillMs,
  className = "",
}: {
  count: number;
  current: number;
  goTo?: (i: number) => void;
  label?: (n: number) => string;
  dark?: boolean;
  /** When set, the current dash fills up over this long (ms): the set moves on by itself. */
  fillMs?: number;
  className?: string;
}) {
  const on = dark ? "bg-[#f2a31b]" : "bg-[#c8321e]";
  const off = dark ? "bg-white/60" : "bg-ink/20";
  const dash = (i: number) => {
    const size = `block h-1 overflow-hidden rounded-full transition-all duration-300 motion-reduce:transition-none ${i === current ? "w-7" : "w-3"}`;
    if (i === current && fillMs) {
      return (
        <span className={`${size} ${off}`}>
          <DashFill key={current} ms={fillMs} className={on} />
        </span>
      );
    }
    return <span className={`${size} ${i === current ? on : off}`} />;
  };
  return (
    <div aria-hidden={goTo ? undefined : true} className={`flex shrink-0 items-center gap-1.5 ${className}`}>
      {Array.from({ length: count }, (_, i) =>
        goTo ? (
          <button key={i} type="button" onClick={() => goTo(i)} aria-label={label?.(i + 1)} aria-current={i === current ? "true" : undefined} className="grid h-9 place-items-center rounded-full">
            {dash(i)}
          </button>
        ) : (
          <span key={i}>{dash(i)}</span>
        ),
      )}
    </div>
  );
}

/** The part of a dash that grows from left to right while its photo is showing. */
function DashFill({ ms, className }: { ms: number; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const a = ref.current?.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: ms, easing: "linear", fill: "forwards" });
    return () => a?.cancel();
  }, [ms]);
  return <span ref={ref} className={`block h-full w-full origin-left rounded-full ${className}`} />;
}

/** A round picture in a ring, like a story highlight: the ring is coloured when `active`. */
function Ring({ children, active = true }: { children: ReactNode; active?: boolean }) {
  return (
    <span
      className="inline-grid shrink-0 rounded-full p-[3px] transition-colors"
      style={{ background: active ? "conic-gradient(from 210deg, #c8321e, #f2a31b, #c8321e)" : "var(--color-rule-strong)" }}
    >
      <span className="grid rounded-full bg-white p-[3px]">
        <span className="grid overflow-hidden rounded-full">{children}</span>
      </span>
    </span>
  );
}

function SectionHead({ id, title, note, chip, dark }: { id: string; title: string; note?: ReactNode; chip?: ReactNode; dark?: boolean }) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id={id} className="font-display text-[1.65rem] font-bold leading-tight tracking-tight lg:text-[2.2rem]">
          {title}
        </h2>
        {chip}
      </div>
      {note && <div className={`mt-1 text-[0.95rem] ${dark ? "text-white/80" : "text-ink-2"}`}>{note}</div>}
    </div>
  );
}

function SampleChip({ dark }: { dark?: boolean }) {
  const { t } = useI18n();
  return (
    <span
      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[0.78rem] font-bold uppercase tracking-wide ${dark ? "bg-[#f2a31b] text-[#15161c]" : "bg-marigold-50 text-marigold-700"}`}
    >
      {t("welcome.stories.sample")}
    </span>
  );
}

/** A side-swiping row: which card is centred (from the scroll position, so swipes and taps agree) and a way to centre one. */
function useRail<T extends HTMLElement>() {
  const track = useRef<T>(null);
  const [current, setCurrent] = useState(0);

  function onScroll() {
    const el = track.current;
    if (!el) return;
    const cards = [...el.children] as HTMLElement[];
    const centre = el.scrollLeft + el.clientWidth / 2;
    let best = 0;
    cards.forEach((c, i) => {
      if (Math.abs(c.offsetLeft + c.offsetWidth / 2 - centre) < Math.abs(cards[best].offsetLeft + cards[best].offsetWidth / 2 - centre)) best = i;
    });
    setCurrent(best);
  }

  function goTo(i: number) {
    const el = track.current;
    const card = el?.children[i] as HTMLElement | undefined;
    if (!el || !card) return;
    el.scrollTo({ left: card.offsetLeft - (el.clientWidth - card.offsetWidth) / 2, behavior: "smooth" });
  }

  return { track, current, onScroll, goTo };
}

/* ---- Intro (phones: the lead text, which wide screens show on the photo) ---- */

function Intro() {
  const { t } = useI18n();
  return (
    <div className="relative lg:hidden">
      <Rosette className="-right-16 -top-16 h-56 w-56 text-[#c8321e]/25" />
      <p className={`${WRAP} relative pt-7 text-[1.02rem] text-ink-2`}>{t("welcome.lead")}</p>
    </div>
  );
}

/* ---- How it works ----------------------------------------------------------- */

function HowItWorks() {
  const { t, num } = useI18n();
  return (
    <section id="how" aria-labelledby="how-h" className={`${WRAP} relative scroll-mt-4 pt-9 lg:pt-16`}>
      <Rosette className="-right-24 -top-28 hidden h-80 w-80 text-[#c8321e]/20 lg:block" />
      <SectionHead id="how-h" title={t("welcome.how.title")} />
      {/* Phones: one list down the page, so no step is hidden off screen; a line
          joins the numbered pictures. Wide screens: the five steps side by side. */}
      <ol className="relative mt-6 max-w-[34rem] lg:mt-7 lg:grid lg:max-w-none lg:grid-cols-5 lg:gap-4">
        {STEPS.map((s, i) => (
          <li
            key={s.title}
            className="relative grid grid-cols-[auto_1fr] gap-x-4 pb-7 last:pb-0 lg:flex lg:flex-col lg:rounded-[24px] lg:bg-[#f7f2eb] lg:p-5 lg:last:pb-5"
          >
            {i < STEPS.length - 1 && (
              <span aria-hidden className="absolute bottom-1.5 left-[37px] top-[80px] w-0.5 -translate-x-1/2 rounded-full bg-[#c8321e]/25 lg:hidden" />
            )}
            <div className="lg:flex lg:items-start lg:justify-between lg:gap-3">
              <span className="hidden font-display text-[3.1rem] font-bold leading-none tracking-tight text-[#c8321e] lg:block">{num(i + 1)}</span>
              <span className="relative grid">
                <Ring>
                  <StepArt kind={s.art} size={62} />
                </Ring>
                <span
                  aria-hidden
                  className="absolute -left-1 -top-1 grid h-7 w-7 place-items-center rounded-full bg-[#c8321e] font-display text-[0.85rem] font-bold leading-none text-white ring-[3px] ring-white lg:hidden"
                >
                  {num(i + 1)}
                </span>
              </span>
            </div>
            <div className="min-w-0 pt-1.5 lg:pt-0">
              <p className="font-display text-[1.1rem] font-semibold leading-snug lg:mt-5">{t(s.title)}</p>
              <p className="mt-1 text-[0.93rem] leading-relaxed text-ink-2 lg:mt-1.5">{t(s.body)}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/* ---- Resolution figures ----------------------------------------------------- */

/**
 * The live figures once the pilot has enough applications, until then the
 * sample set, labelled "Sample". Big numbers on a darkened photo of the hall,
 * then the month-by-month chart and the departments on white cards.
 */
function Figures() {
  const { t, num, locale, date } = useI18n();
  const [live, setLive] = useState<ResolutionFigures | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    fetch("/api/public/summary")
      .then((r) => (r.ok ? r.json() : null))
      .then(setLive)
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);
  if (!loaded) return <div id="figures" />; // don't flash sample figures before the live ones arrive
  const isLive = !!live && live.received >= MIN_FOR_LIVE_FIGURES;
  const f = isLive ? live : sampleFigures();
  const monthName = (m: string) => date(`${m}-15T00:00:00Z`, { month: "long", year: "numeric" });
  const period = f.period === "12m" ? t("welcome.figures.period12m") : t("welcome.figures.periodPilot", { month: monthName(f.since) });

  const stats: { value: string; label: string; sub?: string; gold?: boolean }[] = [
    { value: num(f.received), label: t("welcome.figures.received") },
    { value: `${num(f.resolved_pct)}%`, label: t("welcome.figures.resolved"), sub: t("welcome.figures.resolvedSub", { n: num(f.resolved) }), gold: true },
    ...(f.avg_days_to_resolve !== null ? [{ value: num(f.avg_days_to_resolve), label: t("welcome.figures.days") }] : []),
    { value: `${num(f.within_time_pct)}%`, label: t("welcome.figures.withinTime") },
  ];

  return (
    <section id="figures" aria-labelledby="figures-h" className="scroll-mt-4 pt-10 lg:pt-20">
      <div className="lg:mx-auto lg:max-w-[72rem] lg:px-8">
        <div className="relative isolate overflow-hidden bg-[#15161c] text-white lg:rounded-[32px]">
          <Image src="/darbar/hall.jpg" alt="" fill sizes="(min-width: 1024px) 70rem, 100vw" className="-z-20 object-cover opacity-45" />
          <div aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-br from-[#15161c] via-[#15161c]/80 to-[#15161c]/40" />
          <Rosette className="-bottom-24 -right-24 h-80 w-80 text-white/15" />
          <div className="relative px-5 py-9 lg:px-12 lg:py-14">
            <SectionHead
              dark
              id="figures-h"
              title={t("welcome.figures.title")}
              chip={
                isLive ? (
                  <span className="shrink-0 rounded-full bg-mint-500 px-2.5 py-0.5 text-[0.78rem] font-bold uppercase tracking-wide text-[#15161c]">{t("welcome.figures.live")}</span>
                ) : (
                  <SampleChip dark />
                )
              }
              note={
                <>
                  <p className="font-semibold text-white">
                    {period}
                    {isLive && f.updated_at && (
                      <span className="font-normal text-white/75">
                        {" · "}
                        {t("welcome.figures.updated", { time: date(f.updated_at, { hour: "numeric", minute: "2-digit" }) })}
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 max-w-2xl text-[0.92rem]">{t(isLive ? "welcome.figures.liveNote" : "welcome.figures.sampleNote")}</p>
                </>
              }
            />
            <dl className="mt-7 grid grid-cols-2 gap-x-5 gap-y-7 lg:mt-10 lg:grid-cols-4 lg:gap-x-8">
              {stats.map((s) => (
                <div key={s.label} className="flex flex-col-reverse justify-end border-l-2 border-white/25 pl-4">
                  <dt className="mt-2 text-[0.92rem] font-medium leading-snug text-white/85">
                    {s.label}
                    {s.sub && <span className="block text-[0.82rem] font-normal text-white/65">{s.sub}</span>}
                  </dt>
                  <dd className={`font-display text-[2.7rem] font-bold leading-none tracking-tight lg:text-[3.9rem] ${s.gold ? "text-[#f2a31b]" : ""}`}>{s.value}</dd>
                </div>
              ))}
            </dl>
            {f.resolved_on_spot > 0 && (
              <p className="mt-7 flex items-center gap-2.5 font-semibold lg:mt-9">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-mint-500 text-[#15161c]">
                  <Icon name="check" size={18} />
                </span>
                {t("welcome.figures.onSpot", { n: num(f.resolved_on_spot) })}
              </p>
            )}
          </div>
        </div>
      </div>

      <div className={`${WRAP} mt-4 grid gap-4 lg:mt-5 lg:grid-cols-[1.35fr_1fr] lg:gap-5`}>
        {f.monthly.length > 0 && <MonthlyTrend monthly={f.monthly} />}
        {f.departments.length > 0 && (
          <div className="rounded-[24px] bg-[#f7f2eb] p-5 lg:p-7">
            <h3 className="font-display text-[1.1rem] font-semibold">{t("welcome.figures.byDept")}</h3>
            <ul className="mt-4 space-y-4">
              {f.departments.map((d) => (
                <li key={d.code}>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="font-medium">{refLabel(dept(d.code), locale) || d.code}</span>
                    <span className="text-[0.86rem] text-ink-3">{t("welcome.figures.deptRow", { resolved: num(d.resolved), received: num(d.received) })}</span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-3">
                    <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-white" aria-hidden>
                      <i className="block h-full rounded-full bg-mint-700" style={{ width: `${d.rate}%` }} />
                    </span>
                    <span className="w-11 text-right font-display font-bold text-mint-700">{num(d.rate)}%</span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

/** Month by month: received and resolved side by side (one scale). The latest month is described; tap or hover another. Also as a table. */
function MonthlyTrend({ monthly }: { monthly: ResolutionFigures["monthly"] }) {
  const { t, num, date } = useI18n();
  const [active, setActive] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const max = Math.max(1, ...monthly.flatMap((m) => [m.received, m.resolved]));
  const short = (m: string) => date(`${m}-15T00:00:00Z`, { month: "short" });
  const long = (m: string) => date(`${m}-15T00:00:00Z`, { month: "long", year: "numeric" });
  const last = monthly.length - 1;
  const shown = active ?? last;
  return (
    <div className="rounded-[24px] bg-[#f7f2eb] p-5 lg:p-7">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 className="font-display text-[1.1rem] font-semibold">{t("welcome.figures.trend")}</h3>
        <button type="button" onClick={() => setTable((v) => !v)} className="rounded-full text-[0.9rem] font-semibold text-[#a62816] underline-offset-4 hover:underline">
          {t(table ? "welcome.figures.showChart" : "welcome.figures.showTable")}
        </button>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[0.88rem] text-ink-2">
        <span className="flex items-center gap-1.5">
          <i aria-hidden className="h-3 w-3 rounded-full bg-[#e8951a]" /> {t("welcome.figures.received")}
        </span>
        <span className="flex items-center gap-1.5">
          <i aria-hidden className="h-3 w-3 rounded-full bg-mint-700" /> {t("welcome.figures.resolved")}
        </span>
      </div>

      {table ? (
        <table className="mt-4 w-full text-[0.92rem]">
          <thead>
            <tr className="text-left text-ink-3">
              <th className="py-1.5 font-semibold">{t("welcome.figures.month")}</th>
              <th className="py-1.5 text-right font-semibold">{t("welcome.figures.received")}</th>
              <th className="py-1.5 text-right font-semibold">{t("welcome.figures.resolved")}</th>
            </tr>
          </thead>
          <tbody>
            {monthly.map((m) => (
              <tr key={m.month} className="border-t border-ink/10">
                <td className="py-1.5">{long(m.month)}</td>
                <td className="py-1.5 text-right tabular-nums">{num(m.received)}</td>
                <td className="py-1.5 text-right tabular-nums">{num(m.resolved)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <>
          <p className="mt-3 text-[0.92rem] text-ink-2" aria-live="polite">
            <span className="font-semibold text-ink">{long(monthly[shown].month)}</span>
            {" · "}
            {t("welcome.figures.monthRow", { received: num(monthly[shown].received), resolved: num(monthly[shown].resolved) })}
          </p>
          <div className="mt-3 flex h-36 items-end gap-[3px] border-b border-ink/15 sm:gap-2 lg:h-60" onMouseLeave={() => setActive(null)}>
            {monthly.map((m, i) => (
              <button
                key={m.month}
                type="button"
                aria-label={`${long(m.month)}: ${t("welcome.figures.monthRow", { received: num(m.received), resolved: num(m.resolved) })}`}
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onClick={() => setActive(i)}
                className={`flex h-full min-w-0 flex-1 items-end justify-center gap-[2px] rounded-t-[8px] px-[1px] outline-offset-2 transition-colors ${shown === i ? "bg-white" : ""}`}
              >
                <i className="block w-full max-w-4 rounded-t-full bg-[#e8951a]" style={{ height: `${(m.received / max) * 100}%` }} />
                <i className="block w-full max-w-4 rounded-t-full bg-mint-700" style={{ height: `${(m.resolved / max) * 100}%` }} />
              </button>
            ))}
          </div>
          <div className="mt-1.5 flex gap-[3px] sm:gap-2" aria-hidden>
            {monthly.map((m, i) => {
              // On phones every other month is labelled, always including the latest.
              const phoneLabel = monthly.length <= 6 || (last - i) % 2 === 0;
              return (
                // Wider than a month column on phones: centred under it, spilling over its unlabelled neighbours.
                <span key={m.month} className={`flex min-w-0 flex-1 justify-center whitespace-nowrap text-[0.7rem] leading-tight text-ink-3 ${phoneLabel ? "" : "max-sm:invisible"}`}>
                  {short(m.month)}
                </span>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/* ---- Photos from the Darbar ------------------------------------------------- */

/** A sideways swipe on the featured photo this long (px) moves to the next or previous photo. */
const SWIPE_PX = 40;

/**
 * Real photos from the sessions, shown the way the live landing page shows
 * them on phones: one large featured photo framed like a print (white border,
 * soft shadow) with its caption on it, and a strip of small framed thumbnails
 * underneath to pick from. The featured photo also moves with its arrow
 * buttons, a sideways swipe, or the arrow keys; photos cross-fade. Up-and-down
 * swipes still scroll the page (touch-action: pan-y). Same on wide screens,
 * with a wider photo.
 */
function Photos() {
  const { t, num } = useI18n();
  const total = DARBAR_PHOTOS.length;
  const [current, setCurrent] = useState(0);
  const downX = useRef<number | null>(null);
  const step = (d: number) => setCurrent((c) => (c + d + total) % total);
  const arrow =
    "absolute top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-white/85 text-ink shadow-[var(--elevation-1)] transition-colors hover:bg-white active:bg-white lg:h-12 lg:w-12";

  return (
    <section id="photos" aria-labelledby="photos-h" aria-roledescription="carousel" className={`${WRAP} scroll-mt-4 pt-10 lg:pt-20`}>
      <SectionHead id="photos-h" title={t("welcome.photos.title")} note={t("welcome.photos.note")} />
      <div className="photo-frame mt-5 lg:mt-7">
        <div
          role="group"
          aria-roledescription="slide"
          aria-label={t("welcome.photos.slide", { n: num(current + 1), total: num(total) })}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              step(e.key === "ArrowLeft" ? -1 : 1);
            }
          }}
          onPointerDown={(e) => (downX.current = e.clientX)}
          onPointerUp={(e) => {
            const from = downX.current;
            downX.current = null;
            if (from !== null && Math.abs(e.clientX - from) > SWIPE_PX) step(e.clientX < from ? 1 : -1);
          }}
          onPointerCancel={() => (downX.current = null)}
          style={{ touchAction: "pan-y" }}
          className="photo-frame-inner relative aspect-[4/3] select-none overflow-hidden bg-ink outline-offset-8 lg:aspect-[2/1]"
        >
          {DARBAR_PHOTOS.map((p, i) => (
            <Image
              key={p.src}
              src={p.src}
              alt={i === current ? t(p.alt) : ""}
              aria-hidden={i === current ? undefined : true}
              fill
              sizes="(min-width: 1024px) 70rem, 100vw"
              draggable={false}
              className={`pointer-events-none object-cover transition-opacity duration-500 motion-reduce:transition-none ${i === current ? "opacity-100" : "opacity-0"}`}
            />
          ))}
          {/* Caption on the photo, over a dark fade so it reads on any picture. */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/45 to-transparent px-4 pb-3.5 pt-14 lg:px-7 lg:pb-6 lg:pt-24">
            <p aria-live="polite" className="font-display text-[1.02rem] font-semibold leading-snug text-white lg:text-[1.5rem]">
              {t(DARBAR_PHOTOS[current].alt)}
            </p>
          </div>
          <p aria-hidden className="absolute right-3 top-3 rounded-full bg-black/55 px-2.5 py-0.5 text-[0.82rem] font-semibold tabular-nums text-white lg:right-4 lg:top-4">
            {num(current + 1)} / {num(total)}
          </p>
          <button type="button" onClick={() => step(-1)} aria-label={t("welcome.photos.prev")} className={`${arrow} left-2.5 lg:left-4`}>
            <Icon name="back" size={22} />
          </button>
          <button type="button" onClick={() => step(1)} aria-label={t("welcome.photos.next")} className={`${arrow} right-2.5 lg:right-4`}>
            <Icon name="next" size={22} />
          </button>
        </div>
      </div>
      <ul className="mt-3.5 grid grid-cols-5 gap-2 lg:mx-auto lg:mt-5 lg:max-w-2xl lg:gap-3.5">
        {DARBAR_PHOTOS.map((p, i) => (
          <li key={p.src}>
            <button
              type="button"
              onClick={() => setCurrent(i)}
              aria-label={t("welcome.photos.goTo", { n: num(i + 1), total: num(total) })}
              aria-current={i === current ? "true" : undefined}
              className={`block w-full rounded-[12px] bg-white p-[3px] transition-[opacity,transform,box-shadow] duration-200 motion-reduce:transition-none ${i === current ? "-translate-y-1 shadow-[var(--elevation-3)] outline-2 outline-offset-1 outline-[#c8321e]" : "opacity-70 shadow-[var(--elevation-1)] hover:opacity-100"}`}
            >
              <span className="relative block aspect-square overflow-hidden rounded-[9px] bg-surface-container lg:aspect-[4/3]">
                <Image src={p.src} alt="" fill sizes="(min-width: 1024px) 9rem, 20vw" className={`object-cover ${p.pos}`} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ---- About the Janata Darbar ------------------------------------------------- */

/**
 * The organiser's own message about the Janata Darbar (as on the present
 * site), with the closing statement set apart on a dark card. Phones show the
 * opening and keep the rest behind "Read more".
 */
function About() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <section id="about" aria-labelledby="about-h" className={`${WRAP} scroll-mt-4 pt-10 lg:pt-20`}>
      <div className="lg:grid lg:grid-cols-[1.3fr_1fr] lg:items-start lg:gap-14">
        <div>
          <SectionHead id="about-h" title={t("welcome.about.title")} />
          <p className="mt-4 font-display text-[1.12rem] font-semibold leading-snug text-[#a62816] lg:mt-5 lg:text-[1.3rem]">{t("welcome.about.lead")}</p>
          <div className="mt-3.5 space-y-3.5 text-ink-2 lg:mt-5 lg:text-[1.03rem]">
            <p>{t("welcome.about.p1")}</p>
            <div id="about-more" className={`space-y-3.5 lg:block ${open ? "" : "hidden"}`}>
              <p>{t("welcome.about.p2")}</p>
              <p>{t("welcome.about.p3")}</p>
              <p>{t("welcome.about.p4")}</p>
            </div>
          </div>
          <button
            type="button"
            aria-expanded={open}
            aria-controls="about-more"
            onClick={() => setOpen((o) => !o)}
            className="mt-2 inline-flex min-h-11 items-center gap-1 font-semibold text-[#a62816] underline-offset-4 hover:underline lg:hidden"
          >
            {t(open ? "welcome.about.less" : "welcome.about.more")}
            <Icon name="next" size={18} className={`transition-transform ${open ? "-rotate-90" : "rotate-90"}`} />
          </button>
        </div>

        <figure className="relative isolate mt-5 overflow-hidden rounded-[28px] bg-[#15161c] p-6 text-white lg:mt-3 lg:rounded-[32px] lg:p-9">
          <Rosette className="-bottom-28 -right-24 -z-10 h-80 w-80 text-white/[0.13]" />
          <span aria-hidden className="block font-display text-[3.4rem] font-bold leading-[0.6] text-[#f2a31b]">
            “
          </span>
          <blockquote className="mt-1 font-display text-[1.08rem] font-medium leading-relaxed lg:text-[1.2rem]">{t("welcome.about.quote")}</blockquote>
          <figcaption className="mt-5 flex items-center gap-3">
            <span aria-hidden className="h-0.5 w-8 rounded-full bg-[#f2a31b]" />
            <span className="font-display font-semibold">{t("welcome.about.by")}</span>
          </figcaption>
        </figure>
      </div>
    </section>
  );
}

/* ---- Sample citizen stories ------------------------------------------------- */

/**
 * Sample stories (always labelled, with drawn art, never a photo of a person).
 * Phones: a row of round "story" pictures picks the card shown in the swipe
 * rail below. Wide screens: all four cards side by side.
 */
function Stories() {
  const { t, num } = useI18n();
  const { track, current, onScroll, goTo } = useRail<HTMLUListElement>();
  const total = SAMPLE_STORIES.length;
  return (
    <section id="stories" aria-labelledby="stories-h" aria-roledescription="carousel" className={`${WRAP} scroll-mt-4 pt-10 lg:pt-20`}>
      <SectionHead id="stories-h" title={t("welcome.stories.title")} chip={<SampleChip />} note={t("welcome.stories.note")} />

      <div className="mt-5 grid grid-cols-4 gap-1 lg:hidden">
        {SAMPLE_STORIES.map((s, i) => (
          <button
            key={s.id}
            type="button"
            onClick={() => goTo(i)}
            aria-label={t("welcome.stories.goTo", { n: num(i + 1), total: num(total) })}
            aria-current={i === current ? "true" : undefined}
            className="flex min-w-0 flex-col items-center gap-1.5 rounded-[16px] py-1"
          >
            <Ring active={i === current}>
              <StoryArt art={s.art} size={58} />
            </Ring>
            <span className={`line-clamp-2 w-full text-center text-[0.78rem] leading-tight ${i === current ? "font-bold text-[#a62816]" : "font-medium text-ink-2"}`}>{t(s.issue)}</span>
          </button>
        ))}
      </div>

      <ul ref={track} onScroll={onScroll} className={`${RAIL} mt-2 pb-7 pt-4 lg:mt-4 lg:grid lg:grid-cols-4 lg:gap-4 lg:pb-1`}>
        {SAMPLE_STORIES.map((s, i) => (
          <li
            key={s.id}
            aria-roledescription="slide"
            aria-label={t("welcome.stories.slide", { n: num(i + 1), total: num(total) })}
            className="relative flex w-[86%] shrink-0 snap-center snap-always flex-col rounded-[24px] bg-white p-5 shadow-[0_0_0_1px_rgb(28_31_51/0.07),0_10px_28px_-14px_rgb(28_31_51/0.35)] sm:w-[22rem] lg:w-auto"
          >
            <span className="absolute -top-3 right-5 flex rounded-full ring-4 ring-white">
              <SampleChip />
            </span>
            <div className="flex items-center gap-3">
              <span className="hidden lg:block">
                <Ring>
                  <StoryArt art={s.art} size={52} />
                </Ring>
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-display font-semibold leading-snug">{t(s.issue)}</p>
                <p className="text-[0.88rem] font-semibold text-mint-700">{t("welcome.stories.days", { d: num(s.days) })}</p>
              </div>
            </div>
            <blockquote className="mt-4 flex-1 text-[1.02rem] leading-relaxed text-ink">
              <span aria-hidden className="mr-0.5 font-display text-[1.9rem] font-bold leading-none text-[#c8321e]">
                “
              </span>
              {t(s.quote)}
            </blockquote>
            <div className="mt-4 flex items-center gap-3 border-t border-rule pt-4">
              <InitialsAvatar name={t(s.name)} />
              <div className="min-w-0 flex-1">
                <p className="font-semibold leading-tight">{t(s.name)}</p>
                <p className="text-[0.88rem] text-ink-3">{t(s.place)}</p>
              </div>
            </div>
          </li>
        ))}
      </ul>
      <Dashes
        count={total}
        current={current}
        goTo={goTo}
        label={(n) => t("welcome.stories.goTo", { n: num(n), total: num(total) })}
        className="-mt-3 justify-center lg:hidden"
      />
    </section>
  );
}

/* ---- What next: check an application, or staff sign-in ---------------------- */

/**
 * The two things a visitor can do from here, as a pair of cards: citizens check
 * their application (the accent colour, as on the Status button), staff sign in.
 */
function Actions() {
  const { t } = useI18n();
  const staff = useIsStaff();
  const card = "relative isolate flex flex-col overflow-hidden rounded-[28px] p-6 lg:rounded-[32px] lg:p-10";
  const button = "mt-6 inline-flex min-h-13 items-center justify-center gap-2 self-start rounded-full px-6 py-2 font-display font-semibold leading-snug transition-colors sm:px-7";
  return (
    <div className={`${WRAP} grid gap-4 pt-8 lg:grid-cols-2 lg:gap-5 lg:pt-16`}>
      <section aria-labelledby="check-h" className={`${card} bg-[#c8321e] text-white`}>
        <Rosette className="-right-28 -top-32 -z-10 h-72 w-72 text-white/[0.16] lg:-right-20 lg:-top-24 lg:h-80 lg:w-80 lg:text-white/25" />
        <h2 id="check-h" className="font-display text-[1.35rem] font-bold leading-tight lg:text-[1.7rem]">
          {t("welcome.stories.cta")}
        </h2>
        <p className="mt-1.5 max-w-[22rem] flex-1">{t("welcome.status.hint")}</p>
        <Link href="/track" className={`${button} bg-white text-[#a62816] hover:bg-[#fdece8]`}>
          <Icon name="search" size={20} />
          {t("welcome.status.check")}
        </Link>
      </section>

      <section id="staff" aria-labelledby="staff-h" className={`${card} scroll-mt-4 bg-[#f7f2eb]`}>
        <Rosette className="-right-28 -top-32 -z-10 h-72 w-72 text-[#c8321e]/[0.14] lg:-right-20 lg:-top-24 lg:h-80 lg:w-80 lg:text-[#c8321e]/20" />
        <h2 id="staff-h" className="font-display text-[1.35rem] font-bold leading-tight lg:text-[1.7rem]">
          {t("welcome.staff.title")}
        </h2>
        <p className="mt-1.5 max-w-[22rem] flex-1 text-ink-2">{t("welcome.staff.body")}</p>
        <Link href={staff ? "/" : "/login"} className={`${button} bg-[#15161c] text-white hover:bg-[#2a2c36]`}>
          {t(staff ? "welcome.staff.open" : "welcome.staff.button")}
          <Icon name="next" size={20} />
        </Link>
      </section>
    </div>
  );
}

/* ---- Footer ----------------------------------------------------------------- */

/**
 * Who runs the service and the required notices (the same content as the shared
 * PublicFooter), on a dark band that closes the page like the figures band.
 */
function Footer() {
  const { t } = useI18n();
  const links: { href: string; key: MessageKey }[] = [
    { href: "/privacy", key: "footer.privacy" },
    { href: "/terms", key: "footer.terms" },
    { href: "/accessibility", key: "footer.accessibility" },
  ];
  return (
    <footer className="relative isolate mt-12 overflow-hidden bg-[#15161c] text-white lg:mt-20">
      <div aria-hidden className="h-1 bg-[linear-gradient(90deg,#c8321e,#f2a31b,#c8321e)]" />
      <Rosette className="-bottom-28 -right-24 -z-10 h-80 w-80 text-white/15" />
      <div className={`${WRAP} pb-28 pt-9 lg:flex lg:items-end lg:justify-between lg:gap-10 lg:pb-12 lg:pt-12`}>
        <div>
          <div className="flex items-center gap-3">
            <span aria-hidden className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#c8321e] font-display text-[1.15rem] font-bold ring-2 ring-white/85">
              ज
            </span>
            <div className="min-w-0">
              <p className="font-display text-[1.2rem] font-bold leading-tight">{t("app.name")}</p>
              <p className="text-[0.9rem] leading-snug text-white/80">{t("footer.office")}</p>
            </div>
          </div>
          <p className="mt-4 max-w-md text-[0.9rem] text-white/75">{t("footer.contact")}</p>
        </div>
        <nav aria-label={t("footer.nav")} className="mt-6 flex flex-col items-start gap-y-1 border-t border-white/15 pt-4 text-[0.95rem] lg:mt-0 lg:flex-row lg:gap-x-7 lg:border-0 lg:pt-0">
          {links.map((l) => (
            <Link key={l.href} href={l.href} className="inline-flex min-h-10 items-center gap-1 font-medium text-white/90 underline-offset-4 hover:text-white hover:underline">
              {t(l.key)}
              <Icon name="next" size={16} className="text-[#f2a31b] lg:hidden" />
            </Link>
          ))}
        </nav>
      </div>
    </footer>
  );
}

/* ---- Bottom bar (phones and tablets) ---------------------------------------- */

/** The section the visitor is reading: the last one whose top has passed the upper part of the screen. */
function useActiveSection() {
  const [active, setActive] = useState<SectionId>("top");
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const line = window.innerHeight * 0.45;
      let now: SectionId = "top";
      for (const id of SECTIONS) {
        const el = document.getElementById(id);
        if (el && id !== "top" && el.getBoundingClientRect().top <= line) now = id;
      }
      setActive(now);
    };
    const onScroll = () => {
      frame ||= requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);
  return active;
}

const PERSON = "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5a7.5 7.5 0 0 1 15 0";

function BottomNav() {
  const { t } = useI18n();
  const staff = useIsStaff();
  const active = useActiveSection();
  const at: Record<SectionId, "top" | "how" | "photos" | "staff"> = { top: "top", how: "how", figures: "how", photos: "photos", stories: "photos", staff: "staff" };
  const tab = (on: boolean) =>
    `flex h-[66px] min-w-0 flex-col items-center justify-center gap-1 px-0.5 text-center text-[min(0.72rem,14px)] leading-tight ${on ? "font-bold text-[#a62816]" : "font-medium text-ink-3"}`;
  const anchors: { id: "top" | "how" | "photos"; label: MessageKey; icon: IconName }[] = [
    { id: "top", label: "nav.home", icon: "home" },
    { id: "how", label: "welcome.nav.steps", icon: "list" },
    { id: "photos", label: "welcome.nav.photos", icon: "image" },
  ];
  const anchor = (a: (typeof anchors)[number]) => (
    <li key={a.id}>
      <a href={`#${a.id}`} onClick={(e) => jump(e, a.id)} aria-current={at[active] === a.id ? "true" : undefined} className={tab(at[active] === a.id)}>
        <Icon name={a.icon} size={23} />
        <span className="w-full truncate">{t(a.label)}</span>
      </a>
    </li>
  );
  return (
    <nav
      aria-label={t("footer.nav")}
      className="fixed inset-x-0 bottom-0 z-30 rounded-t-[22px] bg-white/95 shadow-[0_-1px_0_rgb(28_31_51/0.08),0_-10px_30px_-12px_rgb(28_31_51/0.3)] backdrop-blur-md lg:hidden"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <ul className="mx-auto grid max-w-xl grid-cols-5 items-end">
        {anchors.slice(0, 2).map(anchor)}
        <li>
          {/* The one thing most visitors came for, raised out of the bar. */}
          <Link href="/track" className="flex h-[66px] min-w-0 flex-col items-center justify-end gap-1 pb-[9px] text-center text-[min(0.72rem,14px)] font-bold leading-tight text-ink">
            <span className="-mt-7 grid h-[54px] w-[54px] shrink-0 place-items-center rounded-full bg-[#c8321e] text-white shadow-[0_8px_18px_-6px_rgb(200_50_30/0.75)] ring-4 ring-white">
              <Icon name="search" size={25} />
            </span>
            <span className="w-full truncate">{t("nav.track")}</span>
          </Link>
        </li>
        {anchors.slice(2).map(anchor)}
        <li>
          <Link href={staff ? "/" : "/login"} className={tab(at[active] === "staff")}>
            <svg width={23} height={23} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0">
              <path d={PERSON} />
            </svg>
            <span className="w-full truncate">{t("welcome.nav.staff")}</span>
          </Link>
        </li>
      </ul>
    </nav>
  );
}
