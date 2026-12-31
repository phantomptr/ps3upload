import { Cable, Gamepad2, Info, Keyboard, LayoutGrid, Link2, MonitorPlay } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { api, type Console, errorText, type RemotePairing } from "../api";
import { useTouchScreen } from "../Controller";
import { REST } from "../pad";
import { canCapture, stopCapture, useCapture } from "../play/capture";
import { CaptureDialog, CapturePicture } from "../play/CaptureDialog";
import { ControlsSettings } from "../play/ControlsSettings";
import { disabledNotice, NoticeDismissal } from "../play/disabledNotice";
import { input } from "../play/input";
import { KeyList } from "../play/KeySettings";
import { PhoneCard } from "../play/PhoneCard";
import { PadNote } from "../play/PadNote";
import { GameRuns } from "../play/GameRuns";
import { GamePanel } from "../play/GamePanel";
import { currentPlayer, forget, lastWant, playing, send, start, stateText, stop, useSession, type Want } from "../play/session";
import { setGame } from "../play/settings";
import { SetUp } from "../play/SetUp";
import { Stage } from "../play/Stage";
import { usePads } from "../play/usePads";
import type { Starter } from "../starter";
import type { Live } from "../status";
import { t } from "../strings";
import { Button, Card, Confirm, Notice, Page, Spinner } from "../ui";

export function Play({ console, live, starter }: { console: Console; live: Live; starter: Starter }) {
  const { now, ended } = useSession();
  /** What plays is this PS3. */
  const mine = now?.console.id === console.id;
  const on = mine ? now : null;
  const state = on?.state ?? "off";
  const pads = usePads();
  const [pairing, setPairing] = useState<RemotePairing | null>(null);
  const [pairProblem, setPairProblem] = useState<string | null>(null);
  const [pairOpen, setPairOpen] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const capture = useCapture();
  // The device is free again when nothing plays.
  useEffect(() => {
    if (!on && capture && !capturing) stopCapture();
  }, [!!on, capture, capturing]);
  const [pairNote, setPairNote] = useState<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [sent, setSent] = useState<Uint8Array>(REST);
  const note = ended ?? on?.note ?? null;
  const running = live.status?.running;
  const inGame = running?.state === "game";
  const [runsOpen, setRuns] = useState(false);
  useEffect(() => setGame(running?.state === "game" && running.id ? { id: running.id, title: running.title ?? running.id } : null), [running?.state, running?.id, running?.title]);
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

  useEffect(() => {
    if (state !== "on") return;
    const give = (now: Uint8Array) => {
      setSent(now);
      send(now);
    };
    const end = input.play(give, stage.current);
    return () => {
      end();
      // On another screen nothing is pressed.
      give(REST);
    };
  }, [state]);

  const player = on?.want === "remote" && state === "on" ? currentPlayer() : null;
  useEffect(() => {
    if (!player || !inGame || running.id !== "BLES01976") return;
    const notice = new NoticeDismissal();
    let release: ReturnType<typeof setTimeout> | undefined;
    player.inspectFrame = (rgba, w, h) => {
      const matches = !document.hidden && disabledNotice(rgba, w, h) && input.idle;
      if (!notice.check(performance.now(), matches)) return;
      player.inspectFrame = undefined;
      input.hold("circle", true);
      release = setTimeout(() => input.hold("circle", false), 150);
    };
    return () => {
      player.inspectFrame = undefined;
      if (release !== undefined) {
        clearTimeout(release);
        input.hold("circle", false);
      }
    };
  }, [player, inGame, running?.id]);

  const pad = { state: sent, touch: input.touch, tell: input.look, off: state !== "on" };
  const fingers = useTouchScreen(pads.length > 0);
  const ways = [
    { want: "remote", icon: MonitorPlay, label: t("play_picture") },
    { want: "menu", icon: LayoutGrid, label: t("play_menu") },
    { want: "control", icon: Gamepad2, label: t("play_control") },
  ] as const satisfies { want: Want; icon: unknown; label: string }[];
  // The best that works here comes first.
  const noVideo = ended === t("play_sound_only");
  const best = noVideo ? "control" : pairing?.paired ? "remote" : "menu";

  return (
    <Page icon={MonitorPlay} title={t("nav_play")} about={t("play_body")}>
      <div className="flex flex-col gap-5">
        {note && <Notice action={ended && !on && !noVideo ? <Button onClick={() => start(console, lastWant())}>{t("retry")}</Button> : undefined}>{note}</Notice>}

        <Stage box={stage} mine={mine} pad={fingers && on ? pad : null} controls={<ControlsSettings />} game={(capture) => <GamePanel console={console} live={live} starter={starter} capture={capture} />}>
          {!on ? (
            <div className="flex flex-col gap-4 p-5">
              <div>
                <p className="text-lg font-semibold">{console.name}</p>
                <p className="mt-1 text-sm text-(--muted)">{t(best === "control" ? "runs_control" : `play_way_${best}`)}</p>
              </div>
              <div className="flex flex-wrap gap-2.5">
                {ways.map((w) => (
                    <Button
                      key={w.want}
                      look={w.want === best ? "primary" : "plain"}
                      icon={<w.icon size={17} aria-hidden />}
                      onClick={() => (w.want === "remote" && inGame ? setRuns(true) : start(console, w.want))}
                      className="min-h-11"
                    >
                      {w.label}
                    </Button>
                ))}
                {canCapture() && (
                  <Button icon={<Cable size={17} aria-hidden />} onClick={() => setCapturing(true)} className="min-h-11">
                    {t("capture_title")}
                  </Button>
                )}
              </div>
            </div>
          ) : on.state !== "on" ? (
            <Words busy>{t(stateText(on))}</Words>
          ) : capture && on.want === "control" ? (
            <CapturePicture />
          ) : !on.picture ? (
            // The controller may cover the page, and with it why there is no picture.
            <Words more={inGame && on.want === "remote" ? <Button onClick={() => (stop(), setRuns(true))}>{t("runs_what")}</Button> : undefined}>{note ?? t("play_on")}</Words>
          ) : (
            !on.size && <Words busy={!on.inGame}>{t(on.inGame ? "play_in_game" : "play_waiting")}</Words>
          )}
          {on?.size && on.inGame && (
            <p className="absolute inset-x-0 bottom-0 z-10 bg-black/70 p-3 text-center text-white">{t("play_in_game")}</p>
          )}
        </Stage>
        {state === "off" && <SetUp live={live} pairing={pairing} onPair={() => setPairOpen(true)} />}

        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="flex min-w-0 flex-col gap-5">
            <Card icon={Gamepad2} title={t("ctl_title")}>
              {state === "off" && <ControlsSettings />}
              <div className={state === "off" ? "mt-4" : undefined}>
                {fingers && !on ? <p className="text-sm text-(--muted)">{t("play_touch_hint")}</p> : <PadNote />}
              </div>
            </Card>
            <Card icon={Keyboard} title={t("play_keys")}>
              <KeyList />
            </Card>
          </div>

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
            <PhoneCard console={console} />
            {state === "off" && <Card icon={Info} title={t("play_ways")}>
              <div className="space-y-2 text-xs leading-relaxed text-(--muted)">
                <p>{t("play_picture_hint")}</p>
                <p>{t("play_menu_hint")}</p>
                <p>{t("play_edges")}</p>
                <p>{t("play_new")}</p>
              </div>
            </Card>}
          </div>
        </div>
      </div>

      {capturing && <CaptureDialog console={console} onClose={() => setCapturing(false)} />}
      {runsOpen && inGame && <GameRuns console={console} live={live} starter={starter} onClose={() => setRuns(false)} />}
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

function Words({ busy, more, children }: { busy?: boolean; more?: ReactNode; children: ReactNode }) {
  return (
    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 px-8 text-center text-white">
      <p role="status" className="flex items-center justify-center gap-3">
        {busy && <Spinner />}
        {children}
      </p>
      {more}
    </div>
  );
}
