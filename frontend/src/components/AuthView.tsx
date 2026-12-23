import { FormEvent, useState } from "react";
import { ALLERGENS, api, CITIES, DIETS, setToken, UserProfile } from "../api";

interface AuthViewProps {
  onAuthenticated: (user: UserProfile) => void;
}

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("Twiggy User");
  const [city, setCity] = useState("Bengaluru");
  const [diet, setDiet] = useState<(typeof DIETS)[number]>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState(500);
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
      const user = await api<UserProfile>("/api/profile");
      onAuthenticated(user);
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
      const path = mode === "login" ? "/api/auth/login" : "/api/auth/signup";
      const body =
        mode === "login"
          ? { email, password }
          : { email, password, name, city, diet, allergens, budget };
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

  function toggleAllergen(a: string) {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-gradient-to-br from-orange-50 via-stone-50 to-amber-50">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-lg border border-stone-200 p-6 space-y-5">
        <div>
          <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-orange-100 text-orange-700 text-xs font-semibold">
            Twiggy Genie · Incognito-Ready
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-stone-900">
            AI Food Ordering Across 6 Cities
          </h1>
          <p className="text-sm text-stone-500 mt-1">
            Stateless Bearer auth — works in standard or Incognito browser windows.
          </p>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-stone-500">
            1-Click Instant Demo Personas
          </div>
          <div className="grid gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => launchDemo({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 300 })}
              className="w-full text-left px-3 py-2 rounded-xl border border-orange-200 bg-orange-50/70 hover:bg-orange-100 text-sm font-medium text-orange-950 transition cursor-pointer disabled:opacity-50"
            >
              Veg · No Peanuts · Bengaluru · ₹300
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => launchDemo({ diet: "jain", allergens: ["gluten"], city: "Mumbai", budget: 500 })}
              className="w-full text-left px-3 py-2 rounded-xl border border-stone-200 hover:bg-stone-50 text-sm font-medium text-stone-800 transition cursor-pointer disabled:opacity-50"
            >
              Jain · Gluten-Free · Mumbai · ₹500
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => launchDemo({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 800 })}
              className="w-full text-left px-3 py-2 rounded-xl border border-stone-200 hover:bg-stone-50 text-sm font-medium text-stone-800 transition cursor-pointer disabled:opacity-50"
            >
              Non-Veg · No Restrictions · Hyderabad · ₹800
            </button>
          </div>
        </div>

        <div className="border-t border-stone-200 pt-4">
          <div className="flex gap-2 mb-3">
            <button
              type="button"
              onClick={() => setMode("login")}
              className={`flex-1 py-1.5 rounded-lg text-sm font-medium cursor-pointer ${
                mode === "login" ? "bg-stone-900 text-white" : "bg-stone-100 text-stone-700"
              }`}
            >
              Log In
            </button>
            <button
              type="button"
              onClick={() => setMode("signup")}
              className={`flex-1 py-1.5 rounded-lg text-sm font-medium cursor-pointer ${
                mode === "signup" ? "bg-stone-900 text-white" : "bg-stone-100 text-stone-700"
              }`}
            >
              Sign Up
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            <input
              type="email"
              required
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-stone-300 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
            <input
              type="password"
              required
              minLength={4}
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-stone-300 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
            {mode === "signup" && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder="Name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="px-3 py-2 rounded-lg border border-stone-300 text-sm"
                  />
                  <input
                    type="number"
                    min={1}
                    placeholder="Budget (₹)"
                    value={budget}
                    onChange={(e) => setBudget(Number(e.target.value) || 500)}
                    className="px-3 py-2 rounded-lg border border-stone-300 text-sm"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="px-3 py-2 rounded-lg border border-stone-300 text-sm bg-white"
                  >
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <select
                    value={diet}
                    onChange={(e) => setDiet(e.target.value as (typeof DIETS)[number])}
                    className="px-3 py-2 rounded-lg border border-stone-300 text-sm bg-white"
                  >
                    {DIETS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ALLERGENS.map((a) => (
                    <button
                      type="button"
                      key={a}
                      onClick={() => toggleAllergen(a)}
                      className={`px-2 py-0.5 rounded-full text-xs border cursor-pointer ${
                        allergens.includes(a)
                          ? "bg-red-100 border-red-300 text-red-800 font-medium"
                          : "bg-stone-50 border-stone-200 text-stone-600"
                      }`}
                    >
                      {a}
                    </button>
                  ))}
                </div>
              </>
            )}

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 text-xs text-red-800 bg-red-50 border border-red-200 px-3 py-2.5 rounded-xl"
              >
                <span className="font-bold shrink-0">!</span>
                <span>{error}</span>
              </div>
            )}
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-semibold text-sm transition cursor-pointer disabled:opacity-50"
            >
              {busy ? "Please wait..." : mode === "login" ? "Log In" : "Create Account"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
