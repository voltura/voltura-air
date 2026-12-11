import "./requirement-hint.css";
import { Info } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

export function RequirementHint({
  label,
  reason,
  menuItem,
  children,
}: {
  label: string;
  reason: string | undefined;
  menuItem?: boolean;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  if (!reason) {
    return children;
  }
  return (
    <div className="requirement-hint" role="presentation">
      {children}
      <button
        type="button"
        className="requirement-info"
        role={menuItem ? "menuitem" : undefined}
        aria-label={`Requirements for ${label}`}
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
      >
        <Info aria-hidden="true" size={19} />
      </button>
      <small id={id}>{reason}</small>
    </div>
  );
}
