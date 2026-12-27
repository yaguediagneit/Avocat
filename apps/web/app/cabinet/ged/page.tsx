import { redirect } from "next/navigation";
import { getServerAuth } from "@/lib/server-auth";
import { hasPermission } from "@/lib/rbac";
import { gedCanRead } from "@/lib/ged";
import { getGedData, GedDataParams } from "@/lib/ged-data";
import { GedApp } from "@/components/ged/ged-app";

export const dynamic = "force-dynamic";

type SP = Record<string, string | string[] | undefined>;

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export default async function GedPage({ searchParams }: { searchParams: SP }) {
  const auth = await getServerAuth();
  if (!gedCanRead(auth.role) || !hasPermission(auth.role, "documents", "read")) {
    redirect("/cabinet");
  }

  const params: GedDataParams = {
    view: first(searchParams.view),
    dossier: first(searchParams.dossier),
    page: first(searchParams.page),
    sort: first(searchParams.sort) || first(searchParams.o),
    s: first(searchParams.s),
    q: first(searchParams.q),
    from: first(searchParams.from),
    to: first(searchParams.to),
    fdossier: first(searchParams.fdossier),
    sub: first(searchParams.sub),
    theme: first(searchParams.theme),
    labels: [
      ...(Array.isArray(searchParams["labels[]"]) ? searchParams["labels[]"] : searchParams["labels[]"] ? [searchParams["labels[]"] as string] : []),
      ...(Array.isArray(searchParams.labels) ? searchParams.labels : searchParams.labels ? [searchParams.labels] : []),
    ],
    user: first(searchParams.user),
    statut: first(searchParams.statut),
  };

  const data = await getGedData(
    auth.prisma,
    { userId: auth.userId, roleInfo: auth.role },
    params
  );

  // Paramètres courants pour reconstruire les liens côté client.
  const current: Record<string, string> = {};
  for (const [k, v] of Object.entries(searchParams)) {
    const s = first(v);
    if (s === undefined || s === "") continue;
    if (k === "labels[]" || k === "labels") {
      const all = Array.isArray(searchParams["labels[]"]) ? searchParams["labels[]"] : searchParams["labels[]"] ? [searchParams["labels[]"] as string] : [];
      const all2 = Array.isArray(searchParams.labels) ? searchParams.labels : searchParams.labels ? [searchParams.labels] : [];
      current["labels[]"] = [...all, ...all2].join(",");
      continue;
    }
    current[k] = s;
  }

  return <GedApp data={data} params={current} />;
}
