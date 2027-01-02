import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Console, EngineGone, type GameFolder, type LocalEntry, type Transfer } from "./api";
import { android } from "./device";
import { DropHere } from "./drop";
import { DiscDialog } from "./DiscDialog";
import { useTray } from "./tray";
import { isArchive, isDisc, isPackage, isPlugin } from "./format";
import { GameFolderDialog } from "./GameFolderDialog";
import { Shell } from "./layout/Shell";
import { Toasts } from "./layout/Toasts";
import { go, useScreen } from "./nav";
import { useTransferNotices } from "./notices";
import { Broken } from "./Broken";
import { ConsoleForm } from "./screens/ConsoleForm";
import { ConsoleScreen } from "./screens/ConsoleScreen";
import { Connection } from "./screens/Connection";
import { Files } from "./screens/Files";
import { Games } from "./screens/Games";
import { Health } from "./screens/Health";
import { Home } from "./screens/Home";
import { Mcp } from "./screens/Mcp";
import { Photos } from "./screens/Photos";
import { Payloads } from "./screens/Payloads";
import { Play } from "./screens/Play";
import { Saves } from "./screens/Saves";
import { PACKAGES, Send } from "./screens/Send";
import { BugReport, Help, More, Settings } from "./screens/Small";
import { Thanks } from "./screens/Thanks";
import { Transfers } from "./screens/Transfers";
import { Storage } from "./screens/Storage";
import { SendDialog } from "./SendDialog";
import { Mini } from "./play/Mini";
import { useSession } from "./play/session";
import { useStarter } from "./starter";
import { useStatus } from "./status";
import { t } from "./strings";
import { useTheme } from "./theme";
import { Dialog, Notice, Spinner } from "./ui";
import { UnpackDialog } from "./UnpackDialog";
import { dailyCheck } from "./update";

const CHOSEN = "ps3upload.console";
const START = "/dev_hdd0";
const NONE: Console[] = [];

export function App() {
  const screen = useScreen();
  useTray();
  const { theme, setTheme, dark } = useTheme();
  const [consoles, setConsoles] = useState<Console[] | null>(null);
  const [chosen, setChosen] = useState(() => localStorage.getItem(CHOSEN));
  /** The folder that is open in Files, and on which PS3. */
  const [open, setOpen] = useState({ on: "", path: START });
  const [transfers, setTransfers] = useState<Transfer[] | null>(null);
  const [gone, setGone] = useState(false);
  const [adding, setAdding] = useState(false);
  const [dropped, setDropped] = useState<LocalEntry[] | GameFolder | null>(null);
  /** A plugin that was dropped on its screen. */
  const [plugin, setPlugin] = useState<LocalEntry | null>(null);
  const [archive, setArchive] = useState<LocalEntry | null>(null);
  /** What is offered to send came out of an archive that this window unpacked. */
  const unpacked = useRef(false);
  const [version, setVersion] = useState<string | null>(null);
  const [newer, setNewer] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setTransfers(await api.transfers());
      setGone(false);
    } catch (e) {
      setGone(e instanceof EngineGone);
    }
  }, []);
  const loadConsoles = useCallback(async () => {
    setConsoles(await api.consoles().catch(() => null));
  }, []);

  const all = transfers ?? [];
  const running = all.find((j) => j.status === "running");
  const active = all.filter((j) => j.status === "running" || j.status === "queued").length;
  useTransferNotices(transfers, consoles ?? NONE, screen === "activity");
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, active > 0 ? 1000 : 4000);
    return () => clearInterval(timer);
  }, [refresh, active > 0]);
  // Android stops an app that is not in front, unless it says that it works.
  useEffect(() => {
    if (active > 0) android()?.work(Number(location.port));
  }, [active > 0]);
  // Again once the engine is back.
  useEffect(() => {
    if (!gone) void loadConsoles();
  }, [gone, loadConsoles]);
  useEffect(() => {
    let every: number | undefined;
    void api
      .version()
      .then((v) => {
        setVersion(v.version);
        const look = () => void dailyCheck(v.version).then(setNewer, () => undefined);
        look();
        every = window.setInterval(look, 60 * 60 * 1000); // one that stays open for weeks, too
      }, () => undefined);
    return () => window.clearInterval(every);
  }, []);

  const console = consoles?.find((c) => c.id === chosen) ?? consoles?.[0];
  const on = console?.id ?? "";
  // A question for the screen it was dropped on, not for a later one.
  useEffect(() => setPlugin(null), [screen, on]);
  const path = open.on === on ? open.path : START;
  const setPath = (next: string) => setOpen({ on, path: next });
  const live = useStatus(console);
  const starter = useStarter(console, live);
  const playing = useSession().now?.console.id;
  const choose = (id: string) => {
    localStorage.setItem(CHOSEN, id);
    setChosen(id);
  };
  const added = (c: Console) => {
    choose(c.id);
    setAdding(false);
    void loadConsoles();
  };
  const letGo = () => {
    setDropped(null);
    // What was unpacked for this: gone, unless a transfer needs it.
    if (unpacked.current) void api.endUnpacking().catch(() => undefined);
    unpacked.current = false;
  };
  const sent = () => {
    letGo();
    go("activity");
    void refresh();
  };

  const drop = (entries: LocalEntry[]) => {
    const [first] = entries;
    if (screen === "payloads" && entries.length === 1 && first && !first.dir && isPlugin(first.name)) return setPlugin(first);
    if (entries.length === 1 && first && !first.dir && isArchive(first.name)) return setArchive(first);
    if (entries.length > 1 || !first?.dir) return setDropped(entries);
    // One folder: a game, or just a folder.
    void api.inspectGameFolder(first.path).then(setDropped, () => setDropped(entries));
  };
  /** What a link brought: gone again when it is not sent. */
  const found = (entries: LocalEntry[]) => {
    unpacked.current = true;
    drop(entries);
  };
  const openFolder = (folder: string) => {
    setPath(folder);
    go("files");
  };

  const discs = Array.isArray(dropped) && dropped.every((e) => !e.dir && isDisc(e.name)) ? dropped : null;

  const inside = () => {
    switch (screen) {
      case "bug-report":
        return <BugReport />;
      case "settings":
        return <Settings theme={theme} onTheme={setTheme} />;
      case "mcp":
        return <Mcp console={console} />;
      case "help":
        return <Help key={newer} version={version} newer={newer} />;
      case "thanks":
        return <Thanks />;
      case "more":
        return <More />;
    }
    if (!consoles) {
      return <div className="grid h-full place-items-center">{!gone && <Spinner />}</div>;
    }
    if (screen === "activity") {
      return <Transfers transfers={all} consoles={consoles} onChange={refresh} />;
    }
    if (!console) {
      return (
        <div className="app-page">
          <div className="mx-auto max-w-lg py-6">
            <img src="/icon.svg" alt="" className="mb-5 size-20" style={{ filter: "drop-shadow(var(--shadow-logo))" }} />
            <h1 className="mb-2 text-[2.25rem] leading-tight font-bold tracking-[-0.03em]">
              {t("welcome")}
            </h1>
            <p className="mb-6 text-(--muted)">{t("welcome_body")}</p>
            <div className="card p-5">
              <ConsoleForm onSaved={added} />
            </div>
          </div>
        </div>
      );
    }
    switch (screen) {
      case "play":
        return <Play key={console.id} console={console} live={live} starter={starter} />;
      case "games":
        return <Games key={console.id} console={console} live={live} starter={starter} onSent={sent} openFolder={openFolder} />;
      case "saves":
        return <Saves key={console.id} console={console} onSent={sent} />;
      case "send":
        return <Send key={console.id} console={console} live={live} path={path} onSent={sent} onArchive={setArchive} onFound={found} />;
      case "files":
        return <Files key={console.id} console={console} path={path} onPath={setPath} onSent={sent} />;
      case "storage":
        return <Storage key={console.id} console={console} live={live} openFolder={openFolder} onSent={sent} />;
      case "photos":
        return <Photos key={console.id} console={console} onSent={sent} />;
      case "health":
        return <Health key={console.id} console={console} live={live} />;
      case "console":
        return <ConsoleScreen key={console.id} console={console} live={live} />;
      case "payloads":
        return <Payloads key={console.id} console={console} live={live} dropped={plugin} onDropped={() => setPlugin(null)} />;
      case "connection":
        return (
          <Connection
            consoles={consoles}
            console={console}
            live={live}
            onChoose={choose}
            onAdd={() => setAdding(true)}
            onConsoles={loadConsoles}
          />
        );
      default:
        return (
          <Home
            console={console}
            live={live}
            starter={starter}
            engineUp={!gone}
            openDrive={openFolder}
          />
        );
    }
  };

  return (
    <>
      <Shell
        screen={screen}
        version={version}
        newer={newer}
        engineUp={!gone}
        consoles={consoles ?? []}
        console={console}
        live={live}
        active={active}
        running={running}
        dark={dark}
        onChoose={choose}
        onAdd={() => setAdding(true)}
        onTheme={() => setTheme(dark ? "light" : "dark")}
      >
        {gone && (
          <div className="px-4 pt-4 md:px-8">
            <Notice>{t("engine_gone")}</Notice>
          </div>
        )}
        <Broken key={`${screen} ${on}`}>{inside()}</Broken>
      </Shell>
      {playing && !(screen === "play" && playing === console?.id) && (
        <Mini
          key={screen === "play" ? "play" : "elsewhere"}
          onBack={() => {
            if (playing !== console?.id) choose(playing);
            go("play");
          }}
        />
      )}
      <Toasts />
      <DropHere to={console?.name ?? null} onDrop={drop} />
      {starter.dialog}
      {console && archive && (
        <UnpackDialog
          key={archive.path}
          archive={archive}
          onAsIs={() => {
            setArchive(null);
            setDropped([archive]);
          }}
          onFound={(what) => {
            unpacked.current = true;
            setArchive(null);
            setDropped(what);
          }}
          onClose={() => setArchive(null)}
        />
      )}
      {console && discs && (
        <DiscDialog console={console.id} drives={live.status?.volumes ?? []} start={discs} onClose={letGo} onSent={sent} />
      )}
      {console && Array.isArray(dropped) && !discs && (
        <SendDialog
          console={console.id}
          start={dropped}
          packages={dropped.every((e) => isPackage(e.name))}
          into={dropped.every((e) => isPackage(e.name)) ? PACKAGES : path === "/" ? START : path}
          canInstall={live.status?.can_install !== false}
          onClose={letGo}
          onSent={sent}
        />
      )}
      {console && dropped && !Array.isArray(dropped) && (
        <GameFolderDialog
          console={console.id}
          start={dropped}
          canCopy={!!live.status?.helper}
          onClose={letGo}
          onSent={sent}
        />
      )}
      {adding && (
        <Dialog title={t("add_ps3")} onClose={() => setAdding(false)} footer={null}>
          <ConsoleForm onSaved={added} onCancel={() => setAdding(false)} />
        </Dialog>
      )}
    </>
  );
}
