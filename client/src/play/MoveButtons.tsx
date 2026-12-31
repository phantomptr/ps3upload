import { useEffect, useId, useRef } from "react";
import { TouchController, useUpright } from "../Controller";
import { noPad, REST } from "../pad";
import { t } from "../strings";
import { Press } from "./parts";
import { controls, type Places, setControls, useControls } from "./settings";

const nothing = noPad();

/** The whole screen as it is while somebody plays, to move the buttons. Upright and sideways are two of them. */
export function MoveButtons({ onClose }: { onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  const hint = useId();
  const upright = useUpright();
  const way = upright ? "upright" : "sideways";
  const { places } = useControls().screen;
  // A window of its own: it is also over a game that has the full screen.
  useEffect(() => {
    const dialog = box.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  const save = (now: Places) => {
    const { screen } = controls();
    setControls({ screen: { ...screen, places: { ...screen.places, [way]: now } } });
  };
  return (
    <dialog
      ref={box}
      aria-label={t("ctl_move")}
      aria-describedby={hint}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="fixed inset-0 m-0 size-full max-h-none max-w-none overflow-hidden bg-[#0b0d12] text-white"
    >
      <div className={`bg-neutral-900 absolute inset-x-0 opacity-60 ${upright ? "top-(--safe-top) h-[56.667vw]" : "inset-y-0"}`} />
      <div
        className={`absolute left-1/2 z-20 flex -translate-x-1/2 flex-col items-center gap-2 text-center ${upright ? "top-(--safe-top) h-[56.667vw] w-[min(100%,26rem)] justify-center px-4" : "top-[max(0.75rem,var(--safe-top))] w-[min(30vw,24rem)]"}`}
      >
        <p id={hint} className="text-xs leading-snug text-white/80">
          {t("ctl_move_hint")}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Press disabled={!Object.keys(places[way]).length} onClick={() => save({})}>
            {t("look_reset")}
          </Press>
          <Press main autoFocus onClick={onClose}>
            {t("ctl_done")}
          </Press>
        </div>
      </div>
      <TouchController
        state={REST}
        touch={nothing}
        tell={() => {}}
        off
        layout={upright ? "under" : "over"}
        top="calc(var(--safe-top) + 56.667vw)"
        onMenu={() => {}}
        onMove={(part, to) => save({ ...controls().screen.places[way], [part]: to })}
      />
    </dialog>
  );
}
