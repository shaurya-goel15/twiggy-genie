import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  ApiError,
  CartData,
  clearToken,
  getInitialTheme,
  getToken,
  OrderData,
  OrderPreviewData,
  setAppTheme,
  streamSse,
  ThemeMode,
  TimeRecommendations,
  ToolTrace,
  UserProfile,
  UsualOrder,
} from "./api";
import { AuthView } from "./components/AuthView";
import { CartOrderDrawer } from "./components/CartOrderDrawer";
import { ChatMessage, ChatPanel } from "./components/ChatPanel";
import { JoinGroupView } from "./components/JoinGroupView";
import { ProfileBar } from "./components/ProfileBar";

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const toggleTheme = () => setTheme((prev) => setAppTheme(prev === "dark" ? "light" : "dark"));

  const joinMatch = window.location.pathname.match(/^\/join\/([A-Za-z0-9]+)$/i);
  if (joinMatch) {
    return <JoinGroupView code={joinMatch[1].toUpperCase()} theme={theme} onToggleTheme={toggleTheme} />;
  }
  return <GenieApp theme={theme} onToggleTheme={toggleTheme} />;
}

function GenieApp({ theme, onToggleTheme }: { theme: ThemeMode; onToggleTheme: () => void }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [cart, setCart] = useState<CartData | null>(null);
  const [orders, setOrders] = useState<OrderData[]>([]);
  const [usuals, setUsuals] = useState<UsualOrder[]>([]);
  const [timeRecs, setTimeRecs] = useState<TimeRecommendations | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [pendingPreview, setPendingPreview] = useState<OrderPreviewData | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [mobileTab, setMobileTab] = useState<"chat" | "cart">("chat");
  const [actionError, setActionError] = useState("");
  const [lastFailedPrompt, setLastFailedPrompt] = useState("");
  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = messages;
  const chatAbortRef = useRef<AbortController | null>(null);

  const userId = user?.id ?? null;

  const refreshWorkspace = useCallback(async () => {
    const [c, o, p] = await Promise.all([
      api<CartData>("/api/cart"),
      api<{ orders: OrderData[] }>("/api/orders"),
      api<{ usuals: UsualOrder[]; time_recommendations?: TimeRecommendations }>("/api/preferences"),
    ]);
    setCart(c);
    setOrders(o.orders);
    setUsuals(p.usuals);
    if (p.time_recommendations) setTimeRecs(p.time_recommendations);
    if (!c.active_preview) {
      setPendingPreview(null);
    } else {
      setPendingPreview({
        ...c,
        confirmation_id: c.active_preview.confirmation_id,
        high_value_ack_required: c.active_preview.high_value_ack_required,
      });
    }
  }, []);

  async function runAction(fallback: string, fn: () => Promise<void>) {
    setActionError("");
    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : fallback);
    }
  }

  useEffect(() => {
    if (!getToken()) {
      setBooting(false);
      return;
    }
    api<UserProfile>("/api/profile")
      .then(async (u) => {
        setUser(u);
        try {
          await refreshWorkspace();
        } catch (err) {
          setActionError(err instanceof Error ? err.message : "Failed to load workspace");
        }
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          clearToken();
          setUser(null);
        } else {
          setActionError(err instanceof Error ? err.message : "Unable to reach server");
        }
      })
      .finally(() => setBooting(false));
  }, [refreshWorkspace]);

  useEffect(() => () => chatAbortRef.current?.abort(), []);

  useEffect(() => {
    if (!userId) return;
    const ctrl = new AbortController();
    let active = true;

    async function listen() {
      while (active && !ctrl.signal.aborted) {
        try {
          await streamSse(
            "/api/events",
            { method: "GET" },
            (evt) => {
              if (evt.type === "connected") {
                setSseConnected(true);
              } else if (evt.type === "cart_updated" && evt.cart) {
                setCart(evt.cart as CartData);
                setPendingPreview(null);
              } else if (evt.type === "order_created" && evt.order) {
                const ord = evt.order as OrderData;
                setOrders((prev) => [ord, ...prev.filter((x) => x.id !== ord.id)]);
                setPendingPreview(null);
                void refreshWorkspace();
              } else if (evt.type === "order_status" && evt.order_id && evt.status) {
                const oid = String(evt.order_id);
                const st = evt.status as OrderData["status"];
                setOrders((prev) => prev.map((o) => (o.id === oid ? { ...o, status: st } : o)));
                setMessages((prev) => [
                  ...prev,
                  {
                    id: `st_${Date.now()}_${Math.random()}`,
                    role: "status",
                    content: `Order #${oid.slice(0, 8).toUpperCase()}: ${st.replaceAll("_", " ").toLowerCase()}`,
                  },
                ]);
              }
            },
            ctrl.signal
          );
        } catch {
          setSseConnected(false);
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    }

    void listen();
    return () => {
      active = false;
      ctrl.abort();
      setSseConnected(false);
    };
  }, [userId, refreshWorkspace]);

  function handleLogout() {
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    clearToken();
    setUser(null);
    setCart(null);
    setOrders([]);
    setUsuals([]);
    setMessages([]);
    setPendingPreview(null);
    setStreaming(false);
    setActionError("");
  }

  function handleStopStream() {
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    setStreaming(false);
  }

  async function handleConfirmOrder() {
    if (!pendingPreview || confirmBusy) return;
    setConfirmBusy(true);
    await runAction("Failed to place order", async () => {
      const ord = await api<OrderData>("/api/orders", {
        method: "POST",
        body: JSON.stringify({
          confirmation_id: pendingPreview.confirmation_id,
          high_value_confirmed: pendingPreview.high_value_ack_required,
        }),
      });
      setPendingPreview(null);
      setMessages((prev) => [
        ...prev,
        {
          id: `ord_${Date.now()}`,
          role: "status",
          content: `Order #${ord.id.slice(0, 8).toUpperCase()} placed at ${ord.restaurant_name} · ₹${ord.total} · ~${ord.eta_minutes} min`,
        },
      ]);
      await refreshWorkspace();
    });
    setConfirmBusy(false);
  }

  async function handleSend(text: string) {
    if (streaming) return;
    chatAbortRef.current?.abort();
    const ctrl = new AbortController();
    chatAbortRef.current = ctrl;

    const userMsg: ChatMessage = { id: `u_${Date.now()}`, role: "user", content: text };
    const assistantId = `a_${Date.now() + 1}`;
    const history = [...messagesRef.current, userMsg]
      .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim().length > 0)
      .slice(-20)
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

    setMessages((prev) => [...prev, userMsg, { id: assistantId, role: "assistant", content: "", tools: [] }]);
    setStreaming(true);
    setLastFailedPrompt("");

    try {
      await streamSse(
        "/api/chat",
        { method: "POST", body: JSON.stringify({ messages: history }) },
        (evt) => {
          if (evt.type === "tool_call") {
            const trace: ToolTrace = {
              id: String(evt.id),
              name: String(evt.name),
              args: (evt.args as Record<string, unknown>) || {},
            };
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, tools: [...(m.tools || []), trace] } : m))
            );
          } else if (evt.type === "tool_result") {
            const tid = String(evt.id);
            const ok = Boolean(evt.ok);
            const res = evt.result as Record<string, unknown> | undefined;
            if (evt.name === "preview_order" && ok && res) {
              setPendingPreview(res as unknown as OrderPreviewData);
            } else if (evt.name === "place_order" && ok) {
              setPendingPreview(null);
            }
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      tools: (m.tools || []).map((t) =>
                        t.id === tid ? { ...t, ok, result: res } : t
                      ),
                    }
                  : m
              )
            );
          } else if (evt.type === "token") {
            const chunk = String(evt.text || "");
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + chunk } : m))
            );
          } else if (evt.type === "done") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, provider: String(evt.provider || "") } : m
              )
            );
          } else if (evt.type === "error") {
            setLastFailedPrompt(text);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, content: String(evt.message || "Error") } : m
              )
            );
          }
        },
        ctrl.signal
      );
      await refreshWorkspace();
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === "AbortError";
      if (!isAbort) setLastFailedPrompt(text);
      const msg = isAbort
        ? "Stopped."
        : err instanceof Error
        ? err.message
        : "Failed to reach Genie";
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId && (!m.content || msg !== "Stopped.") ? { ...m, content: msg } : m))
      );
    } finally {
      if (chatAbortRef.current === ctrl) chatAbortRef.current = null;
      setStreaming(false);
    }
  }

  if (booting) {
    return (
      <main className="min-h-dvh flex items-center justify-center text-sm text-ink-muted bg-canvas">
        Loading Twiggy Genie…
      </main>
    );
  }

  if (!user && getToken() && actionError) {
    return (
      <main className="min-h-dvh flex items-center justify-center p-6 bg-canvas text-ink">
        <div className="max-w-md w-full bg-surface rounded-2xl border border-hairline p-6 text-center space-y-4">
          <h1 className="text-base font-medium text-ink">Couldn&apos;t reconnect to Twiggy Genie</h1>
          <p className="text-xs text-red-600 dark:text-red-400">{actionError}</p>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg text-xs font-medium cursor-pointer"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="h-9 px-4 rounded-lg border border-hairline hover:bg-subtle text-xs text-ink-2 cursor-pointer"
            >
              Sign out
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <AuthView
        theme={theme}
        onToggleTheme={onToggleTheme}
        onAuthenticated={(u) => {
          setUser(u);
          void refreshWorkspace();
        }}
      />
    );
  }

  const cartCount = (cart?.items || []).reduce((acc, i) => acc + i.quantity, 0);

  return (
    <div className="min-h-dvh lg:h-dvh flex flex-col bg-canvas text-ink">
      <ProfileBar
        user={user}
        theme={theme}
        sseConnected={sseConnected}
        onToggleTheme={onToggleTheme}
        onUpdate={(patch) =>
          runAction("Failed to update profile", async () => {
            const updated = await api<UserProfile>("/api/profile", {
              method: "PATCH",
              body: JSON.stringify(patch),
            });
            setUser(updated);
            setPendingPreview(null);
            await refreshWorkspace();
          })
        }
        onLogout={handleLogout}
      />

      {actionError && (
        <div
          role="alert"
          className="bg-red-500/10 border-b border-red-500/30 px-6 py-2 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3"
        >
          <span>{actionError}</span>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() =>
                void runAction("Failed to refresh workspace", () => refreshWorkspace())
              }
              className="font-medium underline cursor-pointer"
            >
              Retry
            </button>
            <button type="button" onClick={() => setActionError("")} className="font-medium underline cursor-pointer">
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="lg:hidden px-4 pt-3">
        <div role="tablist" aria-label="Workspace view" className="grid grid-cols-2 p-1 rounded-lg bg-subtle border border-hairline">
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === "chat"}
            onClick={() => setMobileTab("chat")}
            className={`min-h-10 rounded-md text-sm font-medium transition-colors cursor-pointer ${
              mobileTab === "chat" ? "bg-surface text-ink" : "text-ink-2"
            }`}
          >
            Chat
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === "cart"}
            onClick={() => setMobileTab("cart")}
            className={`min-h-10 rounded-md text-sm font-medium transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 ${
              mobileTab === "cart" ? "bg-surface text-ink" : "text-ink-2"
            }`}
          >
            <span>Cart & Orders</span>
            {cartCount > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-accent text-accent-fg font-mono text-[11px] tabular-nums">
                {cartCount}
              </span>
            )}
          </button>
        </div>
      </div>

      <main className="flex-1 lg:min-h-0 max-w-[1440px] w-full mx-auto p-4 lg:p-5 grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className={`${mobileTab === "chat" ? "block" : "hidden lg:block"} lg:col-span-2 lg:min-h-0 min-h-[70dvh]`}>
          <ChatPanel
            messages={messages}
            usuals={usuals}
            timeRecs={timeRecs}
            streaming={streaming}
            pendingPreview={pendingPreview}
            confirmBusy={confirmBusy}
            lastFailedPrompt={lastFailedPrompt}
            onSend={(t) => void handleSend(t)}
            onRetryFailed={() => {
              if (lastFailedPrompt) void handleSend(lastFailedPrompt);
            }}
            onStopStream={handleStopStream}
            onConfirmOrder={() => void handleConfirmOrder()}
          />
        </div>
        <div className={`${mobileTab === "cart" ? "block" : "hidden lg:block"} lg:min-h-0`}>
          <CartOrderDrawer
            cart={cart}
            orders={orders}
            onSetQty={(dishId, qty) =>
              runAction("Failed to update cart", async () => {
                setCart(
                  await api<CartData>(`/api/cart/items/${dishId}`, {
                    method: "PATCH",
                    body: JSON.stringify({ quantity: qty }),
                  })
                );
                setPendingPreview(null);
              })
            }
            onClearCart={() =>
              runAction("Failed to clear cart", async () => {
                setCart(await api<CartData>("/api/cart", { method: "DELETE" }));
                setPendingPreview(null);
              })
            }
            onStartGroup={() =>
              runAction("Failed to start group order", async () => {
                await api<{ group_code: string }>("/api/cart/group", { method: "POST" });
                await refreshWorkspace();
              })
            }
            onCancelOrder={(oid) =>
              runAction("Failed to cancel order", async () => {
                const ord = await api<OrderData>(`/api/orders/${oid}/cancel`, { method: "POST" });
                setOrders((prev) => prev.map((x) => (x.id === oid ? ord : x)));
              })
            }
          />
        </div>
      </main>
    </div>
  );
}
