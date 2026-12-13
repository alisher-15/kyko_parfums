"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { ROLE_LABELS } from "@/lib/format";
import { isStaff } from "@/lib/staff";
import type { AdminUser, Page } from "@/lib/types";

/** A customer for a till receipt or a new order: searched by phone, email, name or company. */
export function CustomerPicker({
  customer,
  onChange,
  hint = "Необязательно. Для оптового клиента подставится его цена, продажа попадёт в его историю.",
  customersOnly = false,
}: {
  customer: AdminUser | null;
  onChange: (u: AdminUser | null) => void;
  hint?: string;
  /** Leave staff accounts out (an order for a customer can't be an employee's; the API says 422). */
  customersOnly?: boolean;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<AdminUser[]>([]);

  useEffect(() => {
    const term = q.trim();
    let cancelled = false;
    const timer = setTimeout(() => {
      // The server finds a customer from 3 characters on (a cashier gets no list of everyone).
      if (term.length < 3) {
        setResults([]);
        return;
      }
      api<Page<AdminUser>>("/admin/users", { query: { q: term, page_size: 6 } })
        .then((r) => !cancelled && setResults(customersOnly ? r.items.filter((u) => !isStaff(u.role)) : r.items))
        .catch(() => !cancelled && setResults([]));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q, customersOnly]);

  if (customer) {
    return (
      <div className="card flex items-start justify-between gap-3 p-4">
        <div>
          <span className="label">Покупатель</span>
          <div className="font-semibold">{customer.full_name ?? customer.email}</div>
          <div className="text-xs text-muted">
            {customer.email}
            {customer.phone ? ` · ${customer.phone}` : ""}
          </div>
          <span className="chip mt-1">{ROLE_LABELS[customer.role]}</span>
        </div>
        <button className="text-xs text-muted hover:text-ink" onClick={() => onChange(null)}>
          Убрать
        </button>
      </div>
    );
  }

  return (
    <div className="card p-4">
      <label className="block">
        <span className="label">Покупатель — найти клиента</span>
        <input
          className="input"
          placeholder="Телефон, email, имя или компания"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoComplete="off"
        />
      </label>
      <p className="mt-1 text-xs text-muted">{hint}</p>
      {results.length > 0 && (
        <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
          {results.map((u) => (
            <li key={u.id}>
              <button
                type="button"
                className="w-full px-3 py-2 text-left text-sm hover:bg-cream"
                onClick={() => {
                  onChange(u);
                  setQ("");
                  setResults([]);
                }}
              >
                <div className="font-semibold">{u.full_name ?? u.email}</div>
                <div className="text-xs text-muted">
                  {u.email}
                  {u.phone ? ` · ${u.phone}` : ""} · {ROLE_LABELS[u.role]}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
