'use strict';

var argscheck = require('cordova/argscheck'),
utils = require('cordova/utils'),
exec = require('cordova/exec');

var SN = 'Bugsee';
var noop = function () {};
var execWrap = function (method, params, callback) {
    exec(callback || noop, noop, SN, method, params);
};

var Bugsee = function() {
  this.serviceName = SN;
}

Bugsee.prototype.launch = function(token, options) {
  if (token) {
        var params = [token];

        if (options) params.push(options);

        execWrap("launch", params);
  } else {
    var errorString = "Token is required.";

    if (failureCallback) {
      failureCallback(errorString);
    } else {
      console.error(errorString);
    }
  }
};

Bugsee.prototype.showReportDialog = function(summary, description, severity) {
  var params = [];

  if (summary) params.push(summary);
  if (description) params.push(description);
  if (severity) params.push(severity);

  execWrap("showReportDialog", params);
};

Bugsee.prototype.upload = function(summary, description, severity) {
  execWrap("upload", [summary, description, severity]);
};

Bugsee.prototype.event = function(name, params) {
    var _params = [name];

    if (params) _params.push(params);

    execWrap("event", _params);
};

Bugsee.prototype.trace = function(name, value) {
    execWrap("trace", [name, value]);
};

Bugsee.prototype.pause = function() {
    execWrap("pause", [ ]);
};

Bugsee.prototype.resume = function() {
    execWrap("resume", [ ]);
};

Bugsee.prototype.log = function(message, level, timestamp) {
    var params = [message];

    if (level) params.push(level);
    if (timestamp) params.push(timestamp.getTime());

    execWrap("log", params);
};

Bugsee.prototype.registerTopView = function(topViewName) {
    execWrap("trace", ["___cordovaview", topViewName]);
};

Bugsee.prototype.showFeedbackUI = function () {
    execWrap("showFeedbackUI", [ ]);
};

Bugsee.prototype.setDefaultFeedbackGreeting = function (message) {
    execWrap("setDefaultFeedbackGreeting", [message]);
};

Bugsee.prototype.setAttribute = function(name, value) {
    var rawValue = '';

    if (typeof value === 'object') {
        rawValue = JSON.stringify(value);
    } else {
        rawValue = value;
    }

    execWrap("setAttribute", [name, rawValue]);
};

Bugsee.prototype.getAttribute = function(name, callback) {
    execWrap("getAttribute", [name], function (rawResult) {
        var result;

        if (rawResult && (typeof rawResult === 'string')) {
            try {
              result = JSON.parse(rawResult);
            } catch (e) {
              result = rawResult;
            }
        } else {
          result = rawResult;
        }

        callback(result);
    });
};

Bugsee.prototype.clearAttribute = function(name) {
    execWrap("clearAttribute", [name]);
};

Bugsee.prototype.clearAllAttributes = function() {
    execWrap("clearAllAttributes", [ ]);
};

Bugsee.prototype.getEmail = function(callback) {
    execWrap("getEmail", [ ], callback);
};

Bugsee.prototype.setEmail = function(email) {
    execWrap("setEmail", [email]);
};

Bugsee.prototype.LogLevel = {
               None: 0,
               Error: 1,
               Warning: 2,
               Info: 3,
               Debug: 4,
               Verbose: 5
};

Bugsee.prototype.Options = {
               ShakeToReport: "ShakeToReport",
               ScreenshotToReport: "ScreenshotToReport",
               CrashReport: "CrashReport",
               MaxRecordingTime: "MaxRecordingTime"
};

Bugsee.prototype.Severity = {
          Low : 1,
          Medium: 2,
          High: 3,
          Critical: 4,
          Blocker: 5
};

var bugseeInstance = module.exports = new Bugsee();

window.onerror = function(msg, filename, lineno, colno, error) {
    var message;

    if (error && error.stack) {
        message = decodeURIComponent(error.stack);
    } else {
        message = decodeURIComponent(msg + "\n" + filename + ":" + lineno)
    }

    bugseeInstance.log(message, bugseeInstance.LogLevel.Warning);
};
