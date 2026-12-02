import type { Metadata } from "next";

import { ROUTES } from "@/config/constants";
import { requireAdminPage } from "@/lib/auth/current-admin";

import { HomeBannersPage } from "./_components/home-banners-page";

export const metadata: Metadata = { title: "Home page banners" };

export default async function HomeBannersRoute() {
  await requireAdminPage(ROUTES.homeBanners);
  return <HomeBannersPage />;
}
