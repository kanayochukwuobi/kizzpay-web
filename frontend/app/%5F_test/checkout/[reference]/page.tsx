import { notFound } from "next/navigation";
import LocalMockCheckoutClient from "./LocalMockCheckoutClient";

export const dynamic = "force-dynamic";

export default async function LocalMockCheckoutPage({
  params,
}: {
  params: Promise<{ reference: string }>;
}) {
  if (process.env.NODE_ENV !== "development"
    || process.env.ALLOW_LOCAL_MOCK_CHECKOUT !== "true"
    || process.env.NEXT_PUBLIC_ALLOW_LOCAL_MOCK_CHECKOUT !== "true"
    || process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS !== "true"
    || !/^demo-[a-z0-9-]{3,40}$/.test(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "")) {
    notFound();
  }

  const { reference } = await params;
  if (!/^kizzpay_[a-f0-9]{32}$/.test(reference)) notFound();
  return <LocalMockCheckoutClient reference={reference} />;
}
