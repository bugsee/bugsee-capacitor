# bugsee-capacitor

Bugsee SDK plugin for Capacitor. Crash and bug reporting with video, network and logs.
Sign up at [https://www.bugsee.com](https://www.bugsee.com).

## SDK Versions

- iOS: 6.1.2
- Android: 6.0.2

## Install

```bash
npm install bugsee-capacitor
npx cap sync
```

## Initialization

```ts
import { Bugsee, IOSLaunchOptions, AndroidLaunchOptions } from 'bugsee-capacitor';

const options = new IOSLaunchOptions(); // or AndroidLaunchOptions / GenericLaunchOptions
options.shakeToReport = true;

await Bugsee.launch('YOUR_APP_TOKEN', options);
```

See `MIGRATION_PLAN.md` for the full Cordova → Capacitor migration notes and the
public API reference (mirrors the Cordova plugin 1:1).
