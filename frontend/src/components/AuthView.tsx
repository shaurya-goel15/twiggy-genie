import { FormEvent, useState } from "react";
import { api, CITIES, DIET_LABELS, DIETS, setToken, ThemeMode, UserProfile } from "../api";
import { AllergenChips, DietarySeal, IconAlert, IconCheck, ThemeButton } from "./Icons";

interface AuthViewProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  onAuthenticated: (user: UserProfile) => void;
}

const DEMO_PROFILES = [
  {
    label: "Vegetarian, no peanut",
    prompt: "South Indian in Bengaluru under ₹300, no\u00A0peanut",
    restaurant: "Chaat Hub 1",
    cuisine: "South Indian",
    eta: "24 min",
    dish: "Medu Vada",
    vegType: "veg",
    jainFriendly: true,
    price: 286,
    guardrailNote: "Skipped Lemon Rice (Regular) on this menu because it contains peanut",
    ruleSummary: "Vegetarian, no peanut, ₹300 cap",
    profile: { diet: "veg" as const, allergens: ["peanut"], city: "Bengaluru", budget: 300 },
  },
  {
    label: "Jain, gluten-free",
    prompt: "Jain meal in Mumbai under ₹500, no gluten",
    restaurant: "Dosa Express 2",
    cuisine: "South Indian",
    eta: "28 min",
    dish: "Idli Sambar",
    vegType: "veg",
    jainFriendly: true,
    price: 272,
    guardrailNote: "Skipped Rava Upma (Large) on this menu because it contains gluten",
    ruleSummary: "Jain, gluten-free, ₹500 cap",
    profile: { diet: "jain" as const, allergens: ["gluten"], city: "Mumbai", budget: 500 },
  },
  {
    label: "Non-veg, no restrictions",
    prompt: "Chicken biryani in Hyderabad under ₹800, quick delivery",
    restaurant: "Royal Corner 4",
    cuisine: "Biryani",
    eta: "19 min",
    dish: "Hyderabadi Chicken Biryani (Combo)",
    vegType: "nonveg",
    jainFriendly: false,
    price: 343,
    guardrailNote: "Verified open kitchen hours and budget headroom before preview",
    ruleSummary: "Non-veg, all ingredients, ₹800 cap",
    profile: { diet: "nonveg" as const, allergens: [], city: "Hyderabad", budget: 800 },
  },
];

export function AuthView({ theme, onToggleTheme, onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [sampleIdx, setSampleIdx] = useState(0);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("Twiggy User");
  const [city, setCity] = useState("Bengaluru");
  const [diet, setDiet] = useState<(typeof DIETS)[number]>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budgetDraft, setBudgetDraft] = useState("500");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const sample = DEMO_PROFILES[sampleIdx];

  async function launchDemo(profile: {
    diet: (typeof DIETS)[number];
    allergens: string[];
    city: string;
    budget: number;
  }) {
    setBusy(true);
    setError("");
    try {
      const { token } = await api<{ token: string }>("/api/eval/token", {
        method: "POST",
        body: JSON.stringify(profile),
      });
      setToken(token);
      onAuthenticated(await api<UserProfile>("/api/profile"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start demo session");
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const parsedBudget = Math.min(50000, Math.max(1, Math.floor(Number(budgetDraft) || 500)));
      const path = mode === "login" ? "/api/auth/login" : "/api/auth/signup";
      const body =
        mode === "login"
          ? { email, password }
          : { email, password, name, city, diet, allergens, budget: parsedBudget };
      const res = await api<{ token: string; user: UserProfile }>(path, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setBusy(false);
    }
  }

  const inputCls =
    "w-full h-11 sm:h-10 px-3 rounded-lg border border-hairline bg-surface text-sm text-ink placeholder:text-ink-muted focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent disabled:opacity-50";

  return (
    <div className="min-h-dvh flex flex-col justify-between bg-canvas text-ink">
      <header className="w-full max-w-[1200px] mx-auto px-5 sm:px-8 pt-5 pb-2 flex items-center justify-between gap-4">
        <div className="flex items-baseline gap-4 min-w-0">
          <span className="text-base font-medium tracking-[-0.01em] text-ink whitespace-nowrap">
            Twiggy Genie
          </span>
          <span className="hidden md:inline text-xs text-ink-muted truncate">
            Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune
          </span>
        </div>
        <ThemeButton theme={theme} onToggle={onToggleTheme} />
      </header>

      <main className="w-full max-w-[1200px] mx-auto px-5 sm:px-8 py-4 lg:py-6 flex-1 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] gap-y-6 lg:gap-x-12 items-center">
          <div className="lg:col-start-1 lg:row-start-1 space-y-2.5">
            <h1 className="text-3xl sm:text-4xl lg:text-[2.375rem] font-medium tracking-[-0.025em] leading-[1.12] text-ink [overflow-wrap:break-word] min-width-0 min-w-0 [text-wrap:balance]">
              Order safe meals by chat across six cities
            </h1>
            <p className="text-sm sm:text-base text-ink-2 max-w-[50ch] leading-relaxed [text-wrap:pretty]">
              Tell Genie what you want to eat and your diet, allergen, and budget rules are checked in code before{"\u00A0"}checkout
            </p>
          </div>

          <section
            aria-label="Account sign in"
            className="lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:self-center bg-surface rounded-2xl border border-hairline p-6 space-y-5"
          >
            <div role="tablist" aria-label="Account mode" className="grid grid-cols-2 p-1 rounded-lg bg-subtle">
              {(["login", "signup"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={mode === tab}
                  onClick={() => {
                    setMode(tab);
                    setError("");
                  }}
                  className={`h-9 sm:h-8 rounded-md text-sm font-medium transition-colors cursor-pointer whitespace-nowrap active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                    mode === tab ? "bg-surface text-ink" : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {tab === "login" ? "Log in" : "Sign up"}
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label htmlFor="auth-email" className="sr-only">
                  Email
                </label>
                <input
                  id="auth-email"
                  name="email"
                  type="email"
                  required
                  disabled={busy}
                  autoComplete="email"
                  placeholder="Email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputCls}
                />
              </div>

              <div>
                <label htmlFor="auth-password" className="sr-only">
                  Password
                </label>
                <input
                  id="auth-password"
                  name="password"
                  type="password"
                  required
                  minLength={4}
                  disabled={busy}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={inputCls}
                />
              </div>

              {mode === "signup" && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="signup-name" className="sr-only">
                        Name
                      </label>
                      <input
                        id="signup-name"
                        name="name"
                        type="text"
                        disabled={busy}
                        autoComplete="name"
                        placeholder="Name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className={inputCls}
                      />
                    </div>
                    <label
                      htmlFor="signup-budget"
                      className="flex items-center h-11 sm:h-10 px-3 rounded-lg border border-hairline bg-surface text-sm focus-within:outline-2 focus-within:outline-offset-0 focus-within:outline-accent"
                    >
                      <span className="text-ink-muted mr-1.5">₹</span>
                      <input
                        id="signup-budget"
                        name="budget"
                        type="number"
                        min={1}
                        max={50000}
                        disabled={busy}
                        aria-label="Default budget in rupees"
                        value={budgetDraft}
                        onChange={(e) => setBudgetDraft(e.target.value)}
                        className="w-full bg-transparent text-ink tabular-nums focus:outline-none disabled:opacity-50"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="signup-city" className="sr-only">
                        City
                      </label>
                      <select
                        id="signup-city"
                        disabled={busy}
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                        className={inputCls}
                      >
                        {CITIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="signup-diet" className="sr-only">
                        Diet
                      </label>
                      <select
                        id="signup-diet"
                        disabled={busy}
                        value={diet}
                        onChange={(e) => setDiet(e.target.value as (typeof DIETS)[number])}
                        className={inputCls}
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
                </>
              )}

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 text-xs text-danger bg-danger-bg border border-danger-line px-3 py-2.5 rounded-lg"
                >
                  <IconAlert className="shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full h-11 sm:h-10 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg font-medium text-sm transition-colors cursor-pointer whitespace-nowrap active:translate-y-px disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                {busy ? "Please wait…" : mode === "login" ? "Log in" : "Create account"}
              </button>
            </form>

            <div className="pt-4 border-t border-hairline space-y-2">
              <div className="text-xs font-medium text-ink-muted">Try a demo profile</div>
              <div className="border-y border-hairline divide-y divide-hairline">
                {DEMO_PROFILES.map((d, i) => (
                  <button
                    key={d.label}
                    type="button"
                    disabled={busy}
                    onMouseEnter={() => setSampleIdx(i)}
                    onFocus={() => setSampleIdx(i)}
                    onClick={() => void launchDemo(d.profile)}
                    className="w-full min-h-11 py-2 px-1 flex items-center justify-between gap-3 text-left hover:bg-subtle/60 transition-colors cursor-pointer active:translate-y-px disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-accent"
                  >
                    <span className="text-sm text-ink">{d.label}</span>
                    <span className="flex items-center gap-3 text-xs text-ink-muted shrink-0">
                      <span className="text-ink-2">{d.profile.city}</span>
                      <span className="font-mono tabular-nums w-10 text-right">₹{d.profile.budget}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section
            aria-label="Sample order check"
            className="lg:col-start-1 lg:row-start-2 bg-surface rounded-2xl border border-hairline overflow-hidden divide-y divide-hairline"
          >
            <div className="px-5 py-3 bg-subtle/60 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-2">Sample order check</span>
              <div role="tablist" aria-label="Sample city" className="flex items-center gap-1">
                {DEMO_PROFILES.map((d, i) => (
                  <button
                    key={d.profile.city}
                    type="button"
                    role="tab"
                    aria-selected={sampleIdx === i}
                    onClick={() => setSampleIdx(i)}
                    className={`h-7 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                      sampleIdx === i ? "bg-surface text-ink" : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    {d.profile.city}
                  </button>
                ))}
              </div>
            </div>

            <div className="px-5 py-3.5 space-y-2">
              <p className="text-sm text-ink">“{sample.prompt}”</p>
              <div className="flex items-center justify-between gap-4 text-xs">
                <span className="text-ink-2">
                  <strong className="font-medium text-ink">{sample.restaurant}</strong>, {sample.cuisine}
                </span>
                <span className="font-mono tabular-nums text-ink-muted shrink-0">{sample.eta}</span>
              </div>
            </div>

            <div className="px-5 py-3.5 space-y-2">
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="flex items-center gap-2 min-w-0">
                  <DietarySeal vegType={sample.vegType} jainFriendly={sample.jainFriendly} />
                  <span className="text-ink truncate">{sample.dish}</span>
                  <span className="text-xs text-ink-muted shrink-0">× 1</span>
                </span>
                <span className="font-mono tabular-nums text-ink shrink-0">₹{sample.price}</span>
              </div>
              <div className="flex items-start gap-2 text-xs text-ink-2">
                <IconCheck className="text-ok shrink-0 mt-0.5" />
                <span>{sample.guardrailNote}</span>
              </div>
              <div className="flex items-start gap-2 text-xs text-ink-2">
                <IconCheck className="text-ok shrink-0 mt-0.5" />
                <span>Holds checkout until you confirm the preview ticket</span>
              </div>
            </div>

            <div className="px-5 py-3 bg-subtle/40 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-ink-2">{sample.ruleSummary}</span>
              <div className="flex items-center gap-4 ml-auto">
                <span className="text-xs text-ink-muted">
                  Total <strong className="font-mono font-medium text-sm text-ink tabular-nums ml-1">₹{sample.price}</strong>
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void launchDemo(sample.profile)}
                  className="text-xs font-medium text-accent hover:text-accent-hover transition-colors cursor-pointer whitespace-nowrap active:translate-y-px disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  Open {sample.profile.city} demo
                </button>
              </div>
            </div>
          </section>
        </div>
      </main>

      <footer className="w-full max-w-[1200px] mx-auto px-5 sm:px-8 py-3.5 border-t border-hairline flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 text-xs text-ink-muted">
        <span>120 restaurants and 3,000 dishes across 6 cities</span>
        <span>Works in web chat, Incognito windows, and MCP clients at /mcp</span>
      </footer>
    </div>
  );
}
