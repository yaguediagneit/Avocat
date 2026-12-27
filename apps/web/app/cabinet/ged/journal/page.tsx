import { redirect } from "next/navigation";
import { getServerAuth } from "@/lib/server-auth";
import { gedCanRead, gedCanViewJournal, GED_ACTIONS_LABELS, gedPurgeJournal } from "@/lib/ged";
import { GedJournalClient } from "@/components/ged/journal-client";
import "@/components/ged/ged.css";

export const dynamic = "force-dynamic";

type SP = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || "";
const OBJET_TYPES = ["session", "dossier", "fichier", "theme", "label"];
const PER_PAGE = 40;

export default async function GedJournalPage({ searchParams }: { searchParams: SP }) {
  const auth = await getServerAuth();
  if (!gedCanRead(auth.role) || !gedCanViewJournal(auth.role)) redirect("/cabinet");
  const { prisma } = auth;
  await gedPurgeJournal(prisma);

  const f = {
    from: /^\d{4}-\d{2}-\d{2}$/.test(first(searchParams.from)) ? first(searchParams.from) : "",
    to: /^\d{4}-\d{2}-\d{2}$/.test(first(searchParams.to)) ? first(searchParams.to) : "",
    user: first(searchParams.user),
    action: first(searchParams.action),
    type: first(searchParams.type),
    ip: first(searchParams.ip).trim(),
    q: first(searchParams.q).trim(),
  };

  const where: any = {};
  if (f.from || f.to) {
    where.createdAt = {};
    if (f.from) where.createdAt.gte = new Date(f.from + "T00:00:00");
    if (f.to) where.createdAt.lte = new Date(f.to + "T23:59:59.999");
  }
  if (f.user) where.userId = f.user;
  if (f.action && GED_ACTIONS_LABELS[f.action]) where.action = f.action;
  if (OBJET_TYPES.includes(f.type)) where.objetType = f.type;
  if (f.ip) where.ipAddress = { startsWith: f.ip };
  if (f.q) where.OR = [
    { objetNom: { contains: f.q, mode: "insensitive" } },
    { details: { contains: f.q, mode: "insensitive" } },
  ];

  const total = await prisma.gedJournal.count({ where });
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const page = Math.min(Math.max(1, parseInt(first(searchParams.page), 10) || 1), pages);
  const [rows, users] = await Promise.all([
    prisma.gedJournal.findMany({ where, orderBy: { id: "desc" }, skip: (page - 1) * PER_PAGE, take: PER_PAGE }),
    prisma.user.findMany({
      where: { actif: true },
      select: { id: true, prenom: true, nom: true, email: true },
      orderBy: [{ prenom: "asc" }, { nom: "asc" }],
    }),
  ]);
  const userName = new Map(users.map((u) => [u.id, `${u.prenom} ${u.nom}`.trim()]));

  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) qs.set(k, v);
  const csvHref = `/api/ged/journal?export=csv${qs.size ? "&" + qs.toString() : ""}`;

  const items = rows.map((r) => ({
    id: String(r.id),
    createdAt: r.createdAt.toISOString(),
    utilisateur: userName.get(r.userId || "") || null,
    email: users.find((u) => u.id === r.userId)?.email || null,
    action: r.action,
    actionLabel: GED_ACTIONS_LABELS[r.action] || r.action,
    objetType: r.objetType, objetId: r.objetId, objetNom: r.objetNom,
    details: r.details, ipAddress: r.ipAddress,
    bad: r.action === "login_failed",
    warn: r.action.includes("supprime") || r.action.includes("purge"),
  }));

  return (
    <GedJournalClient
      items={items}
      total={total}
      page={page}
      pages={pages}
      filters={f}
      users={users.map((u) => ({ id: u.id, nom: `${u.prenom} ${u.nom}`.trim() }))}
      actions={GED_ACTIONS_LABELS}
      csvHref={csvHref}
    />
  );
}
