import { ReactNode } from "react";
import { ALLERGENS, labelAllergen, ThemeMode } from "../api";

interface IconProps {
  className?: string;
}

const icon = (children: ReactNode) =>
  function SvgIcon({ className }: IconProps) {
    return (
      <svg
        width={16}
        height={16}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={className}
      >
        {children}
      </svg>
    );
  };

export const IconAlert = icon(<><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16h.01" /></>);
export const IconMic = icon(<><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v3" /></>);
export const IconStop = icon(<rect x="6" y="6" width="12" height="12" rx="2" />);
export const IconVolume = icon(<><path d="M11 5L6 9H3v6h3l5 4V5z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /></>);
export const IconVolumeOff = icon(<><path d="M11 5L6 9H3v6h3l5 4V5z" /><path d="M22 9l-6 6M16 9l6 6" /></>);
export const IconSend = icon(<path d="M5 12h14M13 6l6 6-6 6" />);
export const IconCopy = icon(<><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>);
export const IconMinus = icon(<path d="M6 12h12" />);
export const IconPlus = icon(<path d="M12 6v12M6 12h12" />);
export const IconCheck = icon(<path d="M5 12l5 5 9-9" />);
export const IconShare = icon(<><path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11 4.93" /><path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07L13 19.07" /></>);
export const IconChevronDown = icon(<path d="M6 9l6 6 6-6" />);
export const IconSun = icon(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" /></>);
export const IconMoon = icon(<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />);

export function ThemeButton({
  theme,
  onToggle,
  sizeClass = "w-9 h-9",
}: {
  theme: ThemeMode;
  onToggle: () => void;
  sizeClass?: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      className={`${sizeClass} rounded-lg border border-hairline text-ink-2 hover:text-ink hover:bg-subtle inline-flex items-center justify-center transition-colors cursor-pointer active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`}
    >
      {theme === "dark" ? <IconSun /> : <IconMoon />}
    </button>
  );
}

export function AllergenChips({
  selected,
  onToggle,
}: {
  selected: string[];
  onToggle: (allergen: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="text-xs text-ink-muted">Allergens to avoid</div>
      <div className="flex flex-wrap gap-2">
        {ALLERGENS.map((a) => {
          const active = selected.includes(a);
          return (
            <button
              type="button"
              key={a}
              aria-pressed={active}
              onClick={() => onToggle(a)}
              className={`min-h-10 sm:min-h-8 px-3 sm:px-2.5 rounded-md text-xs border transition-colors cursor-pointer active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                active
                  ? "bg-ink border-ink text-surface font-medium"
                  : "bg-surface border-hairline text-ink-2 hover:bg-subtle"
              }`}
            >
              {labelAllergen(a)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function DietarySeal({
  vegType,
  jainFriendly,
}: {
  vegType: string;
  jainFriendly?: boolean;
}) {
  const label = jainFriendly
    ? "Jain"
    : vegType === "egg"
    ? "Eggetarian"
    : vegType === "nonveg"
    ? "Non-veg"
    : "Vegetarian";
  const color =
    vegType === "nonveg"
      ? "border-seal-nonveg text-seal-nonveg"
      : vegType === "egg"
      ? "border-seal-egg text-seal-egg"
      : "border-seal-veg text-seal-veg";

  return (
    <span
      title={label}
      aria-label={label}
      className={`inline-flex items-center justify-center w-3.5 h-3.5 rounded-[3px] border shrink-0 ${color}`}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-current" />
    </span>
  );
}
