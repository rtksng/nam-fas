import { notFound } from "next/navigation";

/**
 * Unknown addresses under the admin's sign-in page: the bare not-found page shared by both apps, as
 * before the shop's catch-all (which must not show the shop on the admin app).
 */
export default function LoginMissingPage(): never {
  notFound();
}
