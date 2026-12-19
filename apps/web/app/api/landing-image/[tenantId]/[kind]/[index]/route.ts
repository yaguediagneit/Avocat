import { NextResponse } from "next/server";
import { publicPrisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const DATA_URL = /^data:([\w.+-]+\/[\w.+-]+)(;charset=[\w-]+)?;base64,([\s\S]*)$/;
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);

/** Sert les images de la landing (stockées en data-URL dans la configuration) en binaire cacheable. */
export async function GET(_req: Request, { params }: { params: { tenantId: string; kind: string; index: string } }) {
  const { tenantId, kind } = params;
  const index = Number.parseInt(params.index, 10) || 0;
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) return new NextResponse(null, { status: 404 });

  const tenant = await publicPrisma.tenant.findUnique({
    where: { id: tenantId },
    select: { logoUrl: true, configuration: true },
  });
  if (!tenant) return new NextResponse(null, { status: 404 });

  const config = (tenant.configuration && typeof tenant.configuration === "object" ? tenant.configuration : {}) as Record<string, unknown>;
  const source =
    kind === "logo"
      ? tenant.logoUrl
      : kind === "presentation"
      ? config.presentationImage
      : kind === "hero" && Array.isArray(config.landingImages)
      ? config.landingImages[index]
      : null;

  if (typeof source !== "string") return new NextResponse(null, { status: 404 });
  const match = DATA_URL.exec(source);
  if (!match || !ALLOWED_MIME.has(match[1])) return new NextResponse(null, { status: 404 });

  return new NextResponse(Buffer.from(match[3], "base64"), {
    headers: {
      "Content-Type": match[1],
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
