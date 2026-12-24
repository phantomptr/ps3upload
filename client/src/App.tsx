import { useCallback, useEffect, useState } from "react";
import { api, type Console, EngineGone, type Transfer } from "./api";
import { android } from "./device";
import { Shell } from "./layout/Shell";
import { go, useScreen } from "./nav";
import { ConsoleForm } from "./screens/ConsoleForm";
import { ConsoleScreen } from "./screens/ConsoleScreen";
import { Connection } from "./screens/Connection";
import { Files } from "./screens/Files";
import { Games } from "./screens/Games";
import { Home } from "./screens/Home";
import { Payloads } from "./screens/Payloads";
import { Play } from "./screens/Play";
import { Saves } from "./screens/Saves";
import { Send } from "./screens/Send";
import { BugReport, Help, Mcp, More, Settings } from "./screens/Small";
import { Transfers } from "./screens/Transfers";
import { useStatus } from "./status";
import { t } from "./strings";
import { useTheme } from "./theme";
import { Dialog, Notice, Spinner } from "./ui";
import { dailyCheck } from "./update";

const CHOSEN = "ps3upload.console";
const START = "/dev_hdd0";

export function App() {
  const screen = useScreen();
  const { theme, setTheme, dark } = useTheme();
  const [consoles, setConsoles] = useState<Console[] | null>(null);
  const [chosen, setChosen] = useState(() => localStorage.getItem(CHOSEN));
  const [path, setPath] = useState(START);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [gone, setGone] = useState(false);
  const [adding, setAdding] = useState(false);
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

  const active = transfers.filter((j) => j.status === "running" || j.status === "queued").length;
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
    void api
      .version()
      .then((v) => {
        setVersion(v.version);
        return dailyCheck(v.version);
      })
      .then(setNewer, () => undefined);
  }, []);

  const console = consoles?.find((c) => c.id === chosen) ?? consoles?.[0];
  const live = useStatus(console);
  const choose = (id: string) => {
    localStorage.setItem(CHOSEN, id);
    setChosen(id);
    setPath(START);
  };
  const added = (c: Console) => {
    choose(c.id);
    setAdding(false);
    void loadConsoles();
  };
  const sent = () => {
    go("activity");
    void refresh();
  };

  const inside = () => {
    switch (screen) {
      case "bug-report":
        return <BugReport />;
      case "settings":
        return <Settings theme={theme} onTheme={setTheme} />;
      case "mcp":
        return <Mcp />;
      case "help":
        return <Help key={newer} version={version} newer={newer} />;
      case "more":
        return <More />;
    }
    if (!consoles) {
      return <div className="grid h-full place-items-center">{!gone && <Spinner />}</div>;
    }
    if (screen === "activity") {
      return <Transfers transfers={transfers} consoles={consoles} onChange={refresh} />;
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
        return <Play key={console.id} console={console} />;
      case "games":
        return <Games key={console.id} console={console} onSent={sent} />;
      case "saves":
        return <Saves key={console.id} console={console} onSent={sent} />;
      case "send":
        return <Send console={console} live={live} path={path} onSent={sent} />;
      case "files":
        return <Files console={console} path={path} onPath={setPath} onSent={sent} />;
      case "console":
        return <ConsoleScreen key={console.id} console={console} live={live} />;
      case "payloads":
        return <Payloads key={console.id} console={console} live={live} />;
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
            engineUp={!gone}
            openDrive={(drive) => {
              setPath(drive);
              go("files");
            }}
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
        {inside()}
      </Shell>
      {adding && (
        <Dialog title={t("add_ps3")} onClose={() => setAdding(false)} footer={null}>
          <ConsoleForm onSaved={added} onCancel={() => setAdding(false)} />
        </Dialog>
      )}
    </>
  );
}
