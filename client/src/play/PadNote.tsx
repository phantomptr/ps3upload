import { t } from "../strings";
import { usePads } from "./usePads";

/** Which controller plays: the one that was used last. Of one that nothing is known of it says so, and what to do. */
export function PadNote() {
  const pads = usePads();
  const pad = pads.find((p) => p.latest) ?? pads[0];
  return (
    <div role="status" className="space-y-1 text-center text-xs text-(--muted)">
      <p>{pad ? t("play_pad_found", { name: pad.name }) : t("play_pad_none")}</p>
      {pad?.kind === "guess" && <p className="text-(--warn)">{t("ctl_pad_unknown")}</p>}
    </div>
  );
}
