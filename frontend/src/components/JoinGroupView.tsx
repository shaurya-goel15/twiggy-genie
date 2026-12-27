import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, CartData, DIET_LABELS, DIETS, labelAllergen, ThemeMode } from "../api";
import { AllergenChips, DietarySeal, IconAlert, ThemeButton } from "./Icons";

interface GroupDish {
  id: string;
  restaurant_id: string;
  restaurant_name?: string;
  name: string;
  veg_type?: string;
  jain_friendly?: boolean;
  price: number;
  spice_level: number;
  eta_minutes: number;
}

interface GroupState {
  group_code: string;
  host_name: string;
  city: string;
  effective_diet: string;
  effective_allergens: string[];
  cart: CartData;
  dishes: GroupDish[];
}

const DIET_RANK: Record<string, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

function itemMatchesDiet(vegType: string, jainFriendly: boolean, diet: string): boolean {
  if (diet === "jain") return vegType === "veg" && jainFriendly;
  if (diet === "veg") return vegType === "veg";
  if (diet === "eggetarian") return vegType === "veg" || vegType === "egg";
  return true;
}

export function JoinGroupView({
  code,
  theme,
  onToggleTheme,
}: {
  code: string;
  theme: ThemeMode;
  onToggleTheme: () => void;
}) {
  const [group, setGroup] = useState<GroupState | null>(null);
  const [memberId, setMemberId] = useState("");
  const [name, setName] = useState("");
  const [diet, setDiet] = useState<(typeof DIETS)[number]>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [dishFilter, setDishFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const closedRef = useRef(false);

  const fetchGroup = useCallback(async () => {
    try {
      const qs = memberId ? `?member_id=${encodeURIComponent(memberId)}` : "";
      const data = await api<GroupState>(`/api/group/${code}${qs}`);
      closedRef.current = false;
      setGroup(data);
    } catch (err) {
      closedRef.current = true;
      setError(err instanceof Error ? err.message : "Group order closed or not found");
    }
  }, [code, memberId]);

  useEffect(() => {
    void fetchGroup();
    const timer = window.setInterval(() => {
      if (!document.hidden && !closedRef.current) void fetchGroup();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [fetchGroup]);

  async function handleJoin(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await api<GroupState & { member_id: string }>(`/api/group/${code}/join`, {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), diet, allergens }),
      });
      setMemberId(res.member_id);
      setGroup(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to join group");
    } finally {
      setBusy(false);
    }
  }

  async function setItemQty(dishId: string, quantity: number) {
    setBusy(true);
    setError("");
    try {
      setGroup(
        await api<GroupState>(`/api/group/${code}/items`, {
          method: "POST",
          body: JSON.stringify({ member_id: memberId, dish_id: dishId, quantity }),
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cannot update dish");
      void fetchGroup();
    } finally {
      setBusy(false);
    }
  }

  if (!group && error) {
    return (
      <main className="min-h-dvh flex items-center justify-center p-6 bg-canvas text-ink">
        <div className="max-w-md w-full bg-surface rounded-2xl border border-hairline p-6 text-center space-y-3">
          <h1 className="text-base font-medium text-ink">Group order unavailable</h1>
          <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
          <a href="/" className="inline-block text-sm font-medium text-accent hover:underline">
            Return to Twiggy Genie
          </a>
        </div>
      </main>
    );
  }

  if (!group) {
    return (
      <main className="min-h-dvh flex items-center justify-center text-sm text-ink-muted bg-canvas">
        Loading group order…
      </main>
    );
  }

  const activeDiet = memberId
    ? group.effective_diet
    : (DIET_RANK[diet] ?? 0) > (DIET_RANK[group.effective_diet] ?? 0)
    ? diet
    : group.effective_diet;
  const activeAllergens = memberId
    ? group.effective_allergens
    : Array.from(new Set([...group.effective_allergens, ...allergens]));

  const liveConflicts = group.cart.items
    .map((item) => {
      const reasons: string[] = [];
      if (!itemMatchesDiet(item.veg_type, item.jain_friendly, activeDiet)) reasons.push(`not ${activeDiet}`);
      if (item.allergens.some((a) => activeAllergens.includes(a))) reasons.push("contains group allergen");
      return reasons.length > 0 ? { dish_id: item.dish_id, name: item.name, reason: reasons.join(", ") } : null;
    })
    .filter((x): x is { dish_id: string; name: string; reason: string } => x !== null);

  const dietText = DIET_LABELS[group.effective_diet as (typeof DIETS)[number]] || group.effective_diet;
  const q = dishFilter.trim().toLowerCase();
  const filteredDishes = q
    ? group.dishes.filter(
        (d) => d.name.toLowerCase().includes(q) || (d.restaurant_name || d.restaurant_id).toLowerCase().includes(q)
      )
    : group.dishes;

  return (
    <main className="min-h-dvh bg-canvas text-ink p-4 sm:p-6">
      <div className="max-w-3xl mx-auto space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <span className="w-2 h-2 rounded-full bg-accent" aria-hidden="true" />
            <span>Twiggy Genie</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchGroup()}
              className="min-h-9 px-2.5 rounded-lg border border-hairline text-xs text-ink-2 hover:text-ink hover:bg-subtle transition-colors cursor-pointer"
            >
              Refresh
            </button>
            <ThemeButton theme={theme} onToggle={onToggleTheme} />
          </div>
        </div>

        <div className="bg-surface rounded-2xl border border-hairline p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-medium tracking-[-0.01em] text-ink">
                {group.host_name}&apos;s order in {group.city}
              </h1>
              <span className="px-2 py-0.5 rounded bg-subtle border border-hairline font-mono text-xs text-ink-2">
                {group.group_code}
              </span>
            </div>
            <p className="text-xs text-ink-2">
              Strictest diet ({dietText}) and combined allergens
              {group.effective_allergens.length > 0
                ? ` (${group.effective_allergens.map(labelAllergen).join(", ")})`
                : ""}{" "}
              apply automatically to everyone.
            </p>
          </div>
          <div className="text-right">
            <div className="text-xs text-ink-muted">Cart total</div>
            <div className="text-lg font-mono font-medium text-ink tabular-nums">₹{group.cart.total}</div>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-300 text-xs px-4 py-2.5 rounded-lg"
          >
            <IconAlert className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {liveConflicts.length > 0 && (
          <div
            role="alert"
            className="flex items-start gap-2 bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs px-4 py-2.5 rounded-lg"
          >
            <IconAlert className="shrink-0 mt-0.5" />
            <span>
              Existing cart items conflict with group rules (
              {liveConflicts.map((i) => `${i.name}: ${i.reason}`).join("; ")}). Ask the host to swap or clear them.
            </span>
          </div>
        )}

        {!memberId ? (
          <form onSubmit={handleJoin} className="bg-surface rounded-2xl border border-hairline p-5 space-y-4">
            <h2 className="text-sm font-medium text-ink">Join with your dietary preferences</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label htmlFor="group-guest-name" className="sr-only">
                  Your name
                </label>
                <input
                  id="group-guest-name"
                  name="name"
                  type="text"
                  required
                  autoComplete="name"
                  placeholder="Your name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full h-11 sm:h-10 px-3 rounded-lg border border-hairline bg-surface text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
                />
              </div>
              <div>
                <label htmlFor="group-guest-diet" className="sr-only">
                  Diet
                </label>
                <select
                  id="group-guest-diet"
                  value={diet}
                  onChange={(e) => setDiet(e.target.value as (typeof DIETS)[number])}
                  className="w-full h-11 sm:h-10 px-3 rounded-lg border border-hairline bg-surface text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
                >
                  {DIETS.map((d) => (
                    <option key={d} value={d}>
                      {DIET_LABELS[d]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <AllergenChips
              selected={allergens}
              onToggle={(a) =>
                setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]))
              }
            />
            <button
              type="submit"
              disabled={busy}
              className="h-11 sm:h-10 px-4 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg text-sm font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              Join group cart
            </button>
          </form>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2 bg-surface rounded-2xl border border-hairline p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-ink">Safe dishes for everyone</h2>
                <div className="w-full sm:w-52">
                  <label htmlFor="group-dish-search" className="sr-only">
                    Search safe dishes
                  </label>
                  <input
                    id="group-dish-search"
                    type="text"
                    value={dishFilter}
                    onChange={(e) => setDishFilter(e.target.value)}
                    placeholder="Filter dishes"
                    className="w-full h-9 px-3 rounded-lg border border-hairline bg-surface text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
                  />
                </div>
              </div>
              <div className="divide-y divide-hairline">
                {filteredDishes.map((d) => (
                  <div key={d.id} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 min-w-0">
                        {d.veg_type && <DietarySeal vegType={d.veg_type} jainFriendly={d.jain_friendly} />}
                        <span className="text-ink truncate">{d.name}</span>
                      </div>
                      <div className="text-xs text-ink-muted font-mono tabular-nums">
                        <span className="font-sans">{d.restaurant_name || d.restaurant_id}</span> · ₹{d.price} · spice {d.spice_level}/5 · {d.eta_minutes} min
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void setItemQty(d.id, 1)}
                      className="min-h-10 sm:min-h-8 px-3 rounded-lg bg-ink hover:opacity-90 text-surface text-xs font-medium transition-opacity cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      Add
                    </button>
                  </div>
                ))}
                {filteredDishes.length === 0 && (
                  <p className="py-4 text-xs text-ink-muted">No matching dishes in this filter.</p>
                )}
              </div>
            </div>

            <div className="bg-surface rounded-2xl border border-hairline p-5 space-y-3 h-fit">
              <h2 className="text-sm font-medium text-ink">Shared cart</h2>
              {group.cart.items.length === 0 ? (
                <p className="text-xs text-ink-muted">No items added yet.</p>
              ) : (
                <div className="divide-y divide-hairline">
                  {group.cart.items.map((item) => (
                    <div key={item.dish_id} className="text-xs flex items-center justify-between gap-2 py-2">
                      <div className="min-w-0 flex items-center gap-1.5">
                        <DietarySeal vegType={item.veg_type} jainFriendly={item.jain_friendly} />
                        <span className="truncate">
                          {item.quantity}x {item.name}
                          {item.added_by ? <span className="text-ink-muted"> · {item.added_by}</span> : null}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono font-medium tabular-nums">₹{item.line_total}</span>
                        {(item.my_quantity ?? 0) > 0 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void setItemQty(item.dish_id, 0)}
                            className="text-ink-muted hover:text-red-600 cursor-pointer disabled:opacity-50"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="pt-2 border-t border-dashed border-line-strong text-xs text-ink-muted">
                Only {group.host_name} can confirm and place the order.
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
