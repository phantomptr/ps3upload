import { useEffect, useState } from "react";
import { devices, type Kind, kindOf, padKey, thisSystem } from "./controllers";
import { input } from "./input";
import { shortName } from "./known";
import { controls } from "./settings";

export interface PadInfo {
  id: string;
  index: number;
  name: string;
  kind: Kind;
  /** A button was pressed on it last. */
  latest: boolean;
}

const read = (): PadInfo[] => {
  const system = thisSystem();
  return devices().map((g) => ({ id: g.id, index: g.index, name: shortName(g.id), kind: kindOf(g, controls(), system), latest: padKey(g) === input.controllers.latest }));
};

/** The controllers that are connected. A browser tells of one only after a button was pressed on it. */
export function usePads(): PadInfo[] {
  const [pads, setPads] = useState(read);
  useEffect(() => {
    const look = () =>
      setPads((before) => {
        const now = read();
        return JSON.stringify(now) === JSON.stringify(before) ? before : now;
      });
    // Not every browser tells of each that comes and goes.
    const timer = setInterval(look, 1000);
    window.addEventListener("gamepadconnected", look);
    window.addEventListener("gamepaddisconnected", look);
    look();
    return () => {
      clearInterval(timer);
      window.removeEventListener("gamepadconnected", look);
      window.removeEventListener("gamepaddisconnected", look);
    };
  }, []);
  return pads;
}
