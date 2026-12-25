import { FormEvent, useEffect, useState } from "react";
import { ALLERGENS, api, CartData, DIETS } from "../api";

interface GroupDish {
  id: string;
  restaurant_id: string;
  restaurant_name?: string;
  name: string;
  price: number;
  spice_level: number;
  eta_minutes: number;
}

interface IncompatibleItem {
  dish_id: string;
  name: string;
  reason: string;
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

export function JoinGroupView({ code }: { code: string }) {
  const [group, setGroup] = useState<GroupState | null>(null);
  const [memberId, setMemberId] = useState("");
  const [name, setName] = useState("");
  const [diet, setDiet] = useState<(typeof DIETS)[number]>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [incompatible, setIncompatible] = useState<IncompatibleItem[]>([]);

  useEffect(() => {
    api<GroupState>(`/api/group/${code}`)
      .then(setGroup)
      .catch((err) => setError(err instanceof Error ? err.message : "Group not found"));
  }, [code]);

  async function handleJoin(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await api<GroupState & { member_id: string; incompatible_items?: IncompatibleItem[] }>(
        `/api/group/${code}/join`,
        {
          method: "POST",
          body: JSON.stringify({ name: name.trim(), diet, allergens }),
        }
      );
      setMemberId(res.member_id);
      setIncompatible(res.incompatible_items || []);
      setGroup(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to join group");
    } finally {
      setBusy(false);
    }
  }

  async function addItem(dishId: string) {
    setBusy(true);
    setError("");
    try {
      const updated = await api<GroupState>(`/api/group/${code}/items`, {
        method: "POST",
        body: JSON.stringify({ member_id: memberId, dish_id: dishId, quantity: 1 }),
      });
      setGroup(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cannot add dish");
      api<GroupState>(`/api/group/${code}`).then(setGroup).catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  if (!group && error) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-stone-50">
        <div className="max-w-md w-full bg-white rounded-2xl border border-stone-200 p-6 text-center space-y-3">
          <div className="text-lg font-bold text-stone-900">Group Order Unavailable</div>
          <p className="text-sm text-red-700">{error}</p>
          <a href="/" className="inline-block text-sm font-semibold text-orange-600 hover:underline">
            Go to Twiggy Genie
          </a>
        </div>
      </div>
    );
  }

  if (!group) {
    return <div className="min-h-screen flex items-center justify-center text-sm text-stone-500">Loading group order...</div>;
  }

  return (
    <div className="min-h-screen bg-stone-50 p-4">
      <div className="max-w-3xl mx-auto space-y-4">
        <div className="bg-white rounded-2xl border border-stone-200 p-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-orange-600 uppercase">Group Order · {group.group_code}</div>
            <h1 className="text-xl font-bold text-stone-900">
              {group.host_name}&apos;s Order in {group.city}
            </h1>
            <p className="text-xs text-stone-500 mt-0.5">
              Safe filter active: <strong>{group.effective_diet}</strong>
              {group.effective_allergens.length > 0 ? ` · no ${group.effective_allergens.join(", ")}` : ""}
            </p>
          </div>
          <div className="text-right text-sm font-semibold text-stone-800">
            Cart Total: ₹{group.cart.total} ({group.cart.items.length} items)
          </div>
        </div>

        {error && (
          <div role="alert" className="bg-red-50 border border-red-200 text-red-800 text-xs px-4 py-2.5 rounded-xl">
            {error}
          </div>
        )}

        {incompatible.length > 0 && (
          <div role="alert" className="bg-amber-50 border border-amber-200 text-amber-900 text-xs px-4 py-2.5 rounded-xl">
            <strong>Heads up:</strong> Existing cart items conflict with the group&apos;s dietary rules (
            {incompatible.map((i) => `${i.name}: ${i.reason}`).join("; ")}). Ask the host to swap or clear them.
          </div>
        )}

        {!memberId ? (
          <form onSubmit={handleJoin} className="bg-white rounded-2xl border border-stone-200 p-5 space-y-3">
            <h2 className="font-semibold text-stone-900">Join with your dietary preferences</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                required
                placeholder="Your name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="px-3 py-2 rounded-lg border border-stone-300 text-sm"
              />
              <select
                value={diet}
                onChange={(e) => setDiet(e.target.value as (typeof DIETS)[number])}
                className="px-3 py-2 rounded-lg border border-stone-300 text-sm bg-white"
              >
                {DIETS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ALLERGENS.map((a) => (
                <button
                  type="button"
                  key={a}
                  onClick={() =>
                    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]))
                  }
                  className={`px-2.5 py-1 rounded-full text-xs border cursor-pointer ${
                    allergens.includes(a)
                      ? "bg-red-100 border-red-300 text-red-800 font-medium"
                      : "bg-stone-50 border-stone-200 text-stone-600"
                  }`}
                >
                  {allergens.includes(a) ? `No ${a}` : a}
                </button>
              ))}
            </div>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
            >
              Join Group Cart
            </button>
          </form>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2 bg-white rounded-2xl border border-stone-200 p-4 space-y-3">
              <h2 className="font-semibold text-stone-900">Safe Dishes for Everyone</h2>
              <div className="divide-y divide-stone-100">
                {group.dishes.map((d) => (
                  <div key={d.id} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                    <div>
                      <div className="font-medium text-stone-900">{d.name}</div>
                      <div className="text-xs text-stone-500">
                        {d.restaurant_name || d.restaurant_id} · ₹{d.price} · spice {d.spice_level}/5 · ~{d.eta_minutes}m
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void addItem(d.id)}
                      className="px-3 py-1.5 rounded-lg bg-stone-900 hover:bg-stone-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      + Add
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-stone-200 p-4 space-y-2 h-fit">
              <h2 className="font-semibold text-stone-900">Shared Cart</h2>
              {group.cart.items.length === 0 ? (
                <p className="text-xs text-stone-500">No items added yet.</p>
              ) : (
                group.cart.items.map((item) => (
                  <div key={item.dish_id} className="text-xs flex justify-between gap-2 py-1 border-b border-stone-100">
                    <span>
                      {item.quantity}x {item.name}
                      {item.added_by ? <em className="text-stone-400"> (by {item.added_by})</em> : null}
                    </span>
                    <span className="font-semibold">₹{item.line_total}</span>
                  </div>
                ))
              )}
              <div className="pt-2 text-xs text-stone-500">
                Only {group.host_name} (the host) can confirm and place the order.
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
