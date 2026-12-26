import { FormEvent, useState } from "react";
import { api, CITIES, DIET_LABELS, DIETS, setToken, ThemeMode, UserProfile } from "../api";
import { AllergenChips, IconAlert, ThemeButton } from "./Icons";

interface AuthViewProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  onAuthenticated: (user: UserProfile) => void;
}

const DEMO_PROFILES = [
  {
    label: "Vegetarian, no peanut",
    meta: "Bengaluru · ₹300",
    profile: { diet: "veg" as const, allergens: ["peanut"], city: "Bengaluru", budget: 300 },
  },
  {
    label: "Jain, gluten-free",
    meta: "Mumbai · ₹500",
    profile: { diet: "jain" as const, allergens: ["gluten"], city: "Mumbai", budget: 500 },
  },
  {
    label: "Non-veg, no restrictions",
    meta: "Hyderabad · ₹800",
    profile: { diet: "nonveg" as const, allergens: [], city: "Hyderabad", budget: 800 },
  },
];

export function AuthView({ theme, onToggleTheme, onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("Twiggy User");
  const [city, setCity] = useState("Bengaluru");
  const [diet, setDiet] = useState<(typeof DIETS)[number]>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budgetDraft, setBudgetDraft] = useState("500");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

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
    "w-full h-11 sm:h-10 px-3 rounded-lg border border-hairline bg-surface text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent";

  return (
    <main className="min-h-dvh flex items-center justify-center p-4 sm:p-6 bg-canvas text-ink">
      <div className="w-full max-w-[420px] bg-surface rounded-2xl border border-hairline p-6 space-y-6">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium text-ink">
              <span className="w-2 h-2 rounded-full bg-accent" aria-hidden="true" />
              <span>Twiggy Genie</span>
            </div>
            <ThemeButton theme={theme} onToggle={onToggleTheme} />
          </div>
          <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink leading-tight">
            Order food by chat across six Indian cities
          </h1>
          <p className="text-sm text-ink-2">
            Your diet, allergen, and budget rules are checked on every item before checkout.
          </p>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-ink-muted">Quick demo</div>
          <div className="border-y border-hairline divide-y divide-hairline">
            {DEMO_PROFILES.map((d) => (
              <button
                key={d.label}
                type="button"
                disabled={busy}
                onClick={() => void launchDemo(d.profile)}
                className="w-full min-h-11 py-2 px-1 flex items-center justify-between text-left hover:bg-subtle/60 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              >
                <span className="text-sm text-ink">{d.label}</span>
                <span className="text-xs font-mono text-ink-muted tabular-nums">{d.meta}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-4">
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
                className={`h-9 sm:h-8 rounded-md text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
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
                      autoComplete="name"
                      placeholder="Name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <label
                    htmlFor="signup-budget"
                    className="flex items-center h-11 sm:h-10 px-3 rounded-lg border border-hairline bg-surface text-sm focus-within:ring-2 focus-within:ring-accent/25 focus-within:border-accent"
                  >
                    <span className="text-ink-muted mr-1.5">₹</span>
                    <input
                      id="signup-budget"
                      name="budget"
                      type="number"
                      min={1}
                      max={50000}
                      aria-label="Default budget in rupees"
                      value={budgetDraft}
                      onChange={(e) => setBudgetDraft(e.target.value)}
                      className="w-full bg-transparent text-ink tabular-nums focus:outline-none"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="signup-city" className="sr-only">
                      City
                    </label>
                    <select id="signup-city" value={city} onChange={(e) => setCity(e.target.value)} className={inputCls}>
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
                className="flex items-start gap-2 text-xs text-red-700 dark:text-red-300 bg-red-500/10 border border-red-500/30 px-3 py-2.5 rounded-lg"
              >
                <IconAlert className="shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full h-11 sm:h-10 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg font-medium text-sm transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-accent"
            >
              {busy ? "Please wait…" : mode === "login" ? "Log in" : "Create account"}
            </button>
          </form>
        </div>
      </div>
    </main>
  );
}
