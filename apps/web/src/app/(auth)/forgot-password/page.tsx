import type { Metadata } from "next";
import { ForgotPasswordScreen } from "@/modules/auth";
import { safeContinuationPath } from "@/lib/auth/next-path";

export const metadata: Metadata = {
  title: "Forgot password",
};

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const params = await searchParams;
  const next = safeContinuationPath(typeof params.next === "string" ? params.next : "") ?? "";

  return <ForgotPasswordScreen next={next} />;
}
