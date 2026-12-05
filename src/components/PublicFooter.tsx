"use client";

import Link from "next/link";
import { Rosette } from "@/components/Rosette";
import { Icon } from "@/components/ui/Icon";
import { useI18n, type MessageKey } from "@/lib/i18n";

const LINKS: { href: string; key: MessageKey }[] = [
  { href: "/privacy", key: "footer.privacy" },
  { href: "/terms", key: "footer.terms" },
  { href: "/accessibility", key: "footer.accessibility" },
];

/**
 * Footer for the citizen-facing pages (GIGW / UX4G): who runs the service and
 * the required notices, on a dark band across the full width that closes the
 * page. Place it after the page's <main>, not inside a narrow column.
 * `navSpace` leaves room for a bottom bar on phones.
 */
export function PublicFooter({ navSpace = false }: { navSpace?: boolean }) {
  const { t } = useI18n();
  return (
    <footer className="relative isolate mt-12 overflow-hidden bg-night text-white lg:mt-20">
      <div aria-hidden className="h-1 bg-[linear-gradient(90deg,var(--color-accent),var(--color-gold),var(--color-accent))]" />
      <Rosette className="-bottom-28 -right-24 -z-10 h-80 w-80 text-white/15" />
      <div className={`mx-auto w-full max-w-[72rem] px-5 pt-9 lg:flex lg:items-end lg:justify-between lg:gap-10 lg:px-8 lg:pb-12 lg:pt-12 ${navSpace ? "pb-28" : "pb-10"}`}>
        <div>
          <div className="flex items-center gap-3">
            <span aria-hidden className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-accent font-display text-[1.15rem] font-bold ring-2 ring-white/85">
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
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} className="inline-flex min-h-10 items-center gap-1 font-medium text-white/90 underline-offset-4 hover:text-white hover:underline">
              {t(l.key)}
              <Icon name="next" size={16} className="text-gold lg:hidden" />
            </Link>
          ))}
        </nav>
      </div>
    </footer>
  );
}
