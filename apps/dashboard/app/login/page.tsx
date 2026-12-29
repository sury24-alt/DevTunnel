import type { Metadata } from "next";
import { Suspense } from "react";
import { Standalone } from "@/components/logo";
import { LoginForm } from "./form";

export const metadata: Metadata = { title: "Sign in" };

export default function Page() {
  return (
    <Standalone>
      <Suspense>
        <LoginForm />
      </Suspense>
    </Standalone>
  );
}
