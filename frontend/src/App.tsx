import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  CartData,
  clearToken,
  getToken,
  OrderData,
  streamSse,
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
  const joinMatch = window.location.pathname.match(/^\/join\/([A-Za-z0-9]+)$/i);
  if (joinMatch) {
    return <JoinGroupView code={joinMatch[1].toUpperCase()} />;
  }
  return <GenieApp />;
}

function GenieApp() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [cart, setCart] = useState<CartData | null>(null);
  const [orders, setOrders] = useState<OrderData[]>([]);
  const [usuals, setUsuals] = useState<UsualOrder[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [needsConfirm, setNeedsConfirm] = useState(false);
  const [highValueConfirm, setHighValueConfirm] = useState(false);
  const [actionError, setActionError] = useState("");
  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = messages;

  const userId = user?.id ?? null;

  const refreshWorkspace = useCallback(async () => {
    const [c, o, p] = await Promise.all([
      api<CartData>("/api/cart"),
      api<{ orders: OrderData[] }>("/api/orders"),
      api<{ usuals: UsualOrder[] }>("/api/preferences"),
    ]);
    setCart(c);
    setOrders(o.orders);
    setUsuals(p.usuals);
  }, []);

  useEffect(() => {
    if (!getToken()) {
      setBooting(false);
      return;
    }
    api<UserProfile>("/api/profile")
      .then((u) => {
        setUser(u);
        return refreshWorkspace();
      })
      .catch(() => clearToken())
      .finally(() => setBooting(false));
  }, [refreshWorkspace]);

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
                setNeedsConfirm(false);
                setHighValueConfirm(false);
              } else if (evt.type === "order_created" && evt.order) {
                const ord = evt.order as OrderData;
                setOrders((prev) => [ord, ...prev.filter((x) => x.id !== ord.id)]);
                setNeedsConfirm(false);
                setHighValueConfirm(false);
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
                    content: `Order ${oid.slice(0, 8)} update: ${st.replaceAll("_", " ")}`,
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

  async function handleUpdateProfile(patch: Partial<UserProfile>) {
    setActionError("");
    try {
      const updated = await api<UserProfile>("/api/profile", {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      setUser(updated);
      setNeedsConfirm(false);
      setHighValueConfirm(false);
      await refreshWorkspace();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to update profile");
    }
  }

  function handleLogout() {
    clearToken();
    setUser(null);
    setCart(null);
    setOrders([]);
    setUsuals([]);
    setMessages([]);
    setNeedsConfirm(false);
    setHighValueConfirm(false);
    setActionError("");
  }

  async function handleSend(text: string) {
    const userMsg: ChatMessage = { id: `u_${Date.now()}`, role: "user", content: text };
    const assistantId = `a_${Date.now() + 1}`;
    const history = [...messagesRef.current, userMsg]
      .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim().length > 0)
      .slice(-20)
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

    setMessages((prev) => [...prev, userMsg, { id: assistantId, role: "assistant", content: "", tools: [] }]);
    setStreaming(true);
    setNeedsConfirm(false);
    setHighValueConfirm(false);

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
              setNeedsConfirm(true);
              setHighValueConfirm(Boolean(res.high_value_ack_required));
            } else if (evt.name === "place_order" && ok) {
              setNeedsConfirm(false);
              setHighValueConfirm(false);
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
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, content: String(evt.message || "Error") } : m
              )
            );
          }
        }
      );
      await refreshWorkspace();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to reach Genie";
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, content: msg } : m))
      );
    } finally {
      setStreaming(false);
    }
  }

  if (booting) {
    return <div className="min-h-screen flex items-center justify-center text-sm text-stone-500">Loading...</div>;
  }

  if (!user) {
    return (
      <AuthView
        onAuthenticated={(u) => {
          setUser(u);
          void refreshWorkspace();
        }}
      />
    );
  }

  return (
    <div className="h-screen flex flex-col bg-stone-50">
      <ProfileBar
        user={user}
        sseConnected={sseConnected}
        onUpdate={handleUpdateProfile}
        onLogout={handleLogout}
      />
      {actionError && (
        <div className="bg-red-50 border-b border-red-200 px-4 py-1.5 text-xs text-red-700 flex items-center justify-between">
          <span>{actionError}</span>
          <button type="button" onClick={() => setActionError("")} className="font-semibold underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}
      <main className="flex-1 min-h-0 max-w-7xl w-full mx-auto p-4 grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 min-h-0">
          <ChatPanel
            messages={messages}
            usuals={usuals}
            streaming={streaming}
            needsConfirmation={needsConfirm}
            highValueConfirm={highValueConfirm}
            onSend={(t) => void handleSend(t)}
          />
        </div>
        <div className="min-h-0">
          <CartOrderDrawer
            cart={cart}
            orders={orders}
            onSetQty={async (dishId, qty) => {
              setActionError("");
              try {
                const updated = await api<CartData>(`/api/cart/items/${dishId}`, {
                  method: "PATCH",
                  body: JSON.stringify({ quantity: qty }),
                });
                setCart(updated);
                setNeedsConfirm(false);
                setHighValueConfirm(false);
              } catch (err) {
                setActionError(err instanceof Error ? err.message : "Failed to update cart");
              }
            }}
            onClearCart={async () => {
              setActionError("");
              try {
                setCart(await api<CartData>("/api/cart", { method: "DELETE" }));
                setNeedsConfirm(false);
                setHighValueConfirm(false);
              } catch (err) {
                setActionError(err instanceof Error ? err.message : "Failed to clear cart");
              }
            }}
            onStartGroup={async () => {
              setActionError("");
              try {
                await api<{ group_code: string }>("/api/cart/group", { method: "POST" });
                await refreshWorkspace();
              } catch (err) {
                setActionError(err instanceof Error ? err.message : "Failed to start group order");
              }
            }}
            onCancelOrder={async (oid) => {
              setActionError("");
              try {
                const ord = await api<OrderData>(`/api/orders/${oid}/cancel`, { method: "POST" });
                setOrders((prev) => prev.map((x) => (x.id === oid ? ord : x)));
              } catch (err) {
                setActionError(err instanceof Error ? err.message : "Failed to cancel order");
              }
            }}
          />
        </div>
      </main>
    </div>
  );
}
