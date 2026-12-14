import type { Metadata } from "next";
import { ForgotPasswordSentScreen } from "@/modules/auth";
import { safeContinuationPath } from "@/lib/auth/next-path";

export const metadata: Metadata = {
  title: "Forgot password",
};

export default async function ForgotPasswordSentPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const params = await searchParams;
  const next = safeContinuationPath(typeof params.next === "string" ? params.next : "") ?? "";

  return <ForgotPasswordSentScreen next={next} />;
}
