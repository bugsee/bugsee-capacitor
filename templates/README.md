# com.bugsee.cordova-plugin
[![NPM version][npm-image]][npm-url]

[npm-url]: https://badge.fury.io/js/com.bugsee.cordova-plugin.svg
[npm-image]: https://badge.fury.io/js/com.bugsee.cordova-plugin.svg

Bugsee is free crash and bug reporting with video, network and logs. Sign up for a service at [https://www.bugsee.com](https://www.bugsee.com). This plugin allows an easy integration of the SDK for cordova based application on IOS and Android.

## SDK Version

- iOS : IOS_VERSION
- Android : ANDROID_VERSION

## Installation

```
cordova plugin add com.bugsee.cordova-plugin --save
```

## Initialization

Initialize the Bugsee plugin when your application starts, preferably when the deviceready event fires, e.x:

```javascript
onDeviceReady: function() {
  app.receivedEvent('deviceready');
  Bugsee.launch("your_app_token");
},
```
## Configuration

Bugsee behavior is very customizable, if default configuration is not satisfying your needs you can launch the SDK with additional parameters passed as a dictionary.

```javascript
  ... other initialization code
  var options = {};
  options[Bugsee.Options.ShakeToReport] = true;
  options[Bugsee.Options.ScreenshotToReport] = true;
  Bugsee.launch("your_app_token", options);
```

### Available Options
|Key|Default value|Notes
|---|---|---|
|Bugsee.Options.ShakeToReport|false|Shake gesture to trigger report|
|Bugsee.Options.ScreenshotToReport|true|Screenshot key to trigger report|
|Bugsee.Options.CrashReport|true|Catch and report application crashes (\*)|
|Bugsee.Options.MaxRecordingTime|60|Maximum recording duration|

Bugsee can be further customized and allows adding your own traces, events, logs etc., for a complete SDK documentation covering additional options and API's visit [https://docs.bugsee.com](https://docs.bugsee.com)

