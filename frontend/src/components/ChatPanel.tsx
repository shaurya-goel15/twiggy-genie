import { FormEvent, useEffect, useRef, useState } from "react";
import { OrderPreviewData, TimeRecommendations, ToolTrace, UsualOrder } from "../api";
import { useVoice } from "../hooks/useVoice";
import { IconMic, IconSend, IconStop, IconVolume, IconVolumeOff } from "./Icons";
import { MarkdownText } from "./MarkdownText";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "status";
  content: string;
  tools?: ToolTrace[];
  provider?: string;
}

const STARTER_PROMPTS = [
  "Spicy veg under ₹300 in 30 mins, no peanut",
  "Kuch teekha veg 300 ke andar bina moongfali",
  "Make it two",
  "Swap for something less spicy",
  "10 paneer biryanis for the office",
];

const TOOL_LABELS: Record<string, { running: string; ok: string; blocked: string }> = {
  search_restaurants: { running: "Searching restaurants…", ok: "Found restaurants", blocked: "Search blocked" },
  get_menu: { running: "Checking menu…", ok: "Checked menu", blocked: "Menu unavailable" },
  add_to_cart: { running: "Adding to cart…", ok: "Added to cart", blocked: "Could not add" },
  view_cart: { running: "Checking cart…", ok: "Checked cart", blocked: "Cart check failed" },
  preview_order: { running: "Preparing order summary…", ok: "Summary ready", blocked: "Summary blocked" },
  place_order: { running: "Placing order…", ok: "Order placed", blocked: "Order blocked" },
  track_order: { running: "Checking order status…", ok: "Status updated", blocked: "Order not found" },
  cancel_order: { running: "Cancelling order…", ok: "Order cancelled", blocked: "Could not cancel" },
};

function summarizeTool(t: ToolTrace): string {
  if (t.ok === undefined) return "Working…";
  const r = (t.result || {}) as Record<string, unknown>;
  if (!t.ok) return String(r.message || "Blocked by your dietary or budget rules.");
  if (t.name === "search_restaurants") {
    const q = t.args.query ? ` for "${String(t.args.query)}"` : "";
    const floor = r.cheapest_safe_price ? ` · From ₹${String(r.cheapest_safe_price)}` : "";
    return `Found ${Number(r.count || 0)} restaurant(s)${q}${floor}`;
  }
  if (t.name === "get_menu") {
    const rest = (r.restaurant || {}) as Record<string, unknown>;
    const dishes = (r.dishes || []) as unknown[];
    return `${String(rest.name || "Menu")} · ${dishes.length} safe dish(es) shown`;
  }
  if (t.name === "view_cart" || t.name === "add_to_cart" || t.name === "preview_order") {
    const items = (r.items || []) as unknown[];
    if (items.length === 0) return `Cart is empty · Budget ₹${String(r.budget ?? 500)}`;
    const rest = (r.restaurant || {}) as Record<string, unknown>;
    const eta = r.eta_minutes ? ` · ~${String(r.eta_minutes)} min` : "";
    return `${String(rest.name || "Cart")} · ${items.length} item(s) · ₹${String(r.total ?? 0)}${eta}`;
  }
  if (t.name === "place_order" || t.name === "track_order" || t.name === "cancel_order") {
    const oid = String(r.id || "").slice(0, 8).toUpperCase();
    return `Order${oid ? ` #${oid}` : ""} · ${String(r.status || "")} · ${String(r.restaurant_name || "")} · ₹${String(r.total ?? 0)}`;
  }
  return "Completed.";
}

interface ChatPanelProps {
  messages: ChatMessage[];
  usuals: UsualOrder[];
  timeRecs: TimeRecommendations | null;
  streaming: boolean;
  pendingPreview: OrderPreviewData | null;
  confirmBusy: boolean;
  lastFailedPrompt: string;
  onSend: (text: string) => void;
  onRetryFailed: () => void;
  onStopStream: () => void;
  onConfirmOrder: () => void;
}

export function ChatPanel({
  messages,
  usuals,
  timeRecs,
  streaming,
  pendingPreview,
  confirmBusy,
  lastFailedPrompt,
  onSend,
  onRetryFailed,
  onStopStream,
  onConfirmOrder,
}: ChatPanelProps) {
  const [input, setInput] = useState("");
  const [expandedTool, setExpandedTool] = useState<string | null>(null);
  const voice = useVoice();
  const { speak } = voice;
  const lastSpokenId = useRef<string>("");
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (streaming) return;
    const last = [...messages].reverse().find((m) => m.role === "assistant" && m.content.trim());
    if (last && last.id !== lastSpokenId.current) {
      lastSpokenId.current = last.id;
      speak(last.content);
    }
  }, [messages, streaming, speak]);

  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    endRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "end" });
  }, [messages, streaming]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || streaming) return;
    setInput("");
    onSend(trimmed);
  }

  return (
    <section
      aria-label="Conversation"
      className="flex flex-col h-full bg-surface rounded-2xl border border-hairline overflow-hidden"
    >
      {usuals.length > 0 && (
        <div className="px-5 py-2.5 bg-subtle/60 border-b border-hairline flex flex-wrap items-center gap-2 text-xs">
          <span className="font-medium text-ink-muted">Order again</span>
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
              className="min-h-9 sm:min-h-7 px-2.5 rounded-md bg-surface border border-hairline text-ink hover:bg-subtle transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {u.label}
            </button>
          ))}
        </div>
      )}

      <div
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-5"
      >
        {messages.length === 0 && (
          <div className="h-full flex flex-col items-center justify-center text-center py-8 space-y-5">
            <div className="space-y-1.5 max-w-md">
              <h2 className="text-lg font-medium tracking-[-0.01em] text-ink">
                What would you like to eat?
              </h2>
              <p className="text-sm text-ink-2">
                Search menus, adjust quantities, or order in English or Hinglish. Every dish is checked against your profile.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2 max-w-lg">
              {STARTER_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={streaming}
                  onClick={() => onSend(p)}
                  className="text-xs min-h-10 sm:min-h-8 px-3 rounded-lg border border-hairline bg-surface hover:bg-subtle text-ink-2 hover:text-ink transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {p}
                </button>
              ))}
            </div>
            {timeRecs && timeRecs.items.length > 0 && (
              <div className="space-y-1.5 max-w-lg">
                <div className="text-[11px] font-medium text-ink-muted">{timeRecs.label} (IST)</div>
                <div className="flex flex-wrap justify-center gap-1.5">
                  {timeRecs.items.map((item) => (
                    <button
                      key={item.dish_id}
                      type="button"
                      disabled={streaming}
                      onClick={() => onSend(`Order ${item.name} from ${item.restaurant_name}`)}
                      className="text-[11px] min-h-8 px-2.5 rounded-md border border-hairline bg-subtle/60 hover:bg-subtle text-ink-2 hover:text-ink transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {item.name} · ₹{item.price} · ~{item.eta_minutes}m
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {messages.map((m) => {
          if (m.role === "status") {
            return (
              <div key={m.id} className="flex items-center justify-center gap-2 text-xs text-ink-muted py-1">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" aria-hidden="true" />
                <span>{m.content}</span>
              </div>
            );
          }

          const isUser = m.role === "user";
          return (
            <div key={m.id} className={`flex flex-col ${isUser ? "items-end" : "items-start"} gap-1.5`}>
              {m.tools && m.tools.length > 0 && (
                <div className="flex flex-wrap gap-1.5 max-w-[92%]">
                  {m.tools.map((t) => {
                    const isOpen = expandedTool === t.id;
                    const dotColor =
                      t.ok === undefined
                        ? "bg-amber-500"
                        : t.ok
                        ? "bg-emerald-600"
                        : "bg-red-600";
                    const labels = TOOL_LABELS[t.name];
                    const badgeText =
                      t.ok === undefined
                        ? labels?.running || "Working…"
                        : t.ok
                        ? labels?.ok || "Done"
                        : labels?.blocked || "Blocked";
                    return (
                      <div key={t.id} className="text-xs">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() => setExpandedTool(isOpen ? null : t.id)}
                          className="min-h-7 px-2.5 rounded-md border border-hairline bg-subtle/70 hover:bg-subtle text-ink-2 text-[11px] inline-flex items-center gap-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} aria-hidden="true" />
                          <span>{badgeText}</span>
                        </button>
                        {isOpen && (
                          <div className="mt-1.5 px-3 py-2 rounded-lg bg-subtle border border-hairline text-xs text-ink-2 max-w-md">
                            {summarizeTool(t)}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div
                className={`max-w-[85%] rounded-xl px-4 py-2.5 text-sm leading-relaxed ${
                  isUser
                    ? "bg-ink text-surface whitespace-pre-wrap"
                    : "bg-subtle text-ink border border-hairline"
                }`}
              >
                {m.content ? (
                  isUser ? (
                    m.content
                  ) : (
                    <MarkdownText text={m.content} />
                  )
                ) : streaming ? (
                  <span className="text-ink-muted">Checking menus…</span>
                ) : null}
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
        {lastFailedPrompt && !streaming && (
          <div className="flex justify-start">
            <button
              type="button"
              onClick={onRetryFailed}
              className="text-xs px-3 py-1.5 rounded-lg border border-hairline bg-surface hover:bg-subtle text-ink-2 hover:text-ink transition-colors cursor-pointer"
            >
              Retry last message
            </button>
          </div>
        )}
      </div>

      {pendingPreview && !streaming && (
        <div className="px-4 sm:px-5 py-3 bg-subtle/70 border-t border-hairline flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-ink space-y-0.5 min-w-0">
            <div className="font-medium truncate">
              {pendingPreview.high_value_ack_required
                ? `High-value order (>₹2,000): ${pendingPreview.restaurant?.name || "Order"}`
                : `Ready: ${pendingPreview.restaurant?.name || "Order"}`}
            </div>
            <div className="text-ink-2 font-mono tabular-nums truncate">
              {pendingPreview.items.reduce((s, i) => s + i.quantity, 0)} items · ₹{pendingPreview.total}
              {pendingPreview.eta_minutes ? ` · ~${pendingPreview.eta_minutes} min` : ""} ·{" "}
              <span className="font-sans">{pendingPreview.address}</span>
            </div>
          </div>
          <button
            type="button"
            disabled={confirmBusy}
            onClick={onConfirmOrder}
            className="min-h-10 sm:min-h-8 px-3.5 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {confirmBusy
              ? "Placing…"
              : pendingPreview.high_value_ack_required
              ? "Confirm >₹2,000 order"
              : "Confirm order"}
          </button>
        </div>
      )}

      <form onSubmit={submit} className="p-3 border-t border-hairline flex items-center gap-1.5 sm:gap-2 bg-surface">
        <button
          type="button"
          onClick={() => voice.setLang(voice.lang === "en-IN" ? "hi-IN" : "en-IN")}
          title="Voice language (English India / Hindi)"
          className="h-10 sm:h-9 px-2.5 rounded-lg border border-hairline text-xs font-mono text-ink-2 hover:text-ink hover:bg-subtle transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {voice.lang === "en-IN" ? "EN" : "HI"}
        </button>

        {voice.supported && (
          <button
            type="button"
            aria-pressed={voice.autoSend}
            onClick={() => voice.setAutoSend((v) => !v)}
            title={
              voice.autoSend
                ? "Auto-send voice transcript immediately"
                : "Review voice transcript in input before sending"
            }
            className={`h-10 sm:h-9 px-2 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              voice.autoSend
                ? "bg-ink border-ink text-surface"
                : "border-hairline text-ink-muted hover:text-ink hover:bg-subtle"
            }`}
          >
            {voice.autoSend ? "Auto" : "Review"}
          </button>
        )}

        <button
          type="button"
          disabled={!voice.supported || streaming}
          aria-label={voice.listening ? "Stop voice input" : "Start voice input"}
          title={voice.supported ? "Voice input" : "Voice input requires Chrome or Edge"}
          onClick={() =>
            voice.toggleListen((transcript, isFinal) => {
              setInput(transcript);
              if (isFinal && transcript) {
                if (voice.autoSend) {
                  setInput("");
                  onSend(transcript);
                } else {
                  inputRef.current?.focus();
                }
              }
            })
          }
          className={`w-10 h-10 sm:w-9 sm:h-9 rounded-lg border inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
            voice.listening
              ? "bg-red-700 border-red-700 text-white"
              : "border-hairline text-ink-2 hover:text-ink hover:bg-subtle"
          }`}
        >
          {voice.listening ? <IconStop /> : <IconMic />}
        </button>

        <button
          type="button"
          aria-pressed={voice.speakEnabled}
          aria-label={voice.speakEnabled ? "Mute spoken replies" : "Read replies aloud"}
          title={voice.speakEnabled ? "Spoken replies on" : "Spoken replies off"}
          onClick={() => voice.setSpeakEnabled((v) => !v)}
          className={`w-10 h-10 sm:w-9 sm:h-9 rounded-lg border inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
            voice.speakEnabled
              ? "bg-ink border-ink text-surface"
              : "border-hairline text-ink-2 hover:text-ink hover:bg-subtle"
          }`}
        >
          {voice.speakEnabled ? <IconVolume /> : <IconVolumeOff />}
        </button>

        <label htmlFor="genie-chat-input" className="sr-only">
          Message Genie
        </label>
        <input
          id="genie-chat-input"
          ref={inputRef}
          type="text"
          value={input}
          disabled={streaming}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Message Genie"
          className="flex-1 min-w-0 h-10 sm:h-9 px-3 rounded-lg border border-hairline bg-surface text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent disabled:bg-subtle"
        />

        {streaming ? (
          <button
            type="button"
            aria-label="Stop response"
            onClick={onStopStream}
            className="h-10 w-10 sm:h-9 sm:w-9 rounded-lg bg-red-700 hover:bg-red-800 text-white inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700"
          >
            <IconStop />
          </button>
        ) : (
          <button
            type="submit"
            aria-label="Send message"
            disabled={!input.trim()}
            className="h-10 w-10 sm:h-9 sm:w-9 rounded-lg bg-ink hover:opacity-90 text-surface inline-flex items-center justify-center transition-opacity cursor-pointer disabled:opacity-40 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <IconSend />
          </button>
        )}
      </form>
    </section>
  );
}
