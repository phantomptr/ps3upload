import { Gamepad2, Info, Keyboard, LayoutGrid, Link2, MonitorPlay } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { api, type Console, errorText, type RemotePairing } from "../api";
import { DrawnController, useTouchScreen } from "../Controller";
import { KEYS, noTouch, padState, REST } from "../pad";
import { forget, playing, send, start, stateText, useSession, type Want } from "../play/session";
import { Stage } from "../play/Stage";
import { Player } from "../stream";
import { t } from "../strings";
import { Button, Card, Confirm, Notice, Page, Spinner } from "../ui";

/** Shown under the picture, in this order. */
const KEY_NAMES: [string, string][] = [
  ["Arrows", "↑ ↓ ← →"],
  ["Enter / X", "✕"],
  ["Esc / Backspace", "○"],
  ["Z", "□"],
  ["S", "△"],
  ["Q / E", "L1 / R1"],
  ["1 / 3", "L2 / R2"],
  ["Space", "START"],
  ["Tab", "SELECT"],
  ["P", "PS"],
];

export function Play({ console }: { console: Console }) {
  const { now, ended } = useSession();
  /** What plays is this PS3. */
  const mine = now?.console.id === console.id;
  const on = mine ? now : null;
  const state = on?.state ?? "off";
  const [padName, setPadName] = useState<string | null>(null);
  const [pairing, setPairing] = useState<RemotePairing | null>(null);
  const [pairProblem, setPairProblem] = useState<string | null>(null);
  const [pairOpen, setPairOpen] = useState(false);
  const [pairNote, setPairNote] = useState<string | null>(null);
  const touch = useRef(noTouch());
  const [sent, setSent] = useState<Uint8Array>(REST);
  const tell = useRef(() => {});
  const note = ended ?? on?.note ?? null;
  useEffect(() => {
    if (state === "off") Object.assign(touch.current, noTouch());
  }, [state]);
  useEffect(() => forget, []);

  const refreshPairing = useCallback(async () => {
    try {
      setPairing(await api.remotePairing(console.id));
      setPairProblem(null);
    } catch (e) {
      setPairProblem(errorText(e));
    }
  }, [console.id]);

  // While something plays, the PS3 has no ear for it.
  useEffect(() => {
    if (!playing()) void refreshPairing();
  }, [refreshPairing, state === "off"]);

  // One look per frame at the controller, and one at every key and button: a short press can begin and end
  // between two frames. Sent only when something changed.
  useEffect(() => {
    if (state !== "on") return;
    let last = "";
    let frame = 0;
    const look = () => {
      const pads = navigator.getGamepads?.() ?? [];
      const pad = pads.find((p) => p?.connected && p.mapping === "standard") ?? null;
      setPadName(pad?.id ?? null);
      give(padState(touch.current.held, pad, touch.current.sticks));
    };
    const everyFrame = () => {
      frame = requestAnimationFrame(everyFrame);
      look();
    };
    const give = (now: Uint8Array<ArrayBuffer>) => {
      if (now.join() !== last) {
        last = now.join();
        setSent(now);
        send(now);
      }
    };
    tell.current = look;
    everyFrame();
    const key = (e: KeyboardEvent) => {
      const button = KEYS[e.code];
      if (!button || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      if (e.type === "keydown") touch.current.held.add(button);
      else touch.current.held.delete(button);
      look();
    };
    // A key let go in another window is never heard of, and frames stop in a hidden one.
    const away = () => {
      Object.assign(touch.current, noTouch());
      give(padState([], null));
    };
    const hidden = () => document.hidden && away();
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", away);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      cancelAnimationFrame(frame);
      // On another screen nothing is pressed.
      send(REST);
      setSent(REST);
      tell.current = () => {};
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", away);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [state]);

  const pad = { state: sent, touch: touch.current, tell: () => tell.current(), off: state !== "on" };
  const fingers = useTouchScreen(!!padName);
  const ways = [
    { want: "remote", icon: MonitorPlay, label: t("play_picture") },
    { want: "menu", icon: LayoutGrid, label: t("play_menu") },
    { want: "control", icon: Gamepad2, label: t("play_control") },
  ] as const satisfies { want: Want; icon: unknown; label: string }[];
  // The best that works here comes first.
  const best = pairing?.paired && Player.works() ? "remote" : "menu";

  return (
    <Page icon={MonitorPlay} title={t("nav_play")} about={t("play_body")}>
      <div className="flex flex-col gap-5">
        {note && <Notice>{note}</Notice>}

        <Stage mine={mine} pad={fingers && on ? pad : null}>
          {!on ? (
            <div className="relative z-10 flex flex-col items-center gap-6 px-5 py-10 text-center text-white">
              <div>
                <p className="text-2xl font-bold tracking-[-0.02em] sm:text-3xl">{console.name}</p>
                <p className="mt-1.5 text-white/75">{t(`play_way_${best}`)}</p>
              </div>
              <div className="flex flex-wrap justify-center gap-2.5">
                {ways
                  .toSorted((a, b) => Number(b.want === best) - Number(a.want === best))
                  .map((w) => (
                    <button
                      key={w.want}
                      type="button"
                      onClick={() => start(console, w.want)}
                      className={`inline-flex min-h-11 items-center gap-2.5 rounded-full px-6 font-semibold transition-colors ${
                        w.want === best ? "bg-white text-[#0d2f66] hover:bg-white/90" : "bg-white/15 hover:bg-white/25"
                      }`}
                    >
                      <w.icon size={17} aria-hidden />
                      {w.label}
                    </button>
                  ))}
              </div>
            </div>
          ) : on.state !== "on" ? (
            <Words busy>{t(stateText(on))}</Words>
          ) : !on.picture ? (
            // The controller may cover the page, and with it why there is no picture.
            <Words>{note ?? t("play_on")}</Words>
          ) : (
            !on.size && <Words busy={!on.inGame}>{t(on.inGame ? "play_in_game" : "play_waiting")}</Words>
          )}
          {on?.size && on.inGame && (
            <p className="absolute inset-x-0 bottom-0 z-10 bg-black/70 p-3 text-center text-white">{t("play_in_game")}</p>
          )}
        </Stage>

        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <section className="card flex flex-col items-center gap-4 p-5 xl:sticky xl:top-5">
            {fingers ? (
              <p className="flex items-center gap-3 self-start text-(--muted)">
                <Gamepad2 size={20} aria-hidden className="shrink-0" />
                {t("play_touch_hint")}
              </p>
            ) : (
              <>
                <DrawnController {...pad} />
                <p className="text-center text-xs text-(--muted)">
                  {padName ? t("play_pad_found", { name: padName }) : t("play_pad_none")}
                </p>
              </>
            )}
          </section>

          <div className="flex min-w-0 flex-col gap-5">
            {state === "off" && (
              <Card icon={Link2} title={t("pair_title")}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-48 flex-1 text-sm text-(--muted)">
                    {pairing ? (
                      <>
                        <p>{t(pairing.paired ? "pair_count" : "pair_none", { count: pairing.paired })}</p>
                        {(pairing.free > 0 || pairing.missing === 0) && (
                          <p className="text-xs">{t("pair_free", { count: pairing.free })}</p>
                        )}
                      </>
                    ) : pairProblem ? (
                      <p className="break-words">{pairProblem}</p>
                    ) : (
                      <p>{t("checking")}</p>
                    )}
                  </div>
                  {pairing && pairing.free > 0 && (
                    <Button
                      look={pairing.paired === 0 ? "primary" : "plain"}
                      icon={<Link2 size={16} />}
                      onClick={() => setPairOpen(true)}
                    >
                      {t(pairing.paired === 0 ? "pair_go" : "pair_again")}
                    </Button>
                  )}
                  {!pairing && pairProblem && (
                    <Button onClick={() => void refreshPairing()}>{t("retry")}</Button>
                  )}
                </div>
                {pairing?.free === 0 && (
                  <p className="mt-2 text-xs text-(--warn)">
                    {t(pairing.missing > 0 ? "pair_no_places" : "pair_no_free")}
                  </p>
                )}
                {pairNote && (
                  <div className="mt-3">
                    <Notice>{pairNote}</Notice>
                  </div>
                )}
              </Card>
            )}
            <Card icon={Keyboard} title={t("play_keys")}>
              <dl className="grid grid-cols-[auto_1fr_auto_1fr] items-center gap-x-3 gap-y-2">
                {KEY_NAMES.map(([key, button]) => (
                  <div key={key} className="contents">
                    <dt>
                      <kbd dir="ltr" className="rounded-md border border-(--color-border-strong) bg-(--color-surface-3) px-1.5 py-0.5 font-mono text-[0.6875rem]">
                        {key}
                      </kbd>
                    </dt>
                    <dd className="whitespace-nowrap">{button}</dd>
                  </div>
                ))}
              </dl>
            </Card>
            <Card icon={Info} title={t("play_ways")}>
              <div className="space-y-2 text-xs leading-relaxed text-(--muted)">
                <p>{t("play_picture_hint")}</p>
                <p>{t("play_menu_hint")}</p>
                <p>{t("play_edges")}</p>
                <p>{t("play_new")}</p>
              </div>
            </Card>
          </div>
        </div>
      </div>

      {pairOpen && (
        <Confirm
          title={t("pair_ask")}
          body={t("pair_body")}
          yes={t("pair_yes")}
          onClose={() => setPairOpen(false)}
          onYes={async () => {
            const result = await api.pairRemotePlay(console.id);
            setPairing(result.pairing);
            setPairNote(t(result.restarted ? "pair_restarted" : "pair_restart_manual"));
          }}
        />
      )}
    </Page>
  );
}

function Words({ busy, children }: { busy?: boolean; children: ReactNode }) {
  return (
    <p role="status" className="absolute inset-0 z-10 flex items-center justify-center gap-3 px-8 text-center text-white">
      {busy && <Spinner />}
      {children}
    </p>
  );
}
