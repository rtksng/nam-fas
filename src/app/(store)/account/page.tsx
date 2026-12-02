import type { Metadata } from "next";
import { connection } from "next/server";

import { AccountNav } from "@/components/store/account/account-nav";
import { AccountView } from "@/components/store/account/account-view";
import { PageContainer } from "@/components/store/section-heading";
import { requireCustomerPage } from "@/lib/store/customer-page";
import { getMyProfile, listMyAddresses } from "@/modules/customer-accounts/customer-accounts.service";

export const metadata: Metadata = { title: "My account", robots: { index: false, follow: false } };

/** The customer's details and addresses, signing out, and deleting the account. */
export default async function AccountPage() {
  await connection();
  const customer = await requireCustomerPage("/account");
  const [profile, addresses] = await Promise.all([getMyProfile(customer), listMyAddresses(customer)]);
  return (
    <PageContainer className="flex max-w-4xl flex-col gap-6 py-10">
      <div className="flex flex-col gap-1">
        <h1 className="text-4xl sm:text-5xl">My account</h1>
        <p className="text-sm text-muted-foreground">
          {profile.profileComplete ? `Hello, ${profile.name}.` : "Welcome! Tell us your name to get started."}
        </p>
      </div>
      <AccountNav current="account" />
      <AccountView initialProfile={profile} initialAddresses={addresses} />
    </PageContainer>
  );
}
