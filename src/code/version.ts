import { sha1 } from "./common/utils";
import { BugseeVersion, MaybeNil } from "./common/types";
import { execWrapAsync } from "./common/communication";

declare var device: any;

const CURRENT_VERSION = Object.freeze({
    version: "@@VERSION",
    build: "@@BUILD",
});
const CURRENT_OS = typeof device !== "undefined" ? device.platform : "";

let version = "";
let build = "";
let buildId = "";

export function getWrapperVersion(): BugseeVersion {
    return CURRENT_VERSION;
}

export function getVersion(): string {
    return version;
}

export function getBuild(): string {
    return build;
}

export function getBuildId(): string {
    return buildId;
}

export async function setAppVersion(
    appVersion?: MaybeNil<string>,
    appBuild?: MaybeNil<string>
): Promise<void> {
    const configStr = "generic"; // isDevMode() ? "debug" : "release";

    if (appVersion) {
        version = (appVersion || "").toString();
        build = (appBuild || "").toString();
        buildId = sha1(`${appVersion}-${configStr}-${CURRENT_OS}`);
    } else if (!buildId) {
        try {
            const serializedVersions = await execWrapAsync<string>("getVersions");
            const versions = JSON.parse(serializedVersions || "{}");
            if (!buildId) {
                version = versions?.version || "";
                build = (versions?.build || "").toString();
                buildId = sha1(`${version}-${configStr}-${CURRENT_OS}`);
            }
        } catch (e) {
            // ignore
        }
    }

    return Promise.resolve();
}
