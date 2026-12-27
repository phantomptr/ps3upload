import { input } from "./input";

/** The PS button on the page: for a controller whose own one the system takes, or that has none. A long press is one
 *  on the PS3 too. */
export function PsButton({ className }: { className?: string }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label="PS"
      title="PS"
      className={className}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        input.hold("ps", true);
      }}
      onLostPointerCapture={() => input.hold("ps", false)}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => {
        // By a screen reader or the keyboard: there is no finger. It lasts long enough by itself (input.ts).
        if (e.detail !== 0) return;
        input.hold("ps", true);
        input.hold("ps", false);
      }}
    >
      <span aria-hidden className="text-xs font-bold">
        PS
      </span>
    </button>
  );
}
