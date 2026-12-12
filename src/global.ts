// Entry of the script-tag build: puts the library on window.EYZFlowPush.
import { EYZFlowPush, EYZFlowPushError, getDeviceId } from "./index";

declare global {
  interface Window {
    EYZFlowPush: typeof EYZFlowPush & { EYZFlowPushError: typeof EYZFlowPushError; getDeviceId: typeof getDeviceId };
  }
}

if (typeof window !== "undefined") {
  window.EYZFlowPush = Object.assign(EYZFlowPush, { EYZFlowPushError, getDeviceId });
}
