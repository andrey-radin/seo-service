import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { checkSharePassword } from "@seo/db";
import { getDb } from "@/lib/db";
import { clientIpFromHeader } from "@/lib/client-ip";
import SharePublicLink from "@/components/share-public-link";

export const dynamic = "force-dynamic";

export default async function ShareTokenPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const token = (await params).token;
  const requestHeaders = await headers();
  const userAgent = requestHeaders.get("user-agent");
  const ip = clientIpFromHeader(requestHeaders);

  const check = await checkSharePassword(getDb(), token, null, ip, userAgent);
  if (!check) notFound();

  return (
    <main className="mx-auto max-w-2xl px-6 py-8">
      <SharePublicLink token={token} initial={check} />
    </main>
  );
}
