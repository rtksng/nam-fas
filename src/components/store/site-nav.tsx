"use client";

import { ArrowRight, ChevronDown } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { isLightSwatch, swatchColor } from "@/lib/store/colors";
import { cn } from "@/lib/utils";

import { StoreImage } from "./store-image";
import { eyebrow } from "./ui";

export interface NavLink {
  href: string;
  label: string;
  count?: number;
}

export interface NavData {
  collections: NavLink[];
  weaves: NavLink[];
  fabrics: NavLink[];
  colours: NavLink[];
  prices: NavLink[];
  weddingWeek: NavLink[];
  celebrations: NavLink[];
  feature: { href: string; label: string; imageUrl: string } | null;
}

type Panel = "sarees" | "occasions";

/**
 * The menu's items fill the header's height (a wide target for the pointer), so the keyboard outline is drawn
 * round the words instead of round that tall box.
 */
const navLabel =
  "flex items-center gap-1 outline-offset-[6px] outline-store-maroon group-focus-visible/navitem:outline-2";

function LinkList({ title, links, onNavigate }: { title: string; links: NavLink[]; onNavigate: () => void }) {
  if (links.length === 0) return null;
  return (
    <div className="flex flex-col gap-4">
      <p className={eyebrow}>{title}</p>
      <ul className="flex flex-col gap-1.5">
        {links.map((link) => (
          <li key={link.href}>
            <Link
              href={link.href}
              onClick={onNavigate}
              className="group/link flex items-baseline gap-2 py-0.5 text-sm text-store-ink-soft transition-colors hover:text-store-ink"
            >
              <span className="underline-offset-4 group-hover/link:underline">{link.label}</span>
              {link.count !== undefined ? (
                <span className="text-xs text-muted-foreground tabular-nums">{link.count}</span>
              ) : null}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ColourList({ links, onNavigate }: { links: NavLink[]; onNavigate: () => void }) {
  if (links.length === 0) return null;
  return (
    <div className="flex flex-col gap-4">
      <p className={eyebrow}>Colour</p>
      <ul className="grid grid-cols-2 gap-x-6 gap-y-2">
        {links.map((link) => {
          const hex = swatchColor(link.label);
          return (
            <li key={link.href}>
              <Link
                href={link.href}
                onClick={onNavigate}
                className="flex min-h-6 items-center gap-2 text-sm text-store-ink-soft hover:text-store-ink hover:underline hover:underline-offset-4"
              >
                <span
                  className={cn(
                    "size-3 shrink-0 rounded-full",
                    (!hex || isLightSwatch(hex)) && "ring-1 ring-store-ink/20 ring-inset",
                  )}
                  style={hex ? { backgroundColor: hex } : undefined}
                  aria-hidden="true"
                />
                {link.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The header's menu on wide screens: New in, Sarees and Occasions (each opening a panel under the
 * header, by pointer or keyboard; Escape or a click elsewhere closes it), and the heirloom edit.
 */
export function SiteNav({ data }: { data: NavData }) {
  const [open, setOpen] = React.useState<Panel | null>(null);
  const closeTimer = React.useRef<number | null>(null);
  const navRef = React.useRef<HTMLDivElement>(null);
  const triggers = React.useRef<Record<Panel, HTMLButtonElement | null>>({ sarees: null, occasions: null });
  /** How the last press on a trigger was made ("mouse", "touch", "pen"; null for the keyboard). */
  const lastPointer = React.useRef<string | null>(null);

  const cancelClose = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const closeSoon = () => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => setOpen(null), 160);
  };
  const close = React.useCallback(() => setOpen(null), []);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      triggers.current[open]?.focus();
      setOpen(null);
    };
    const onPointer = (event: PointerEvent) => {
      if (!navRef.current?.contains(event.target as Node)) setOpen(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const trigger = (panel: Panel, label: string) => (
    <button
      ref={(element) => {
        triggers.current[panel] = element;
      }}
      type="button"
      aria-expanded={open === panel}
      aria-controls={`nav-${panel}`}
      onPointerDown={(event) => {
        lastPointer.current = event.pointerType;
      }}
      onClick={() => {
        // A mouse has opened it on the way in: its click keeps it open. A tap or the keyboard toggles it.
        const toggles = lastPointer.current !== "mouse";
        lastPointer.current = null;
        setOpen((current) => (toggles && current === panel ? null : panel));
      }}
      onPointerEnter={(event) => {
        // A mouse opens it on hover; touch screens open it with the tap above.
        if (event.pointerType === "touch") return;
        cancelClose();
        setOpen(panel);
      }}
      className={cn(
        "group/navitem store-focus-parent flex h-full items-center text-[0.85rem] font-medium tracking-[0.02em] transition-colors",
        open === panel ? "text-store-ink" : "text-store-ink-soft hover:text-store-ink",
      )}
    >
      <span className={navLabel}>
        {label}
        <ChevronDown
          className={cn("size-3.5 transition-transform", open === panel && "rotate-180")}
          aria-hidden="true"
        />
      </span>
    </button>
  );

  // Each panel follows its button in the page, so the keyboard goes from the button straight into it.
  const sareesPanel = (
    <div
      id="nav-sarees"
      hidden={open !== "sarees"}
      className="absolute inset-x-0 top-full border-y border-store-hairline bg-store-surface"
      onClick={(event) => (event.target as HTMLElement).closest("a") && close()}
    >
      <div className="mx-auto grid max-w-[90rem] grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,1.3fr)] gap-10 px-14 py-11">
        <LinkList title="Collections" links={data.collections} onNavigate={close} />
        <LinkList title="Style" links={data.weaves} onNavigate={close} />
        <div className="flex flex-col gap-10">
          <LinkList title="Fabric" links={data.fabrics} onNavigate={close} />
          <LinkList title="Price" links={data.prices} onNavigate={close} />
        </div>
        <ColourList links={data.colours} onNavigate={close} />
        {data.feature ? (
          <Link href={data.feature.href} onClick={close} className="group/feature flex flex-col gap-3">
            <span className="relative block aspect-[4/5] overflow-hidden bg-store-paper-deep">
              <StoreImage
                src={data.feature.imageUrl}
                alt=""
                sizes="20rem"
                className="object-[50%_20%] transition-transform duration-700 group-hover/feature:scale-[1.03]"
              />
            </span>
            <span className="flex items-center gap-1.5 text-sm font-medium text-store-ink">
              {data.feature.label}
              <ArrowRight
                className="size-3.5 transition-transform group-hover/feature:translate-x-0.5"
                aria-hidden="true"
              />
            </span>
          </Link>
        ) : null}
      </div>
    </div>
  );

  const occasionsPanel = (
    <div
      id="nav-occasions"
      hidden={open !== "occasions"}
      className="absolute inset-x-0 top-full border-y border-store-hairline bg-store-surface"
      onClick={(event) => (event.target as HTMLElement).closest("a") && close()}
    >
      <div className="mx-auto grid max-w-[90rem] grid-cols-2 gap-16 px-14 py-12">
        {[
          { title: "The wedding week", links: data.weddingWeek },
          { title: "Every celebration", links: data.celebrations },
        ].map((group) =>
          group.links.length > 0 ? (
            <div key={group.title} className="flex flex-col gap-5">
              <p className={eyebrow}>{group.title}</p>
              <ul className="flex flex-col">
                {group.links.map((link) => (
                  <li key={link.href} className="border-b border-store-hairline last:border-b-0">
                    <Link
                      href={link.href}
                      onClick={close}
                      className="group/occasion flex items-baseline justify-between gap-6 py-3"
                    >
                      <span className="font-heading text-[1.7rem] leading-none text-store-ink transition-colors group-hover/occasion:text-store-maroon">
                        {link.label}
                      </span>
                      <span className="text-xs text-muted-foreground tabular-nums">{link.count} sarees</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null,
        )}
      </div>
    </div>
  );

  const plain =
    "group/navitem store-focus-parent flex h-full items-center text-[0.85rem] font-medium tracking-[0.02em] text-store-ink-soft transition-colors hover:text-store-ink";

  return (
    <div
      ref={navRef}
      className="hidden h-full lg:block"
      onPointerLeave={(event) => event.pointerType !== "touch" && closeSoon()}
      onPointerEnter={cancelClose}
    >
      <nav aria-label="Shop" className="h-full">
        <ul className="flex h-full items-center gap-9">
          <li className="h-full">
            <Link
              href="/sarees?sort=newest"
              className={plain}
              onPointerEnter={(event) => event.pointerType !== "touch" && closeSoon()}
            >
              <span className={navLabel}>New in</span>
            </Link>
          </li>
          <li className="h-full">
            {trigger("sarees", "Sarees")}
            {sareesPanel}
          </li>
          <li className="h-full">
            {trigger("occasions", "Occasions")}
            {occasionsPanel}
          </li>
          <li className="h-full">
            <Link
              href="/sarees?featured=1"
              className={plain}
              onPointerEnter={(event) => event.pointerType !== "touch" && closeSoon()}
            >
              <span className={navLabel}>The heirloom edit</span>
            </Link>
          </li>
        </ul>
      </nav>
    </div>
  );
}
