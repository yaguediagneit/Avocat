"use client";

import { useRouter, usePathname } from "next/navigation";

interface Option {
  value: string;
  label: string;
}

export interface LegalFiltersValues {
  type: string;
  source: string;
  juridiction: string;
  matiere: string;
  statut: string;
  du: string;
  au: string;
}

interface LegalFiltersProps {
  q: string;
  values: LegalFiltersValues;
  options: {
    type: Option[];
    source: Option[];
    juridiction: Option[];
    matiere: Option[];
    statut: Option[];
  };
}

export function LegalFilters({ q, values, options }: LegalFiltersProps) {
  const router = useRouter();
  const pathname = usePathname();

  const apply = (form: HTMLFormElement) => {
    const fd = new FormData(form);
    const params = new URLSearchParams();
    for (const [k, v] of fd.entries()) {
      if (typeof v === "string" && v) params.set(k, v);
    }
    router.push(`${pathname}?${params.toString()}`);
  };

  const reset = () => {
    router.push(pathname);
  };

  const select = (
    name: keyof LegalFiltersValues,
    label: string,
    opts: Option[]
  ) => (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-gray-500">{label}</span>
      <select
        name={name}
        defaultValue={values[name]}
        className="w-full rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-black"
      >
        <option value="">Tous</option>
        {opts.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );

  const dateInput = (name: "du" | "au", label: string) => (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-gray-500">{label}</span>
      <input
        type="date"
        name={name}
        defaultValue={values[name]}
        className="w-full rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-black"
      />
    </label>
  );

  return (
    <form
      className="card grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-6"
      onSubmit={(e) => {
        e.preventDefault();
        apply(e.currentTarget);
      }}
    >
      <div className="col-span-2 sm:col-span-3 lg:col-span-6">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-gray-500">Recherche</span>
          <span className="relative block">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                />
              </svg>
            </span>
            <input
              type="search"
              name="q"
              defaultValue={q}
              placeholder="Rechercher un texte, une référence, un article… (ex. « divorce », « 2001-03 », « bail »)"
              autoComplete="off"
              onKeyDown={(e) => {
                // Entrée = bouton « Filtrer » : soumet tout le
                // formulaire (recherche + filtres + dates).
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              className="w-full rounded-md border border-gray-300 bg-white py-2 pl-9 pr-3 text-sm text-black outline-none focus:border-cabinet-500 focus:ring-1 focus:ring-cabinet-500"
            />
          </span>
        </label>
      </div>
      {select("type", "Type", options.type)}
      {select("source", "Source", options.source)}
      {select("juridiction", "Juridiction", options.juridiction)}
      {select("matiere", "Matière", options.matiere)}
      {select("statut", "Statut", options.statut)}
      <div className="col-span-2 grid grid-cols-2 gap-3 sm:col-span-3 lg:col-span-2">
        {dateInput("du", "Publiée / adoptée du")}
        {dateInput("au", "au")}
      </div>
      <div className="col-span-2 flex items-end gap-2 sm:col-span-3 lg:col-span-6 lg:justify-end">
        <button type="submit" className="btn-primary text-sm">
          Filtrer
        </button>
        <button
          type="button"
          onClick={reset}
          className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-50"
        >
          Réinitialiser
        </button>
      </div>
    </form>
  );
}
