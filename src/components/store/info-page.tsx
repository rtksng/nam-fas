import type * as React from "react";

import { PageContainer } from "./section-heading";

/** A help or policy page: a title, a short introduction, then sections. */
export function InfoPage({
  title,
  intro,
  updated,
  children,
}: {
  title: string;
  intro?: React.ReactNode;
  /** "Last updated" date for policies. */
  updated?: string;
  children: React.ReactNode;
}) {
  return (
    <PageContainer className="max-w-3xl py-12">
      <article className="flex flex-col gap-8">
        <header className="flex flex-col gap-3 border-b pb-6">
          <h1 className="text-4xl sm:text-5xl">{title}</h1>
          {intro ? <p className="text-lg text-muted-foreground">{intro}</p> : null}
          {updated ? <p className="text-xs text-muted-foreground">Last updated {updated}</p> : null}
        </header>
        <div className="flex flex-col gap-8 text-[0.95rem] leading-relaxed">{children}</div>
      </article>
    </PageContainer>
  );
}

export function InfoSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-2xl">{title}</h2>
      <div className="flex flex-col gap-3 text-foreground/90 [&_a]:text-primary [&_a]:underline [&_a]:decoration-primary/40 [&_a]:underline-offset-4 [&_a:hover]:decoration-primary [&_li]:ml-5 [&_li]:list-disc [&_ul]:flex [&_ul]:flex-col [&_ul]:gap-1.5">
        {children}
      </div>
    </section>
  );
}
