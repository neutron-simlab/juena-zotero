export interface ScopeOption {
  id: string;
  label: string;
  /** Tooltip, e.g. the full title a short label stands for. */
  title?: string;
  disabled?: boolean;
}

interface ScopeBarProps {
  options: ScopeOption[];
  value: string;
  onChange: (id: string) => void;
  label?: string;
}

/** One-line choice of what the answer searches: chips such as This paper · Collection · Library. */
export function ScopeBar({ options, value, onChange, label = "Answer from" }: ScopeBarProps) {
  return (
    <div className="scopebar" role="radiogroup" aria-label={label}>
      <span className="scopebar-label">{label}</span>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === value}
          className={`scope-option${o.id === value ? " on" : ""}`}
          disabled={o.disabled}
          title={o.title ?? o.label}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
