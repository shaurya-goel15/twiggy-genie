import { CartData, OrderData } from "../api";

const ORDER_STEPS: OrderData["status"][] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

interface CartOrderDrawerProps {
  cart: CartData | null;
  orders: OrderData[];
  onSetQty: (dishId: string, qty: number) => Promise<void>;
  onClearCart: () => Promise<void>;
  onStartGroup: () => Promise<void>;
  onCancelOrder: (orderId: string) => Promise<void>;
}

export function CartOrderDrawer({
  cart,
  orders,
  onSetQty,
  onClearCart,
  onStartGroup,
  onCancelOrder,
}: CartOrderDrawerProps) {
  return (
    <aside className="flex flex-col gap-4 h-full overflow-y-auto">
      <div className="bg-white rounded-2xl border border-stone-200 shadow-sm p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-semibold text-stone-900">Live Cart</h2>
          <div className="flex items-center gap-2">
            {!cart?.group_code && (
              <button
                type="button"
                onClick={() => void onStartGroup()}
                className="text-xs px-2 py-1 rounded-lg bg-orange-50 border border-orange-200 text-orange-800 hover:bg-orange-100 font-medium cursor-pointer"
              >
                Share Group Link
              </button>
            )}
            {cart && cart.items.length > 0 && (
              <button
                type="button"
                onClick={() => void onClearCart()}
                className="text-xs text-red-600 hover:underline cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {cart?.group_code && (
          <div className="p-2.5 rounded-xl bg-orange-50 border border-orange-200 text-xs space-y-1">
            <div className="font-semibold text-orange-950">Group Link Active ({cart.group_code})</div>
            <div className="flex items-center gap-1.5">
              <input
                readOnly
                value={`${window.location.origin}/join/${cart.group_code}`}
                onClick={(e) => e.currentTarget.select()}
                className="flex-1 px-2 py-1 rounded bg-white border border-orange-200 text-[11px] font-mono"
              />
              <button
                type="button"
                onClick={() =>
                  void navigator.clipboard?.writeText(`${window.location.origin}/join/${cart.group_code}`)
                }
                className="px-2 py-1 rounded bg-orange-600 text-white font-semibold cursor-pointer"
              >
                Copy
              </button>
            </div>
            {cart.group_members && cart.group_members.length > 0 && (
              <div className="text-[11px] text-orange-900">
                Joined: {cart.group_members.map((m) => `${m.name} (${m.diet})`).join(", ")}
              </div>
            )}
          </div>
        )}

        {!cart || cart.items.length === 0 ? (
          <p className="text-xs text-stone-500">Your cart is empty.</p>
        ) : (
          <>
            {cart.restaurant && (
              <div className="text-xs text-stone-600 font-medium">
                {cart.restaurant.name} · {cart.restaurant.cuisine}
                {cart.eta_minutes ? ` · ~${cart.eta_minutes} mins` : ""}
              </div>
            )}
            <div className="divide-y divide-stone-100">
              {cart.items.map((item) => (
                <div key={item.dish_id} className="py-2 flex items-center justify-between gap-2 text-sm">
                  <div>
                    <div className="font-medium text-stone-800">
                      {item.name}
                      {item.added_by ? (
                        <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-orange-100 text-orange-800">
                          by {item.added_by}
                        </span>
                      ) : null}
                    </div>
                    <div className="text-xs text-stone-500">
                      ₹{item.unit_price} · spice {item.spice_level}/5
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void onSetQty(item.dish_id, item.quantity - 1)}
                      className="w-6 h-6 rounded-md border border-stone-300 text-xs font-bold cursor-pointer"
                    >
                      -
                    </button>
                    <span className="w-5 text-center text-xs font-semibold">{item.quantity}</span>
                    <button
                      type="button"
                      onClick={() => void onSetQty(item.dish_id, item.quantity + 1)}
                      className="w-6 h-6 rounded-md border border-stone-300 text-xs font-bold cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-2 border-t border-stone-200 flex items-center justify-between text-sm font-semibold">
              <span>Total</span>
              <span>₹{cart.total}</span>
            </div>

            {cart.over_high_value_threshold && (
              <div className="text-xs bg-amber-50 border border-amber-200 text-amber-900 p-2 rounded-lg">
                High-value order (&gt;₹2,000): explicit re-confirmation required.
              </div>
            )}
            {!cart.over_high_value_threshold && cart.over_budget && (
              <div className="text-xs bg-stone-100 text-stone-700 p-2 rounded-lg">
                Exceeds your default ₹{cart.budget} budget.
              </div>
            )}
          </>
        )}
      </div>

      <div className="bg-white rounded-2xl border border-stone-200 shadow-sm p-4 space-y-3">
        <h2 className="font-semibold text-stone-900">Orders</h2>
        {orders.length === 0 ? (
          <p className="text-xs text-stone-500">No orders placed yet.</p>
        ) : (
          <div className="space-y-3">
            {orders.slice(0, 5).map((o) => {
              const stepIdx = ORDER_STEPS.indexOf(o.status);
              const cancellable = o.status === "PLACED" || o.status === "ACCEPTED";
              return (
                <div key={o.id} className="p-3 rounded-xl border border-stone-200 space-y-2 text-xs">
                  <div className="flex items-center justify-between font-semibold">
                    <span>{o.restaurant_name}</span>
                    <span>₹{o.total}</span>
                  </div>
                  <div className="text-stone-500">
                    {o.items.map((i) => `${i.quantity}x ${i.name}`).join(", ")}
                  </div>
                  {o.status === "CANCELLED" ? (
                    <div className="px-2 py-1 rounded bg-red-50 text-red-700 font-semibold">
                      CANCELLED
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px] font-semibold text-stone-600">
                        {ORDER_STEPS.map((st, idx) => (
                          <span key={st} className={idx <= stepIdx ? "text-emerald-700" : "text-stone-300"}>
                            {st.replaceAll("_", " ")}
                          </span>
                        ))}
                      </div>
                      <div className="h-1.5 bg-stone-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-emerald-500 transition-all duration-300"
                          style={{ width: `${((Math.max(stepIdx, 0) + 1) / ORDER_STEPS.length) * 100}%` }}
                        />
                      </div>
                    </div>
                  )}
                  {cancellable && (
                    <button
                      type="button"
                      onClick={() => void onCancelOrder(o.id)}
                      className="text-xs text-red-600 hover:underline cursor-pointer"
                    >
                      Cancel order
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
