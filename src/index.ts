import { BugseeImpl } from "./bugsee";

export { BugseeImpl } from "./bugsee";
export { BugseeNative } from "./common/communication";
export type { BugseePluginDefinition } from "./definitions";
export {
    AndroidLaunchOptions,
    IOSLaunchOptions,
    BugseeLaunchOptions,
    createDefaultOptions,
} from "./options";
export {
    LogLevel,
    Severity,
    FrameRate,
    VideoMode,
    VideoQuality,
} from "./common/types";
export type {
    Callback,
    SecureRect,
    NetworkEvent,
    NetworkInit,
    NetworkEventCallback,
    ConsoleEvent,
    ExceptionData,
    ExceptionFrameData,
    ExceptionLoggingCallback,
    BugseeVersion,
    GenericObjectMap,
    MaybeNil,
} from "./common/types";

const Bugsee = new BugseeImpl();

export { Bugsee };
export default Bugsee;
