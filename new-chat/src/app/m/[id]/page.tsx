import type { Metadata } from "next";
import PhoneClient from "@/components/PhoneClient";

export const metadata: Metadata = {
  title: "连接到电脑 · iMirror",
  robots: { index: false, follow: false },
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PhoneClient id={id} />;
}
