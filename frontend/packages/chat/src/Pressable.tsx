import type { ReactNode } from "react";

/**
 * A clickable row that holds several lines. Not a `<button>`: inside Zotero a button keeps a
 * single line's height, so a second line spills over the next row. It still behaves like a button:
 * focusable, and Enter or Space presses it.
 */
export function Pressable({
  className,
  onPress,
  disabled,
  title,
  children,
}: {
  className?: string;
  onPress: () => void;
  disabled?: boolean;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled || undefined}
      className={className}
      title={title}
      onClick={disabled ? undefined : onPress}
      onKeyDown={(e) => {
        if (!disabled && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onPress();
        }
      }}
    >
      {children}
    </div>
  );
}
