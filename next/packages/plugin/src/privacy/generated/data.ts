// Generated from the public option constants of the pinned SDK artefacts; do not edit by hand.
// Mirror of options.json and enums.json (the JSON files are canonical; this module exists so the package needs no JSON-module support).
export type OptionType = 'boolean' | 'int' | 'float' | 'string' | 'enum' | 'map' | 'list';
export interface OptionEntry {
  readonly key: string;
  readonly type: OptionType;
  readonly default: unknown;
  readonly deprecated?: { readonly since: string; readonly replacement?: string };
  /** Registered (and value-checked) but not in the plugin's native allow-list: never forwarded. */
  readonly nativeUnsupported?: true;
  readonly enum?: { readonly name: string; readonly values: Readonly<Record<string, number | string>> };
}
export interface OptionsData {
  readonly $comment?: string;
  readonly sdkVersions: { readonly android: string; readonly ios: string };
  readonly android: { readonly options: readonly OptionEntry[] };
  readonly ios: { readonly options: readonly OptionEntry[] };
}
export interface EnumsData {
  readonly $comment?: string;
  readonly sdkVersions: { readonly android: string; readonly ios: string };
  readonly android: Readonly<Record<string, Readonly<Record<string, number | string>>>>;
  readonly ios: Readonly<Record<string, Readonly<Record<string, number | string>>>>;
}
export const optionsData: OptionsData = {
  "$comment": "Generated from the public option constants of the pinned SDK artefacts; do not edit by hand.",
  "sdkVersions": {
    "android": "7.7.0",
    "ios": "7.2.0"
  },
  "android": {
    "options": [
      {
        "key": "com.bugsee.option.capture.breadcrumbs",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.breadcrumbs.extras",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.crash-signals",
        "type": "int",
        "default": 128
      },
      {
        "key": "com.bugsee.option.capture.logs",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.logs.allsources",
        "type": "boolean",
        "default": false,
        "deprecated": {
          "since": "7.7.0"
        }
      },
      {
        "key": "com.bugsee.option.capture.logs.level",
        "type": "enum",
        "default": "Verbose",
        "enum": {
          "name": "LogLevel",
          "values": {
            "Debug": 4,
            "Error": 1,
            "Info": 3,
            "Verbose": 5,
            "Warning": 2
          }
        }
      },
      {
        "key": "com.bugsee.option.capture.network",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.network.body-size-limit",
        "type": "int",
        "default": 20480
      },
      {
        "key": "com.bugsee.option.capture.network.body-without-type",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.network.default-sanitizer",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.network.on-launch",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.respect-flag-secure",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.screenshot",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.screenshot.scale",
        "type": "float",
        "default": 1
      },
      {
        "key": "com.bugsee.option.capture.video",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.video.adaptive",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.video.custom-muxer",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.video.frame-rate",
        "type": "enum",
        "default": "High",
        "enum": {
          "name": "FrameRate",
          "values": {
            "High": 3,
            "Low": 1,
            "Medium": 2,
            "Raw": 4
          }
        }
      },
      {
        "key": "com.bugsee.option.capture.video.fullscreen-keep-running",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.video.fullscreen-remember-decision",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.video.mode",
        "type": "enum",
        "default": "V2",
        "enum": {
          "name": "VideoMode",
          "values": {
            "DirectBuffers": 21,
            "Fullscreen": 20,
            "None": 0,
            "V1": 1,
            "V2": 2
          }
        }
      },
      {
        "key": "com.bugsee.option.capture.video.quality",
        "type": "enum",
        "default": "Default",
        "enum": {
          "name": "VideoQuality",
          "values": {
            "Default": 0,
            "High": 2,
            "Medium": 1
          }
        }
      },
      {
        "key": "com.bugsee.option.capture.video.scale",
        "type": "float",
        "default": 1
      },
      {
        "key": "com.bugsee.option.capture.video.secure-scrolling",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.view-hierarchy",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.webview.advanced",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.webview.domain-allowlist",
        "type": "string",
        "default": "",
        "deprecated": {
          "since": "7.1.2"
        }
      },
      {
        "key": "com.bugsee.option.capture.webview.report-trigger",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.config.duration",
        "type": "int",
        "default": 60
      },
      {
        "key": "com.bugsee.option.config.max-data-size",
        "type": "int",
        "default": 150
      },
      {
        "key": "com.bugsee.option.config.max-pending-report-age",
        "type": "int",
        "default": 30
      },
      {
        "key": "com.bugsee.option.config.max-pending-reports",
        "type": "int",
        "default": 30
      },
      {
        "key": "com.bugsee.option.config.notify-flush-delay",
        "type": "int",
        "default": 0
      },
      {
        "key": "com.bugsee.option.config.report-handler-callback-timeout",
        "type": "int",
        "default": 30
      },
      {
        "key": "com.bugsee.option.config.report-processing-in-process",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.config.wifi-only-upload",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.crash-ndk.tombstone-logs",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.anomaly",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.anr.sampling",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.crash",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.crash-ndk",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.early-crash",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.exit",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.exit.bg_low_memory_as_error",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.exit.dependency_died",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.exit.excessive_resource_usage",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.exit.low_memory",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.exit.memory_limit",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.exit.not_responding",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.exit.not_responding.as_crash",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.exit.other",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.exit.package_state_changed",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.exit.package_updated",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.exit.permission_changed",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.exit.unknown",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.exit.user_requested",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.exit.user_was_stopped",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.frustration",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.hang",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.hang.level.fair",
        "type": "int",
        "default": 3000
      },
      {
        "key": "com.bugsee.option.detect.hang.level.medium",
        "type": "int",
        "default": 5000
      },
      {
        "key": "com.bugsee.option.detect.hang.level.severe",
        "type": "int",
        "default": 10000
      },
      {
        "key": "com.bugsee.option.detect.hang.sampling",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.http-errors",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.main_thread_misuse",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.memory_leaks",
        "type": "boolean",
        "default": true,
        "nativeUnsupported": true
      },
      {
        "key": "com.bugsee.option.detect.memory_leaks.deep_sample_rate",
        "type": "float",
        "default": 1,
        "nativeUnsupported": true
      },
      {
        "key": "com.bugsee.option.detect.memory_leaks.mode",
        "type": "enum",
        "default": "FAST",
        "nativeUnsupported": true,
        "enum": {
          "name": "MemoryLeakMode",
          "values": {
            "DEEP_DEBUG_ONLY": "DeepDebugOnly",
            "DEEP_EVERYWHERE": "DeepEverywhere",
            "FAST": "Fast"
          }
        }
      },
      {
        "key": "com.bugsee.option.detect.thread_leaks",
        "type": "boolean",
        "default": false,
        "nativeUnsupported": true
      },
      {
        "key": "com.bugsee.option.performance.adaptive-sampling",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.performance.enabled",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.performance.sample-rate",
        "type": "float",
        "default": 0.01
      },
      {
        "key": "com.bugsee.option.performance.upload-mode",
        "type": "string",
        "default": "batched"
      },
      {
        "key": "com.bugsee.option.reporting.defaults.bug-priority",
        "type": "enum",
        "default": "High",
        "enum": {
          "name": "IssueSeverity",
          "values": {
            "Blocker": 5,
            "Critical": 4,
            "High": 3,
            "Medium": 2,
            "VeryLow": 1
          }
        }
      },
      {
        "key": "com.bugsee.option.reporting.defaults.crash-priority",
        "type": "enum",
        "default": "Blocker",
        "enum": {
          "name": "IssueSeverity",
          "values": {
            "Blocker": 5,
            "Critical": 4,
            "High": 3,
            "Medium": 2,
            "VeryLow": 1
          }
        }
      },
      {
        "key": "com.bugsee.option.reporting.defaults.error-priority",
        "type": "enum",
        "default": "High",
        "enum": {
          "name": "IssueSeverity",
          "values": {
            "Blocker": 5,
            "Critical": 4,
            "High": 3,
            "Medium": 2,
            "VeryLow": 1
          }
        }
      },
      {
        "key": "com.bugsee.option.reporting.triggers.broadcast",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.triggers.notification-bar",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.triggers.screenshot",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.triggers.shake",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.ui.description-required",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.ui.email-required",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.ui.labels-enabled",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.ui.labels-required",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.ui.priority-selector-enabled",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.ui.summary-required",
        "type": "boolean",
        "default": false
      }
    ]
  },
  "ios": {
    "options": [
      {
        "key": "com.bugsee.option.capture.avplayer",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.bluetooth-status",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.breadcrumbs",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.breadcrumbs.extras",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.camera-preview",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.crash-handler-type",
        "type": "enum",
        "default": "MachAndBSD",
        "enum": {
          "name": "BugseeCrashHandlerType",
          "values": {
            "BSD": 1,
            "Mach": 2,
            "MachAndBSD": 3
          }
        }
      },
      {
        "key": "com.bugsee.option.capture.crash-signals",
        "type": "int",
        "default": 128
      },
      {
        "key": "com.bugsee.option.capture.device-network-names",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.disk-space",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.logs",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.logs.level",
        "type": "enum",
        "default": "Verbose",
        "enum": {
          "name": "BugseeLogLevel",
          "values": {
            "Debug": 4,
            "Error": 1,
            "Info": 3,
            "Verbose": 5,
            "Warning": 2
          }
        }
      },
      {
        "key": "com.bugsee.option.capture.logs.oslog",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.network",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.network.body-size-limit",
        "type": "int",
        "default": 20480
      },
      {
        "key": "com.bugsee.option.capture.network.body-without-type",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.network.default-sanitizer",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.network.on-launch",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.on-device-symbolication",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.sample-buffer-display-layer",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.screenshot",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.screenshot.scale",
        "type": "float",
        "default": 1
      },
      {
        "key": "com.bugsee.option.capture.status-bar-info",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.capture.video",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.video.adaptive",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.video.frame-rate",
        "type": "enum",
        "default": "High",
        "enum": {
          "name": "BugseeFrameRate",
          "values": {
            "High": 3,
            "Low": 1,
            "Medium": 2
          }
        }
      },
      {
        "key": "com.bugsee.option.capture.video.max-frame-rate",
        "type": "int",
        "default": 0
      },
      {
        "key": "com.bugsee.option.capture.video.min-frame-rate",
        "type": "int",
        "default": 0
      },
      {
        "key": "com.bugsee.option.capture.video.privacy-blur",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.video.quality",
        "type": "enum",
        "default": "Default",
        "enum": {
          "name": "BugseeVideoQuality",
          "values": {
            "Default": 0,
            "High": 2,
            "Medium": 1
          }
        }
      },
      {
        "key": "com.bugsee.option.capture.video.scale",
        "type": "float",
        "default": 1
      },
      {
        "key": "com.bugsee.option.capture.view-hierarchy",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.websocket",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.webview.advanced",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.capture.webview.report-trigger",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.config.build-target",
        "type": "string",
        "default": null
      },
      {
        "key": "com.bugsee.option.config.build-type",
        "type": "string",
        "default": null
      },
      {
        "key": "com.bugsee.option.config.data-encryption",
        "type": "enum",
        "default": "None",
        "enum": {
          "name": "BugseeDataEncryptionMode",
          "values": {
            "EndToEnd": 2,
            "None": 0,
            "OnDevice": 1
          }
        }
      },
      {
        "key": "com.bugsee.option.config.duration",
        "type": "int",
        "default": 60
      },
      {
        "key": "com.bugsee.option.config.max-data-size",
        "type": "int",
        "default": 150
      },
      {
        "key": "com.bugsee.option.config.max-pending-report-age",
        "type": "int",
        "default": 30
      },
      {
        "key": "com.bugsee.option.config.max-pending-reports",
        "type": "int",
        "default": 30
      },
      {
        "key": "com.bugsee.option.config.notify-flush-delay",
        "type": "int",
        "default": 0
      },
      {
        "key": "com.bugsee.option.config.wifi-only-upload",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.anomaly",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.crash",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.crash.fill_empty_exception_stacks",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.crash.swift_async_stacktraces",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.early-crash",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.exit",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.detect.frustration",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.hang",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.hang.level.fair",
        "type": "int",
        "default": 3000
      },
      {
        "key": "com.bugsee.option.detect.hang.level.medium",
        "type": "int",
        "default": 5000
      },
      {
        "key": "com.bugsee.option.detect.hang.level.severe",
        "type": "int",
        "default": 10000
      },
      {
        "key": "com.bugsee.option.detect.http-errors",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.detect.main_thread_misuse",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.performance.adaptive-sampling",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.performance.enabled",
        "type": "boolean",
        "default": true
      },
      {
        "key": "com.bugsee.option.performance.sample-rate",
        "type": "float",
        "default": 0.01
      },
      {
        "key": "com.bugsee.option.reporting.defaults.bug-priority",
        "type": "enum",
        "default": "High",
        "enum": {
          "name": "BugseeSeverityLevel",
          "values": {
            "Blocker": 5,
            "Critical": 4,
            "High": 3,
            "Low": 1,
            "Medium": 2
          }
        }
      },
      {
        "key": "com.bugsee.option.reporting.defaults.crash-priority",
        "type": "enum",
        "default": "Blocker",
        "enum": {
          "name": "BugseeSeverityLevel",
          "values": {
            "Blocker": 5,
            "Critical": 4,
            "High": 3,
            "Low": 1,
            "Medium": 2
          }
        }
      },
      {
        "key": "com.bugsee.option.reporting.defaults.error-priority",
        "type": "enum",
        "default": "High",
        "enum": {
          "name": "BugseeSeverityLevel",
          "values": {
            "Blocker": 5,
            "Critical": 4,
            "High": 3,
            "Low": 1,
            "Medium": 2
          }
        }
      },
      {
        "key": "com.bugsee.option.reporting.triggers.screenshot",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.triggers.shake",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.ui.description-required",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.ui.email-required",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.ui.labels-enabled",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.ui.labels-required",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.ui.priority-selector-enabled",
        "type": "boolean",
        "default": false
      },
      {
        "key": "com.bugsee.option.reporting.ui.style",
        "type": "enum",
        "default": "System",
        "enum": {
          "name": "BugseeStyle",
          "values": {
            "BasedOnStatusBar": 2,
            "Dusk": 1,
            "Light": 0,
            "System": 3
          }
        }
      },
      {
        "key": "com.bugsee.option.reporting.ui.summary-required",
        "type": "boolean",
        "default": false
      }
    ]
  }
};
export const enumsData: EnumsData = {
  "$comment": "Generated from the public option constants of the pinned SDK artefacts; do not edit by hand.",
  "sdkVersions": {
    "android": "7.7.0",
    "ios": "7.2.0"
  },
  "android": {
    "BreadcrumbLevel": {
      "DEBUG": 1,
      "ERROR": 4,
      "FATAL": 5,
      "INFO": 2,
      "WARNING": 3
    },
    "CrashSignals": {
      "ABRT": 1,
      "ALL": 63,
      "BUS": 4,
      "DEFAULT": 128,
      "FPE": 16,
      "ILL": 8,
      "NONE": 0,
      "SEGV": 2,
      "TRAP": 32
    },
    "FrameRate": {
      "High": 3,
      "Low": 1,
      "Medium": 2,
      "Raw": 4
    },
    "IssueSeverity": {
      "Blocker": 5,
      "Critical": 4,
      "High": 3,
      "Medium": 2,
      "VeryLow": 1
    },
    "LogLevel": {
      "Debug": 4,
      "Error": 1,
      "Info": 3,
      "Verbose": 5,
      "Warning": 2
    },
    "LogSource": {
      "Bugsee": 4,
      "Custom": 98,
      "Internal": 99,
      "LogCat": 3,
      "StdErr": 2,
      "StdOut": 1,
      "Unknown": 0,
      "WebView": 5
    },
    "MemoryLeakMode": {
      "DEEP_DEBUG_ONLY": "DeepDebugOnly",
      "DEEP_EVERYWHERE": "DeepEverywhere",
      "FAST": "Fast"
    },
    "VideoMode": {
      "DirectBuffers": 21,
      "Fullscreen": 20,
      "None": 0,
      "V1": 1,
      "V2": 2
    },
    "VideoQuality": {
      "Default": 0,
      "High": 2,
      "Medium": 1
    }
  },
  "ios": {
    "BGSLogEventSource": {
      "BGSLogEventSourceBugsee": 4,
      "BGSLogEventSourceCustom": 98,
      "BGSLogEventSourceInternal": 99,
      "BGSLogEventSourceOSLog": 3,
      "BGSLogEventSourceStdErr": 2,
      "BGSLogEventSourceStdOut": 1,
      "BGSLogEventSourceUnknown": 0,
      "BGSLogEventSourceWebView": 5
    },
    "BugseeCrashHandlerType": {
      "BugseeCrashHandlerTypeBSD": 1,
      "BugseeCrashHandlerTypeMach": 2,
      "BugseeCrashHandlerTypeMachAndBSD": 3
    },
    "BugseeCrashSignals": {
      "BugseeCrashSignalABRT": 1,
      "BugseeCrashSignalBUS": 4,
      "BugseeCrashSignalFPE": 16,
      "BugseeCrashSignalILL": 8,
      "BugseeCrashSignalSEGV": 2,
      "BugseeCrashSignalTRAP": 32,
      "BugseeCrashSignalsAll": 63,
      "BugseeCrashSignalsDefault": 128,
      "BugseeCrashSignalsNone": 0
    },
    "BugseeFrameRate": {
      "BugseeFrameRateHigh": 3,
      "BugseeFrameRateLow": 1,
      "BugseeFrameRateMedium": 2
    },
    "BugseeLogLevel": {
      "BugseeLogLevelDebug": 4,
      "BugseeLogLevelError": 1,
      "BugseeLogLevelInfo": 3,
      "BugseeLogLevelInvalid": 0,
      "BugseeLogLevelVerbose": 5,
      "BugseeLogLevelWarning": 2
    },
    "BugseeSeverityLevel": {
      "BugseeSeverityBlocker": 5,
      "BugseeSeverityCritical": 4,
      "BugseeSeverityHigh": 3,
      "BugseeSeverityLow": 1,
      "BugseeSeverityMedium": 2
    },
    "BugseeStyle": {
      "BugseeStyleBasedOnStatusBar": 2,
      "BugseeStyleDusk": 1,
      "BugseeStyleLight": 0,
      "BugseeStyleSystem": 3
    },
    "BugseeVideoQuality": {
      "BugseeVideoQualityDefault": 0,
      "BugseeVideoQualityHigh": 2,
      "BugseeVideoQualityMedium": 1
    }
  }
};
