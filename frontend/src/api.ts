export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"] as const;

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  budget: number;
}

export interface CartItem {
  dish_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  added_by?: string | null;
}

export interface GroupMember {
  id: string;
  name: string;
  diet: string;
  allergens: string[];
}

export interface CartData {
  cart_id: string | null;
  group_code?: string | null;
  group_members?: GroupMember[];
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
  } | null;
  items: CartItem[];
  total: number;
  eta_minutes: number | null;
  address: string;
  budget: number;
  over_budget: boolean;
  over_high_value_threshold: boolean;
}

export interface OrderData {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: CartItem[];
  total: number;
  address: string;
  eta_minutes: number;
  status: "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";
  confirmation_id: string;
  created_at: string;
  updated_at: string;
}

export interface UsualOrder {
  restaurant_id: string;
  restaurant_name: string;
  order_count: number;
  items: { dish_id: string; name: string; quantity: number; unit_price: number }[];
  total: number;
  eta_minutes: number;
  label: string;
}

export interface ToolTrace {
  id: string;
  name: string;
  args: Record<string, unknown>;
  ok?: boolean;
  result?: unknown;
}

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
const TOKEN_KEY = "twiggy_bearer_token";

// In-memory primary store + try/catch sessionStorage so strict Incognito windows never throw.
let memToken: string | null = null;

export function getToken(): string | null {
  if (memToken) return memToken;
  try {
    memToken = window.sessionStorage.getItem(TOKEN_KEY);
  } catch {
    memToken = null;
  }
  return memToken;
}

export function setToken(token: string): void {
  memToken = token;
  try {
    window.sessionStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Storage disabled in strict Incognito; in-memory token remains active for this tab.
  }
}

export function clearToken(): void {
  memToken = null;
  try {
    window.sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  } catch {
    throw new Error("Unable to reach the Twiggy server. Check your connection or backend.");
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }
  if (!res.ok) {
    const detail = data?.detail as string | { message?: string } | undefined;
    const msg =
      typeof detail === "string"
        ? detail
        : detail?.message ||
          (res.status >= 500
            ? "Twiggy backend is unavailable (HTTP 500). Start the backend on port 8000 and try again."
            : `Request failed (HTTP ${res.status})`);
    throw new Error(msg);
  }
  return data as T;
}

export async function streamSse(
  path: string,
  init: RequestInit,
  onEvent: (evt: Record<string, unknown>) => void,
  signal?: AbortSignal
): Promise<void> {
  const token = getToken();
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers, signal });
  if (!res.ok || !res.body) {
    const txt = await res.text();
    throw new Error(txt || `Stream failed (HTTP ${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processBlock = (block: string) => {
    for (const line of block.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      try {
        onEvent(JSON.parse(raw));
      } catch {
        // Ignore malformed chunk.
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      if (buffer.trim()) processBlock(buffer);
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() || "";
    for (const block of parts) {
      processBlock(block);
    }
  }
}
