import { expect, test } from "vitest";
import { plainName, soundOf } from "./capture";

const device = (kind: MediaDeviceKind, label: string, groupId = "", deviceId = label) => ({ kind, label, groupId, deviceId }) as MediaDeviceInfo;

test("the sound of the capture device, and never the computer's microphone", () => {
  const card = device("videoinput", "USB3 Video (534d:2109)", "g1");
  const mic = device("audioinput", "MacBook Microphone", "g0");
  expect(plainName(card.label)).toBe("usb3");
  expect(soundOf(card, [mic, device("audioinput", "Anything", "g1")])?.label).toBe("Anything");
  expect(soundOf({ ...card, groupId: "" } as MediaDeviceInfo, [mic, device("audioinput", "USB3 Digital Audio")])?.label).toBe("USB3 Digital Audio");
  expect(soundOf(card, [mic, device("audioinput", "Default", "g1", "default")])).toBeUndefined();
  expect(soundOf(device("videoinput", "Video"), [device("audioinput", "Audio")])).toBeUndefined();
});
