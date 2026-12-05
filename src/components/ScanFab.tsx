"use client";

import Link from "next/link";
import { useI18n } from "@/lib/i18n";
import { Icon } from "./ui/Icon";

/**
 * Floating Scan button for wide screens, where there is no bottom bar: the
 * app's main action over the lists (Queue, Applications). On phones Scan is
 * the raised button in the middle of the bottom bar instead.
 */
export function ScanFab() {
  const { t } = useI18n();
  return (
    <Link
      href="/capture"
      aria-label={t("home.scan.label")}
      title={t("home.scan.label")}
      className="fixed bottom-6 right-6 z-10 hidden h-14 items-center gap-2 rounded-full bg-primary px-6 font-display font-semibold text-on-primary shadow-[var(--elevation-2)] transition-[background-color,box-shadow] hover:bg-primary-hover hover:shadow-[var(--elevation-3)] lg:inline-flex"
    >
      <Icon name="camera" size={22} />
      {t("nav.scan")}
    </Link>
  );
}
