export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"] as const;

export const DIET_LABELS: Record<(typeof DIETS)[number], string> = {
  veg: "Vegetarian",
  jain: "Jain",
  eggetarian: "Eggetarian",
  nonveg: "Non-veg",
};

const ALLERGEN_LABELS: Record<string, string> = {
  peanut: "Peanut",
  tree_nut: "Tree nut",
  dairy: "Dairy",
  gluten: "Gluten",
  soy: "Soy",
  egg: "Egg",
  shellfish: "Shellfish",
};

export function labelAllergen(id: string): string {
  return ALLERGEN_LABELS[id] || id.replaceAll("_", " ");
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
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
  my_quantity?: number;
}

export interface GroupMember {
  id: string;
  name: string;
  diet: string;
  allergens: string[];
}

export interface ActivePreviewMeta {
  confirmation_id: string;
  total: number;
  high_value_ack_required: boolean;
  expires_at: string;
}

export interface CartData {
  group_code?: string | null;
  group_members?: GroupMember[];
  member_count?: number;
  restaurant: { id: string; name: string; cuisine: string } | null;
  items: CartItem[];
  total: number;
  eta_minutes: number | null;
  address: string;
  budget: number;
  over_budget: boolean;
  over_high_value_threshold: boolean;
  active_preview?: ActivePreviewMeta | null;
}

export interface TimeRecommendationItem {
  dish_id: string;
  name: string;
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  price: number;
  eta_minutes: number;
}

export interface TimeRecommendations {
  slot: string;
  label: string;
  items: TimeRecommendationItem[];
}

export interface OrderData {
  id: string;
  restaurant_name: string;
  items: CartItem[];
  total: number;
  address: string;
  eta_minutes: number;
  status: "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";
  confirmation_id: string;
}

export interface UsualOrder {
  restaurant_name: string;
  items: { name: string; quantity: number }[];
  label: string;
}

export interface ToolTrace {
  id: string;
  name: string;
  args: Record<string, unknown>;
  ok?: boolean;
  result?: unknown;
}

export interface OrderPreviewData extends CartData {
  confirmation_id: string;
  high_value_ack_required: boolean;
}

export type ThemeMode = "light" | "dark";

export function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem("twiggy_theme");
    if (saved === "light" || saved === "dark") {
      document.documentElement.dataset.theme = saved;
      return saved;
    }
  } catch {
    // Ignore storage access errors in strict Incognito windows.
  }
  const mode: ThemeMode =
    typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  document.documentElement.dataset.theme = mode;
  return mode;
}

export function setAppTheme(mode: ThemeMode): ThemeMode {
  document.documentElement.dataset.theme = mode;
  try {
    window.localStorage.setItem("twiggy_theme", mode);
  } catch {
    // Ignore storage access errors in strict Incognito windows.
  }
  return mode;
}

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
const TOKEN_KEY = "twiggy_bearer_token";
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

function formatHttpError(status: number, text: string): string {
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }
  const detail = data?.detail as string | { message?: string } | undefined;
  if (typeof detail === "string" && detail) return detail;
  if (detail && typeof detail === "object" && detail.message) return detail.message;

  const isUnconfiguredProd =
    status === 405 &&
    !API_BASE &&
    window.location.hostname !== "localhost" &&
    window.location.hostname !== "127.0.0.1";
  if (isUnconfiguredProd) {
    return "This app cannot reach its server yet. Please ask the site owner to connect the backend URL.";
  }
  const friendly: Record<number, string> = {
    401: "Your session expired. Please log in again.",
    403: "You don't have permission to do that.",
    404: "We couldn't find what you asked for.",
    405: "This action isn't supported right now. Please refresh and try again.",
    409: "That conflicts with your current cart or account.",
    422: "Please check your inputs and try again.",
    429: "Too many requests right now. Wait a moment and try again.",
  };
  if (friendly[status]) return friendly[status];
  if (status >= 500) return "The server is having trouble right now. Please try again in a moment.";
  return `Something went wrong (error ${status}). Please try again.`;
}

async function authedFetch(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<Response> {
  const token = getToken();
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  try {
    return await fetch(`${API_BASE}${path}`, { ...init, headers, signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new Error("Unable to reach the Twiggy server. Check your connection or backend.");
  }
}

export class ApiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await authedFetch(path, init);
  const text = await res.text();
  if (!res.ok) throw new ApiError(formatHttpError(res.status, text), res.status);
  return (text ? JSON.parse(text) : {}) as T;
}

export async function streamSse(
  path: string,
  init: RequestInit,
  onEvent: (evt: Record<string, unknown>) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await authedFetch(path, init, signal);
  if (!res.ok || !res.body) {
    throw new ApiError(formatHttpError(res.status, await res.text()), res.status);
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
    for (const block of parts) processBlock(block);
  }
}
