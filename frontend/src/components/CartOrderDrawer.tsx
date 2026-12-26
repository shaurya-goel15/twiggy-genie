import { useRef, useState } from "react";
import { CartData, DIET_LABELS, DIETS, labelAllergen, OrderData } from "../api";
import { DietarySeal, IconCheck, IconCopy, IconMinus, IconPlus, IconShare } from "./Icons";

const ORDER_STEPS: OrderData["status"][] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

const STATUS_LABELS: Record<OrderData["status"], string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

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
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [showAllOrders, setShowAllOrders] = useState(false);
  const shareInputRef = useRef<HTMLInputElement | null>(null);

  function copyLink(code: string) {
    const url = `${window.location.origin}/join/${code}`;
    if (!navigator.clipboard?.writeText) {
      shareInputRef.current?.select();
      setCopyState("failed");
      return;
    }
    navigator.clipboard
      .writeText(url)
      .then(() => {
        setCopyState("copied");
        setTimeout(() => setCopyState("idle"), 1800);
      })
      .catch(() => {
        shareInputRef.current?.select();
        setCopyState("failed");
      });
  }

  const visibleOrders = showAllOrders ? orders : orders.slice(0, 5);

  return (
    <aside aria-label="Cart and orders" className="flex flex-col gap-4 h-full overflow-y-auto">
      <div className="bg-surface rounded-2xl border border-hairline p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-ink">Cart</h2>
          <div className="flex items-center gap-2">
            {!cart?.group_code && (
              <button
                type="button"
                onClick={() => void onStartGroup()}
                className="min-h-9 sm:min-h-7 px-2.5 rounded-md border border-hairline bg-surface hover:bg-subtle text-xs text-ink-2 hover:text-ink inline-flex items-center gap-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <IconShare className="text-ink-muted" />
                <span>Group link</span>
              </button>
            )}
            {cart && cart.items.length > 0 && (
              <button
                type="button"
                onClick={() => void onClearCart()}
                className="min-h-9 sm:min-h-7 px-2 text-xs text-ink-muted hover:text-red-600 transition-colors cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {cart?.group_code && (
          <div className="p-3 rounded-lg bg-subtle border border-hairline text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-medium text-ink">Group link active</span>
              <span className="font-mono text-ink-muted">{cart.group_code}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <label htmlFor="group-share-url" className="sr-only">
                Group order share link
              </label>
              <input
                id="group-share-url"
                ref={shareInputRef}
                readOnly
                value={`${window.location.origin}/join/${cart.group_code}`}
                onClick={(e) => e.currentTarget.select()}
                className="flex-1 min-w-0 h-9 sm:h-8 px-2.5 rounded-md bg-surface border border-hairline text-[11px] font-mono text-ink-2 focus:outline-none focus:ring-2 focus:ring-accent/25"
              />
              <button
                type="button"
                aria-label="Copy group link"
                onClick={() => copyLink(cart.group_code!)}
                className="w-9 h-9 sm:w-8 sm:h-8 rounded-md bg-ink hover:opacity-90 text-surface inline-flex items-center justify-center transition-opacity cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {copyState === "copied" ? <IconCheck /> : <IconCopy />}
              </button>
            </div>
            <span className="sr-only" aria-live="polite">
              {copyState === "copied" ? "Group link copied to clipboard" : ""}
            </span>
            {copyState === "failed" && (
              <div className="text-[11px] text-ink-muted">Press Ctrl+C to copy the selected link</div>
            )}
            {cart.group_members && cart.group_members.length > 0 && (
              <div className="text-[11px] text-ink-muted">
                Joined:{" "}
                {cart.group_members
                  .map((m) => `${m.name} (${DIET_LABELS[m.diet as (typeof DIETS)[number]] || m.diet})`)
                  .join(", ")}
              </div>
            )}
          </div>
        )}

        {!cart || cart.items.length === 0 ? (
          <p className="text-xs text-ink-muted py-2">
            Ask Genie for a dish or cuisine to start your cart.
          </p>
        ) : (
          <div className="space-y-3">
            {cart.restaurant && (
              <div className="flex items-center justify-between text-xs text-ink-2 pb-2 border-b border-hairline">
                <span className="font-medium text-ink">{cart.restaurant.name}</span>
                <span className="font-mono text-ink-muted tabular-nums">
                  {cart.eta_minutes ? `~${cart.eta_minutes} min` : cart.restaurant.cuisine}
                </span>
              </div>
            )}

            <div className="divide-y divide-hairline">
              {cart.items.map((item) => (
                <div key={item.dish_id} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <DietarySeal vegType={item.veg_type} jainFriendly={item.jain_friendly} />
                      <span className="text-ink truncate">{item.name}</span>
                    </div>
                    <div className="text-xs text-ink-muted font-mono tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>₹{item.unit_price}</span>
                      <span>spice {item.spice_level}/5</span>
                      <span className="font-sans">
                        {item.allergens.length > 0
                          ? `contains ${item.allergens.map(labelAllergen).join(", ")}`
                          : "allergen-free"}
                      </span>
                      {item.added_by && <span className="font-sans">· by {item.added_by}</span>}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      aria-label={`Decrease ${item.name}`}
                      onClick={() => void onSetQty(item.dish_id, item.quantity - 1)}
                      className="w-10 h-10 sm:w-8 sm:h-8 rounded-md border border-hairline hover:bg-subtle text-ink-2 inline-flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <IconMinus />
                    </button>
                    <span className="w-5 text-center text-xs font-mono font-medium tabular-nums text-ink">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      aria-label={`Increase ${item.name}`}
                      onClick={() => void onSetQty(item.dish_id, item.quantity + 1)}
                      className="w-10 h-10 sm:w-8 sm:h-8 rounded-md border border-hairline hover:bg-subtle text-ink-2 inline-flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <IconPlus />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-3 border-t border-dashed border-line-strong space-y-1">
              <div className="flex items-center justify-between text-sm">
                <span className="text-ink-2">Total</span>
                <span className="font-mono font-medium text-ink tabular-nums">₹{cart.total}</span>
              </div>
              <div className="text-xs text-ink-muted truncate">Delivering to {cart.address}</div>
            </div>

            {cart.over_high_value_threshold && (
              <div className="text-xs bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 px-3 py-2 rounded-lg">
                Exceeds ₹2,000. Explicit confirmation required.
              </div>
            )}
            {!cart.over_high_value_threshold && cart.over_budget && (
              <div className="text-xs bg-subtle text-ink-2 px-3 py-2 rounded-lg tabular-nums">
                Above your default ₹{cart.budget} budget.
              </div>
            )}
          </div>
        )}
      </div>

      <div className="bg-surface rounded-2xl border border-hairline p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-ink">Orders</h2>
          {orders.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAllOrders((s) => !s)}
              className="text-xs text-ink-muted hover:text-ink transition-colors cursor-pointer"
            >
              {showAllOrders ? "Show recent" : `Show all (${orders.length})`}
            </button>
          )}
        </div>

        {orders.length === 0 ? (
          <p className="text-xs text-ink-muted">No orders placed yet.</p>
        ) : (
          <div className="divide-y divide-hairline">
            {visibleOrders.map((o) => {
              const stepIdx = ORDER_STEPS.indexOf(o.status);
              const cancellable = o.status === "PLACED" || o.status === "ACCEPTED";
              const progress =
                o.status === "CANCELLED"
                  ? 0
                  : (Math.max(stepIdx, 0) + 1) / ORDER_STEPS.length;
              return (
                <div key={o.id} className="py-3 first:pt-1 last:pb-1 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink truncate">{o.restaurant_name}</span>
                    <span className="font-mono font-medium text-ink tabular-nums shrink-0">
                      ₹{o.total}
                    </span>
                  </div>
                  <div className="text-ink-2 truncate">
                    {o.items.map((i) => `${i.quantity}x ${i.name}`).join(", ")}
                  </div>
                  <div className="text-[11px] text-ink-muted flex items-center justify-between gap-2">
                    <span className="truncate">{o.address}</span>
                    <span className="font-mono tabular-nums shrink-0">
                      Order #{o.confirmation_id.slice(0, 8).toUpperCase()} · ~{o.eta_minutes} min
                    </span>
                  </div>

                  {o.status === "CANCELLED" ? (
                    <div className="text-xs text-red-600 dark:text-red-400 font-medium">Cancelled</div>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-ink font-medium">
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              o.status === "DELIVERED" ? "bg-emerald-600" : "bg-accent"
                            }`}
                            aria-hidden="true"
                          />
                          {STATUS_LABELS[o.status]}
                        </span>
                        <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                          {Math.max(stepIdx, 0) + 1}/{ORDER_STEPS.length}
                        </span>
                      </div>
                      <div className="h-1 bg-subtle rounded-full overflow-hidden">
                        <div
                          className={`h-full origin-left transition-transform duration-300 ${
                            o.status === "DELIVERED" ? "bg-emerald-600" : "bg-accent"
                          }`}
                          style={{ transform: `scaleX(${progress})` }}
                        />
                      </div>
                    </div>
                  )}

                  {cancellable && (
                    <button
                      type="button"
                      onClick={() => void onCancelOrder(o.id)}
                      className="min-h-8 text-xs text-ink-muted hover:text-red-600 transition-colors cursor-pointer"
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
