import { useEffect, useRef, useState } from "react";
import { ALLERGENS, CITIES, DIET_LABELS, DIETS, labelAllergen, ThemeMode, UserProfile } from "../api";
import { IconChevronDown, ThemeButton } from "./Icons";

interface ProfileBarProps {
  user: UserProfile;
  theme: ThemeMode;
  sseConnected: boolean;
  onToggleTheme: () => void;
  onUpdate: (patch: Partial<UserProfile>) => Promise<void>;
  onLogout: () => void;
}

export function ProfileBar({
  user,
  theme,
  sseConnected,
  onToggleTheme,
  onUpdate,
  onLogout,
}: ProfileBarProps) {
  const [budgetDraft, setBudgetDraft] = useState(String(user.budget));
  const [addressDraft, setAddressDraft] = useState(user.address);
  const [openMenu, setOpenMenu] = useState<"address" | "allergens" | null>(null);
  const menuGroupRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => setBudgetDraft(String(user.budget)), [user.budget]);
  useEffect(() => setAddressDraft(user.address), [user.address]);

  useEffect(() => {
    if (!openMenu) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuGroupRef.current && !menuGroupRef.current.contains(e.target as Node)) setOpenMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  function commitBudget() {
    const v = Math.floor(Number(budgetDraft));
    if (Number.isFinite(v) && v >= 1 && v <= 50000) {
      if (v !== user.budget) void onUpdate({ budget: v });
      else setBudgetDraft(String(v));
    } else {
      setBudgetDraft(String(user.budget));
    }
  }

  function commitAddress() {
    const trimmed = addressDraft.trim();
    if (trimmed && trimmed !== user.address) void onUpdate({ address: trimmed });
    else setAddressDraft(user.address);
    setOpenMenu(null);
  }

  function toggleAllergen(a: string) {
    const next = user.allergens.includes(a)
      ? user.allergens.filter((x) => x !== a)
      : [...user.allergens, a];
    void onUpdate({ allergens: next });
  }

  const ctrlCls =
    "min-h-10 sm:min-h-8 px-2.5 rounded-lg border border-hairline bg-surface text-ink font-medium focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent";

  return (
    <header className="bg-surface border-b border-hairline px-4 lg:px-6 min-h-14 py-2 shrink-0 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2 text-sm font-semibold text-ink shrink-0">
          <span className="w-2 h-2 rounded-full bg-accent" aria-hidden="true" />
          <span>Twiggy Genie</span>
        </div>
        <span className="h-4 w-px bg-hairline hidden sm:block" aria-hidden="true" />
        <span
          aria-live="polite"
          className="inline-flex items-center gap-1.5 text-xs text-ink-muted shrink-0"
          title={sseConnected ? "Live order updates connected" : "Connecting to live updates"}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${sseConnected ? "bg-emerald-600" : "bg-line-strong"}`}
            aria-hidden="true"
          />
          {sseConnected ? "Live" : "Offline"}
        </span>
      </div>

      <div
        ref={menuGroupRef}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setOpenMenu(null);
        }}
        className="flex flex-wrap items-center gap-2 text-xs"
      >
        <div>
          <label htmlFor="bar-city" className="sr-only">
            City
          </label>
          <select id="bar-city" value={user.city} onChange={(e) => void onUpdate({ city: e.target.value })} className={ctrlCls}>
            {CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="relative">
          <button
            type="button"
            aria-haspopup="true"
            aria-expanded={openMenu === "address"}
            onClick={() => setOpenMenu((m) => (m === "address" ? null : "address"))}
            title={`Delivery address: ${user.address}`}
            className={`${ctrlCls} max-w-44 truncate inline-flex items-center gap-1 text-ink-2 hover:text-ink cursor-pointer`}
          >
            <span className="truncate">{user.address}</span>
          </button>
          {openMenu === "address" && (
            <div className="absolute left-0 sm:right-0 sm:left-auto mt-2 w-72 rounded-xl bg-elevated border border-hairline shadow-lg p-3 z-20 space-y-2">
              <label htmlFor="bar-address" className="block text-xs font-medium text-ink-2">
                Delivery address
              </label>
              <input
                id="bar-address"
                type="text"
                autoComplete="street-address"
                value={addressDraft}
                onChange={(e) => setAddressDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitAddress();
                }}
                className="w-full h-9 px-2.5 rounded-lg border border-hairline bg-surface text-xs text-ink focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setOpenMenu(null)}
                  className="h-8 px-2.5 rounded-md text-xs text-ink-2 hover:bg-subtle cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={commitAddress}
                  className="h-8 px-3 rounded-md bg-accent hover:bg-accent-hover text-accent-fg text-xs font-medium cursor-pointer"
                >
                  Save
                </button>
              </div>
            </div>
          )}
        </div>

        <div>
          <label htmlFor="bar-diet" className="sr-only">
            Diet
          </label>
          <select
            id="bar-diet"
            value={user.diet}
            onChange={(e) => void onUpdate({ diet: e.target.value as UserProfile["diet"] })}
            className={ctrlCls}
          >
            {DIETS.map((d) => (
              <option key={d} value={d}>
                {DIET_LABELS[d]}
              </option>
            ))}
          </select>
        </div>

        <label
          htmlFor="bar-budget"
          className="inline-flex items-center min-h-10 sm:min-h-8 px-2.5 rounded-lg border border-hairline bg-surface focus-within:ring-2 focus-within:ring-accent/25 focus-within:border-accent"
        >
          <span className="text-ink-muted mr-1">₹</span>
          <input
            id="bar-budget"
            type="number"
            min={1}
            max={50000}
            aria-label="Default budget"
            value={budgetDraft}
            onChange={(e) => setBudgetDraft(e.target.value)}
            onBlur={commitBudget}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            className="w-16 bg-transparent text-ink font-medium tabular-nums focus:outline-none"
          />
        </label>

        <div className="relative">
          <button
            type="button"
            aria-haspopup="true"
            aria-expanded={openMenu === "allergens"}
            onClick={() => setOpenMenu((m) => (m === "allergens" ? null : "allergens"))}
            className={`min-h-10 sm:min-h-8 px-2.5 rounded-lg border inline-flex items-center gap-1.5 font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              user.allergens.length > 0
                ? "border-ink bg-ink text-surface"
                : "border-hairline bg-surface text-ink-2 hover:bg-subtle"
            }`}
          >
            <span>Allergens</span>
            {user.allergens.length > 0 && (
              <span className="font-mono text-[11px] tabular-nums opacity-80">{user.allergens.length}</span>
            )}
            <IconChevronDown className="opacity-70" />
          </button>

          {openMenu === "allergens" && (
            <div className="absolute right-0 mt-2 w-56 rounded-xl bg-elevated border border-hairline shadow-lg p-3 z-20 space-y-2">
              <div className="text-xs font-medium text-ink-muted">Allergens to avoid</div>
              <div className="space-y-1">
                {ALLERGENS.map((a) => {
                  const active = user.allergens.includes(a);
                  return (
                    <button
                      key={a}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleAllergen(a)}
                      className={`w-full min-h-9 sm:min-h-8 px-2.5 rounded-lg text-left text-xs flex items-center justify-between transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                        active ? "bg-ink text-surface font-medium" : "text-ink-2 hover:bg-subtle"
                      }`}
                    >
                      <span>{labelAllergen(a)}</span>
                      <span className="text-[11px] opacity-75">{active ? "Blocked" : "Allow"}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <ThemeButton theme={theme} onToggle={onToggleTheme} sizeClass="w-10 h-10 sm:w-8 sm:h-8" />

        <button
          type="button"
          onClick={onLogout}
          className="min-h-10 sm:min-h-8 px-2.5 rounded-lg border border-hairline text-ink-2 hover:text-ink hover:bg-subtle transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          Sign out
        </button>
      </div>
    </header>
  );
}
