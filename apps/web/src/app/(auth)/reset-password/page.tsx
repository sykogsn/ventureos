import type { Metadata } from "next";
import { ResetPasswordMissingScreen, ResetPasswordScreen } from "@/modules/auth";
import { safeContinuationPath } from "@/lib/auth/next-path";

export const metadata: Metadata = {
  title: "Reset password",
};

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[]; next?: string | string[] }>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";
  const next = safeContinuationPath(typeof params.next === "string" ? params.next : "") ?? "";

  if (!token) {
    return <ResetPasswordMissingScreen />;
  }

  return <ResetPasswordScreen token={token} next={next} />;
}
