The native files `bugsee-capacitor setup` edits, as the Capacitor CLI generates them: Capacitor 6.2.4 (Android Gradle plugin 8.2.1, CocoaPods) and Capacitor 8.7.1 (AGP 8.13.0, Swift Package Manager), taken from the templates in `@capacitor/cli`. Used by `tests/setup-command.test.ts`, which copies them to a temporary folder. Do not edit them by hand.

`shared-scheme.xcscheme` is a shared scheme as Xcode writes one, for the app target of both projects, with a post-action of the project's own on its Archive action.
