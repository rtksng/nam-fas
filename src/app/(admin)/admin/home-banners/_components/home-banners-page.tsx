"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Eye, EyeOff, GalleryHorizontalEnd, Pencil, Plus, Trash } from "lucide-react";
import Image from "next/image";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiGet, apiSend, getErrorMessage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { HOME_BANNER_LIMITS } from "@/modules/home-banners/home-banners.rules";
import type { HomeBannerDto } from "@/modules/home-banners/home-banners.types";

import { BannerFormDialog } from "./banner-form-dialog";
import { movedOrder } from "./banner-form-values";

/** Admin → Home page banners: the website's home page slideshow, in order. */
export function HomeBannersPage() {
  const queryClient = useQueryClient();
  const banners = useQuery({
    queryKey: queryKeys.homeBanners.all(),
    queryFn: () => apiGet<HomeBannerDto[]>("/home-banners"),
  });
  const [editing, setEditing] = React.useState<{ open: boolean; banner: HomeBannerDto | null }>({
    open: false,
    banner: null,
  });
  const [deleting, setDeleting] = React.useState<HomeBannerDto | null>(null);
  const list = banners.data ?? [];
  const full = list.length >= HOME_BANNER_LIMITS.maxBanners;

  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.homeBanners.all() });
  const reorder = useMutation({
    mutationFn: (ids: string[]) => apiSend<HomeBannerDto[]>("PUT", "/home-banners/order", { ids }),
    onSuccess: (saved) => queryClient.setQueryData(queryKeys.homeBanners.all(), saved),
    onError: async (error) => {
      toast.error(getErrorMessage(error));
      await refresh();
    },
  });
  const toggle = useMutation({
    mutationFn: (banner: HomeBannerDto) =>
      apiSend<HomeBannerDto>("PATCH", `/home-banners/${encodeURIComponent(banner.id)}`, { isActive: !banner.isActive }),
    onSuccess: async (saved) => {
      await refresh();
      toast.success(saved.isActive ? `“${saved.title}” shows on the home page` : `“${saved.title}” is hidden`);
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  const move = (banner: HomeBannerDto, step: -1 | 1) => {
    const ids = movedOrder(
      list.map((entry) => entry.id),
      banner.id,
      step,
    );
    if (ids) reorder.mutate(ids);
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Home page banners"
        description="The big pictures at the top of your website's home page. Shown banners take turns, first to last."
        actions={
          <Button onClick={() => setEditing({ open: true, banner: null })} disabled={full || banners.isPending}>
            <Plus aria-hidden="true" />
            Add banner
          </Button>
        }
      />
      {full ? (
        <p className="text-sm text-muted-foreground">
          You have {HOME_BANNER_LIMITS.maxBanners} banners, the most there can be. Delete one to add another.
        </p>
      ) : null}

      {banners.isPending ? (
        <div className="grid gap-4">
          {[0, 1].map((index) => (
            <Skeleton key={index} className="h-36 w-full rounded-xl" />
          ))}
        </div>
      ) : banners.isError ? (
        <ErrorState title="The banners could not be loaded" onRetry={() => void banners.refetch()} />
      ) : list.length === 0 ? (
        <EmptyState
          icon={GalleryHorizontalEnd}
          title="No banners yet"
          description="Add a wide photo with a title and the page it opens. Until then, the home page shows a simple welcome."
          action={
            <Button onClick={() => setEditing({ open: true, banner: null })}>
              <Plus aria-hidden="true" />
              Add banner
            </Button>
          }
          bordered
        />
      ) : (
        <ol className="flex flex-col gap-4" aria-label="Banners in slideshow order">
          {list.map((banner, index) => (
            <li
              key={banner.id}
              className="flex flex-col gap-4 rounded-xl border bg-card p-3 sm:flex-row sm:items-center sm:p-4"
            >
              <span className="relative block aspect-[2.3/1] w-full shrink-0 overflow-hidden rounded-lg bg-muted sm:w-64">
                {banner.imageUrl ? (
                  <Image src={banner.imageUrl} alt="" fill sizes="256px" unoptimized className="object-cover" />
                ) : null}
                <span className="absolute top-2 left-2 rounded bg-background/90 px-1.5 text-xs font-medium tabular-nums">
                  {index + 1}
                </span>
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 font-medium break-words">{banner.title}</p>
                  {banner.isActive ? <Badge variant="secondary">Shown</Badge> : <Badge variant="outline">Hidden</Badge>}
                </div>
                {banner.subtitle ? (
                  <p className="text-sm break-words text-muted-foreground">{banner.subtitle}</p>
                ) : null}
                <p className="text-xs break-words text-muted-foreground">
                  “{banner.buttonLabel}” opens <span className="font-mono wrap-anywhere">{banner.linkUrl}</span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1 sm:flex-col sm:items-stretch lg:flex-row lg:items-center">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => move(banner, -1)}
                  disabled={index === 0 || reorder.isPending}
                  aria-label={`Move “${banner.title}” up`}
                >
                  <ArrowUp aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => move(banner, 1)}
                  disabled={index === list.length - 1 || reorder.isPending}
                  aria-label={`Move “${banner.title}” down`}
                >
                  <ArrowDown aria-hidden="true" />
                </Button>
                <Button variant="ghost" size="sm" onClick={() => toggle.mutate(banner)} disabled={toggle.isPending}>
                  {banner.isActive ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  {banner.isActive ? "Hide" : "Show"}
                </Button>
                <Button variant="outline" size="sm" onClick={() => setEditing({ open: true, banner })}>
                  <Pencil aria-hidden="true" />
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => setDeleting(banner)}
                >
                  <Trash aria-hidden="true" />
                  Delete
                </Button>
              </div>
            </li>
          ))}
        </ol>
      )}

      <BannerFormDialog
        open={editing.open}
        banner={editing.banner}
        onOpenChange={(open) => setEditing((current) => ({ ...current, open }))}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => (open ? undefined : setDeleting(null))}
        title={`Delete the banner “${deleting?.title ?? ""}”?`}
        description="It leaves the home page and its picture is deleted. To keep it for later, hide it instead."
        confirmLabel="Delete banner"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await apiSend("DELETE", `/home-banners/${encodeURIComponent(deleting.id)}`);
            await refresh();
            toast.success("Banner deleted");
            setDeleting(null);
          } catch (error) {
            toast.error(getErrorMessage(error));
          }
        }}
      />
    </div>
  );
}
