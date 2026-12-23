import { FormEvent, useState } from "react";
import { ToolTrace, UsualOrder } from "../api";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "status";
  content: string;
  tools?: ToolTrace[];
  provider?: string;
}

const STARTER_PROMPTS = [
  "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian",
  "Make it two",
  "Swap it for something less spicy",
  "Order 10 paneer biryanis for the office",
];

interface ChatPanelProps {
  messages: ChatMessage[];
  usuals: UsualOrder[];
  streaming: boolean;
  needsConfirmation: boolean;
  highValueConfirm: boolean;
  onSend: (text: string) => void;
}

export function ChatPanel({
  messages,
  usuals,
  streaming,
  needsConfirmation,
  highValueConfirm,
  onSend,
}: ChatPanelProps) {
  const [input, setInput] = useState("");
  const [expandedTool, setExpandedTool] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || streaming) return;
    setInput("");
    onSend(trimmed);
  }

  return (
    <section className="flex flex-col h-full bg-white rounded-2xl border border-stone-200 shadow-sm overflow-hidden">
      {usuals.length > 0 && (
        <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-amber-900">Your usual:</span>
          {usuals.map((u) => (
            <button
              key={u.label}
              type="button"
              disabled={streaming}
              onClick={() =>
                onSend(
                  `Order my usual from ${u.restaurant_name}: ${u.items
                    .map((i) => `${i.quantity}x ${i.name}`)
                    .join(", ")}`
                )
              }
              className="px-2.5 py-1 rounded-full bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
            >
              {u.label}
            </button>
          ))}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.length === 0 && (
          <div className="py-8 text-center space-y-4">
            <div className="text-lg font-semibold text-stone-800">
              Ask Genie to search menus, swap dishes, or place a safe order
            </div>
            <div className="flex flex-wrap justify-center gap-2 max-w-xl mx-auto">
              {STARTER_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={streaming}
                  onClick={() => onSend(p)}
                  className="text-xs px-3 py-1.5 rounded-full border border-stone-200 bg-stone-50 hover:bg-orange-50 hover:border-orange-200 text-stone-700 cursor-pointer"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) => {
          if (m.role === "status") {
            return (
              <div
                key={m.id}
                className="mx-auto max-w-md text-center text-xs px-3 py-1.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 font-medium"
              >
                {m.content}
              </div>
            );
          }
          const isUser = m.role === "user";
          return (
            <div key={m.id} className={`flex flex-col ${isUser ? "items-end" : "items-start"} gap-1.5`}>
              {m.tools && m.tools.length > 0 && (
                <div className="flex flex-wrap gap-1.5 max-w-[90%]">
                  {m.tools.map((t) => {
                    const isOpen = expandedTool === t.id;
                    const badgeColor =
                      t.ok === undefined
                        ? "bg-amber-50 border-amber-200 text-amber-800"
                        : t.ok
                        ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                        : "bg-red-50 border-red-200 text-red-800";
                    return (
                      <div key={t.id} className="text-xs">
                        <button
                          type="button"
                          onClick={() => setExpandedTool(isOpen ? null : t.id)}
                          className={`px-2 py-0.5 rounded-md border font-mono cursor-pointer ${badgeColor}`}
                        >
                          {t.name} · {t.ok === undefined ? "running" : t.ok ? "ok" : "blocked"}
                        </button>
                        {isOpen && (
                          <pre className="mt-1 p-2 rounded-lg bg-stone-900 text-stone-100 text-[11px] overflow-x-auto max-w-md">
                            {JSON.stringify({ args: t.args, result: t.result }, null, 2)}
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div
                className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap ${
                  isUser ? "bg-orange-600 text-white" : "bg-stone-100 text-stone-900"
                }`}
              >
                {m.content || (streaming ? "Thinking..." : "")}
              </div>
              {m.provider && (
                <span className="text-[10px] text-stone-400 px-1">via {m.provider}</span>
              )}
            </div>
          );
        })}
      </div>

      {needsConfirmation && !streaming && (
        <div className="px-4 py-2 bg-orange-50 border-t border-orange-200 flex items-center justify-between gap-2">
          <span className="text-xs text-orange-950 font-medium">
            {highValueConfirm
              ? "Order exceeds ₹2,000. Explicit confirmation required."
              : "Preview ready. Confirm to place your order."}
          </span>
          <button
            type="button"
            onClick={() =>
              onSend(
                highValueConfirm
                  ? "Yes, I confirm this order above ₹2000. Place it now."
                  : "Yes, place the order."
              )
            }
            className="px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold cursor-pointer"
          >
            Confirm & Place Order
          </button>
        </div>
      )}

      <form onSubmit={submit} className="p-3 border-t border-stone-200 flex gap-2 bg-white">
        <input
          type="text"
          value={input}
          disabled={streaming}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask Genie... e.g. 'spicy veg under ₹300 in 30 mins'"
          className="flex-1 px-3 py-2 rounded-xl border border-stone-300 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 disabled:bg-stone-50"
        />
        <button
          type="submit"
          disabled={streaming || !input.trim()}
          className="px-4 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-sm font-semibold cursor-pointer disabled:opacity-40"
        >
          {streaming ? "..." : "Send"}
        </button>
      </form>
    </section>
  );
}
