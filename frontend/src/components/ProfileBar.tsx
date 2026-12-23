import { useEffect, useState } from "react";
import { ALLERGENS, CITIES, DIETS, UserProfile } from "../api";

interface ProfileBarProps {
  user: UserProfile;
  sseConnected: boolean;
  onUpdate: (patch: Partial<UserProfile>) => Promise<void>;
  onLogout: () => void;
}

export function ProfileBar({ user, sseConnected, onUpdate, onLogout }: ProfileBarProps) {
  const [budgetDraft, setBudgetDraft] = useState(String(user.budget));

  useEffect(() => {
    setBudgetDraft(String(user.budget));
  }, [user.budget]);

  function commitBudget() {
    const v = Math.floor(Number(budgetDraft));
    if (Number.isFinite(v) && v >= 1 && v <= 50000) {
      if (v !== user.budget) void onUpdate({ budget: v });
      else setBudgetDraft(String(v));
    } else {
      setBudgetDraft(String(user.budget));
    }
  }

  function toggleAllergen(a: string) {
    const next = user.allergens.includes(a)
      ? user.allergens.filter((x) => x !== a)
      : [...user.allergens, a];
    void onUpdate({ allergens: next });
  }

  return (
    <header className="bg-white border-b border-stone-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <span className="font-bold text-lg tracking-tight text-orange-600">Twiggy Genie</span>
        <span
          className={`inline-flex items-center gap-1.5 text-xs px-2 py-0.5 rounded-full ${
            sseConnected ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-500"
          }`}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${sseConnected ? "bg-emerald-500" : "bg-stone-400"}`} />
          {sseConnected ? "Live" : "Connecting"}
        </span>
        <span className="text-xs text-stone-500 hidden sm:inline">{user.email}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <select
          aria-label="City"
          value={user.city}
          onChange={(e) => void onUpdate({ city: e.target.value })}
          className="px-2 py-1 rounded-lg border border-stone-300 bg-white font-medium"
        >
          {CITIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          aria-label="Diet"
          value={user.diet}
          onChange={(e) => void onUpdate({ diet: e.target.value as UserProfile["diet"] })}
          className="px-2 py-1 rounded-lg border border-stone-300 bg-white font-medium"
        >
          {DIETS.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>

        <label className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-stone-300 bg-white">
          <span className="text-stone-500">₹</span>
          <input
            type="number"
            min={1}
            max={50000}
            aria-label="Default Budget"
            value={budgetDraft}
            onChange={(e) => setBudgetDraft(e.target.value)}
            onBlur={commitBudget}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.currentTarget.blur();
              }
            }}
            className="w-14 font-medium focus:outline-none"
          />
        </label>

        <div className="flex flex-wrap items-center gap-1">
          {ALLERGENS.map((a) => {
            const active = user.allergens.includes(a);
            return (
              <button
                key={a}
                type="button"
                onClick={() => toggleAllergen(a)}
                className={`px-2 py-0.5 rounded-full border cursor-pointer transition ${
                  active
                    ? "bg-red-100 border-red-300 text-red-800 font-semibold"
                    : "bg-stone-50 border-stone-200 text-stone-500 hover:bg-stone-100"
                }`}
              >
                {active ? `No ${a}` : a}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onLogout}
          className="px-2.5 py-1 rounded-lg border border-stone-300 text-stone-700 hover:bg-stone-100 cursor-pointer"
        >
          Sign out
        </button>
      </div>
    </header>
  );
}
