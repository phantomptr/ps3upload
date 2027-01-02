import { PanelTop } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type WindowView } from "./api";
import { notify } from "./notices";
import { stop } from "./play/session";
import { t } from "./strings";
import { ActionError, Card, Check, useAction } from "./ui";

declare global {
  interface Window {
    /** The desktop app hid the window (client/src-tauri/src/tray.rs). */
    ps3uploadHidden?: () => void;
    /** It was told to close while transfers run, and does so when told again. */
    ps3uploadClosing?: () => void;
  }
}

const words = () => ({ show: t("tray_show"), quit: t("tray_quit") });

/** For the whole app: what ends when nobody sees the window, and the icon's menu in the page's language. */
export function useTray() {
  useEffect(() => {
    window.ps3uploadHidden = () => stop();
    window.ps3uploadClosing = () => notify({ tone: "info", title: t("closing_title"), body: t("closing_body"), to: "activity" });
    void api.window().then(
      (now) => {
        const { show, quit } = words();
        if ((now.close || now.minimize) && (now.show !== show || now.quit !== quit)) {
          void api.windowChoose({ close: now.close, minimize: now.minimize, show, quit }).catch(() => undefined);
        }
      },
      () => undefined,
    );
    return () => {
      delete window.ps3uploadHidden;
      delete window.ps3uploadClosing;
    };
  }, []);
}

/** In Settings, only in the desktop app. */
export function TrayCard() {
  const [now, setNow] = useState<WindowView | null>(null);
  const { error, run } = useAction();
  useEffect(() => void api.window().then(setNow, () => undefined), []);
  if (!now?.can) return null;
  const choose = (change: { close?: boolean; minimize?: boolean }) =>
    run(async () => {
      const next = { ...now, ...change };
      try {
        setNow(await api.windowChoose({ close: next.close, minimize: next.minimize, ...words() }));
      } catch (e) {
        await api.window().then(setNow, () => undefined);
        throw e;
      }
    });
  return (
    <Card icon={PanelTop} title={t(now.mac ? "tray_title_mac" : "tray_title")}>
      {now.available ? (
        <>
          <Check label={t(now.mac ? "tray_close_mac" : "tray_close")} checked={now.close} onChange={(close) => void choose({ close })} />
          {!now.mac && <Check label={t("tray_minimize")} checked={now.minimize} onChange={(minimize) => void choose({ minimize })} />}
          <p className="mt-2 text-xs text-(--muted)">{t(now.mac ? "tray_hint_mac" : "tray_hint")}</p>
        </>
      ) : (
        <p className="text-(--muted)">{t("tray_none")}</p>
      )}
      <ActionError text={error} />
    </Card>
  );
}
