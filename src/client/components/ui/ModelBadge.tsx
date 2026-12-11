import { badgeClass } from "./styles";

/** The name of the model that produced a result, cut short with an ellipsis when long. */
export function ModelBadge({ label, className = "" }: { label: string; className?: string }) {
  return (
    <span className={`${badgeClass("neutral")} max-w-[180px] ${className}`} title={label}>
      <span className="truncate">{label}</span>
    </span>
  );
}
