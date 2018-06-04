import { BugseeImpl } from "./bugsee";
import { LogLevel, Severity, FrameRate } from "./common/types";
import { AndroidLaunchOptions, IOSLaunchOptions } from "./options";

const Bugsee = new BugseeImpl();

export default Bugsee;
