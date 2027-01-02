import type { Metadata } from "next";
import { DemoShell } from "@/components/demo-shell";
import { DemoProvider } from "@/hooks/use-demo";

export const metadata: Metadata = {
  title: "Sample-data demo",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <DemoProvider>
      <DemoShell>{children}</DemoShell>
    </DemoProvider>
  );
}
