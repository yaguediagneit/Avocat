import { NextRequest, NextResponse } from "next/server";
import { guard } from "@/lib/api-guard";
import { gedCanRead, gedCanViewJournal, GED_ACTIONS_LABELS, gedPurgeJournal } from "@/lib/ged";
import { Prisma } from "@prisma/client";

const OBJET_TYPES = ["session", "dossier", "fichier", "theme", "label"];
const PER_PAGE = 40;

/**
 * GET /api/ged/journal — journal des accès GED (admin uniquement).
 * Filtres : from, to, user, action, type, ip, q, page. `export=csv` pour le CSV.
 */
export async function GET(req: NextRequest) {
  const ctx = await guard(req, { resource: "documents", action: "read" });
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.isClient || !gedCanRead(ctx.roleInfo) || !gedCanViewJournal(ctx.roleInfo)) {
    return NextResponse.json({ error: "Accès refusé" }, { status: 403 });
  }
  const { prisma } = ctx;
  await gedPurgeJournal(prisma);

  const sp = req.nextUrl.searchParams;
  const f = {
    from: /^\d{4}-\d{2}-\d{2}$/.test(sp.get("from") || "") ? sp.get("from")! : "",
    to: /^\d{4}-\d{2}-\d{2}$/.test(sp.get("to") || "") ? sp.get("to")! : "",
    user: sp.get("user") || "",
    action: sp.get("action") || "",
    type: sp.get("type") || "",
    ip: (sp.get("ip") || "").trim(),
    q: (sp.get("q") || "").trim(),
  };

  const where: Prisma.GedJournalWhereInput = {};
  if (f.from) where.createdAt = { ...(where.createdAt as object || {}), gte: new Date(f.from + "T00:00:00") };
  if (f.to) where.createdAt = { ...(where.createdAt as object || {}), lte: new Date(f.to + "T23:59:59.999") };
  if (f.user) where.userId = f.user;
  if (f.action && GED_ACTIONS_LABELS[f.action]) where.action = f.action;
  if (OBJET_TYPES.includes(f.type)) where.objetType = f.type;
  if (f.ip) where.ipAddress = { startsWith: f.ip };
  if (f.q) where.OR = [{ objetNom: { contains: f.q, mode: "insensitive" } }, { details: { contains: f.q, mode: "insensitive" } }];

  const users = await prisma.user.findMany({
    where: { actif: true },
    select: { id: true, prenom: true, nom: true, email: true },
    orderBy: [{ prenom: "asc" }, { nom: "asc" }],
  });
  const userName = new Map(users.map((u) => [u.id, `${u.prenom} ${u.nom}`.trim()]));

  if (sp.get("export") === "csv") {
    const rows = await prisma.gedJournal.findMany({
      where, orderBy: { id: "desc" }, take: 50000,
    });
    const esc = (v: unknown) => {
      let s = v == null ? "" : String(v);
      if (s !== "" && "=+-@\t\r".includes(s[0])) s = "'" + s;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const lines = [
      ["ID", "Date/heure", "Utilisateur", "Email", "Action", "Type objet", "ID objet", "Objet", "Détails", "Adresse IP"].map(esc).join(";"),
      ...rows.map((r) => [
        String(r.id), r.createdAt.toISOString().replace("T", " ").slice(0, 19),
        userName.get(r.userId || "") || "", users.find((u) => u.id === r.userId)?.email || "",
        GED_ACTIONS_LABELS[r.action] || r.action, r.objetType, r.objetId || "",
        r.objetNom || "", r.details || "", r.ipAddress || "",
      ].map(esc).join(";")),
    ];
    return new NextResponse("﻿" + lines.join("\r\n"), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="journal_ged_${new Date().toISOString().slice(0, 10)}.csv"`,
        "Cache-Control": "private, no-store",
      },
    });
  }

  const total = await prisma.gedJournal.count({ where });
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const page = Math.min(Math.max(1, parseInt(sp.get("page") || "1", 10) || 1), pages);
  const rows = await prisma.gedJournal.findMany({
    where, orderBy: { id: "desc" }, skip: (page - 1) * PER_PAGE, take: PER_PAGE,
  });

  return NextResponse.json({
    rows: rows.map((r) => ({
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
    })),
    total, page, pages, per: PER_PAGE,
    users: users.map((u) => ({ id: u.id, nom: `${u.prenom} ${u.nom}`.trim() })),
    actions: GED_ACTIONS_LABELS,
    filters: f,
  });
}
