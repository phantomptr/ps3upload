import { useEffect, useRef, useState } from "react";
import type { Console } from "../api";
import { t } from "../strings";
import { ActionError, Button, Dialog, Spinner, useAction } from "../ui";
import { type CaptureDevice, captureDevices, lastDevice, openCapture, useCapture } from "./capture";
import { start } from "./session";

/** Which device has the PS3's picture. */
export function CaptureDialog({ console, onClose }: { console: Console; onClose: () => void }) {
  const [all, setAll] = useState<CaptureDevice[] | null>(null);
  const [refused, setRefused] = useState(false);
  const [chosen, setChosen] = useState("");
  const { busy, error, run } = useAction();
  useEffect(() => {
    captureDevices().then(
      (found) => {
        setAll(found);
        setChosen(found.find((d) => d.id === lastDevice())?.id ?? found[0]?.id ?? "");
      },
      () => setRefused(true),
    );
  }, []);
  const go = () =>
    run(async () => {
      try {
        await openCapture(chosen);
      } catch {
        throw new Error(t("capture_failed"));
      }
      start(console, "control");
      onClose();
    });
  return (
    <Dialog
      title={t("capture_title")}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button look="primary" busy={busy} disabled={!chosen} onClick={go}>
            {t("nav_play")}
          </Button>
        </>
      }
    >
      <p className="mb-4 text-(--muted)">{t("capture_about")}</p>
      {refused ? (
        <p role="alert">{t("capture_refused")}</p>
      ) : !all ? (
        <p className="grid place-items-center py-4">
          <Spinner />
        </p>
      ) : all.length === 0 ? (
        <p>{t("capture_none")}</p>
      ) : (
        <label className="block">
          <span className="mb-1 block font-medium">{t("capture_device")}</span>
          <select className="field" value={chosen} onChange={(e) => setChosen(e.target.value)}>
            {all.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <ActionError text={error} />
    </Dialog>
  );
}

/** Its picture and sound, over the whole stage. */
export function CapturePicture() {
  const stream = useCapture();
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (video.current) video.current.srcObject = stream;
  }, [stream]);
  return stream && <video ref={video} autoPlay playsInline disablePictureInPicture={false} className="absolute inset-0 size-full bg-black object-contain" />;
}
